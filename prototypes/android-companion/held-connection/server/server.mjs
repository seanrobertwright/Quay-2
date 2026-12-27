// Throwaway server for the held-connection measurement (issue #1456). Not Quay code.
//
// It holds one TLS 1.3 WebSocket to the throwaway phone app, sends a heartbeat
// every 60 seconds and a test alert at random times, and writes every send,
// answer, drop and reconnect to state/server-log.jsonl.
//
//   node server.mjs init                 make the server key and pairing.properties
//   node server.mjs run [--host <ip>]... [--port 7829] [--alert-min 25] [--alert-max 95]
//
// state/allow-pairing admits one new phone key, once, within a day of being made.

import { execFileSync, spawn } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STATE = path.join(HERE, 'state')
const KEY_FILE = path.join(STATE, 'server-key.pem')
const CERT_FILE = path.join(STATE, 'server-cert.pem')
const CLIENTS_FILE = path.join(STATE, 'clients.json')
const ALLOW_PAIRING = path.join(STATE, 'allow-pairing')
const PAIRING_PROPS = path.join(STATE, 'pairing.properties')
const SERVER_LOG = path.join(STATE, 'server-log.jsonl')
const PHONE_LOG = path.join(STATE, 'phone-log.jsonl')

const HEARTBEAT_MS = 60_000
// The notifications decision: each side treats the link as dead after two missed.
const MISSED_BEFORE_DEAD = 2
const PAIRING_OFFER_MS = 24 * 60 * 60_000

function parseArgs(argv) {
  const out = { hosts: [], port: 7829, alertMin: 25, alertMax: 95 }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (flag === '--host') out.hosts.push(needValue(flag, value))
    else if (flag === '--port') out.port = needInt(flag, value, 1, 65535)
    else if (flag === '--alert-min') out.alertMin = needInt(flag, value, 1, 24 * 60)
    else if (flag === '--alert-max') out.alertMax = needInt(flag, value, 1, 24 * 60)
    else throw new Error(`unknown flag ${flag}`)
    i++
  }
  if (out.alertMax < out.alertMin) throw new Error('--alert-max is below --alert-min')
  return out
}

function needValue(flag, value) {
  if (value === undefined || value === '') throw new Error(`${flag} needs a value`)
  return value
}

function needInt(flag, value, min, max) {
  const n = Number(needValue(flag, value))
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${flag} must be a whole number from ${min} to ${max}, got "${value}"`)
  }
  return n
}

function spkiPin(cert) {
  const der = cert.publicKey.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(der).digest('hex')
}

function log(ev, fields = {}) {
  const now = new Date()
  const line = JSON.stringify({ ts: now.getTime(), at: now.toISOString(), ev, ...fields })
  fs.appendFileSync(SERVER_LOG, line + '\n')
  console.log(line)
}

function init(args) {
  fs.mkdirSync(STATE, { recursive: true })
  if (!fs.existsSync(KEY_FILE)) {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', KEY_FILE, '-out', CERT_FILE, '-days', '60', '-subj', '/CN=heldconn-server',
    ], { stdio: 'inherit' })
  }
  const pin = spkiPin(new X509Certificate(fs.readFileSync(CERT_FILE)))
  const host = args.hosts[0]
  if (!host) throw new Error('init needs --host <the address the phone connects to>')
  fs.writeFileSync(PAIRING_PROPS, `heldconn.host=${host}\nheldconn.port=${args.port}\nheldconn.serverPin=${pin}\n`)
  console.log(`server key pin ${pin}\nwrote ${PAIRING_PROPS}`)
}

function loadClients() {
  if (!fs.existsSync(CLIENTS_FILE)) return []
  return JSON.parse(fs.readFileSync(CLIENTS_FILE, 'utf8'))
}

// The offer is the file state/allow-pairing. It admits one new key, once, and
// only within a day of being made. It is removed before the key is saved, so a
// failure to remove it refuses the key.
function takePairingOffer() {
  let made
  try {
    made = fs.statSync(ALLOW_PAIRING).mtimeMs
    fs.unlinkSync(ALLOW_PAIRING)
  } catch {
    return false
  }
  return Date.now() - made <= PAIRING_OFFER_MS
}

// Returns the pin when the client key is known, or was just paired.
function admitClient(cert) {
  if (!cert) return { ok: false, why: 'no client certificate' }
  const pin = spkiPin(cert)
  const clients = loadClients()
  if (clients.some((c) => c.pin === pin)) return { ok: true, pin, fresh: false }
  if (!takePairingOffer()) return { ok: false, pin, why: 'unknown key and pairing is closed' }
  clients.push({ pin, firstSeen: new Date().toISOString(), keyType: cert.publicKey.asymmetricKeyType })
  fs.writeFileSync(CLIENTS_FILE, JSON.stringify(clients, null, 2))
  return { ok: true, pin, fresh: true }
}

// Holds Windows awake for as long as this process lives, as Quay's keep-awake setting would.
function keepAwake() {
  if (process.platform !== 'win32') return
  const script = [
    "$sig = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'",
    '$t = Add-Type -MemberDefinition $sig -Name P -Namespace HeldConn -PassThru',
    '[void]$t::SetThreadExecutionState(0x80000001)',
    `Wait-Process -Id ${process.pid}`,
  ].join('; ')
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'ignore',
    windowsHide: true,
  })
  child.on('error', (err) => log('keep_awake_failed', { error: String(err) }))
  log('keep_awake', { pid: child.pid })
}

function run(args) {
  if (args.hosts.length === 0) throw new Error('run needs at least one --host')
  fs.mkdirSync(STATE, { recursive: true })

  let live = null // the one admitted connection
  let hbSeq = 0
  let alertSeq = 0
  const pendingAlerts = new Map() // id -> { sentAt, firstSentAt, sends }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 })

  const send = (conn, msg) => {
    if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(msg))
  }

  const drop = (conn, why) => {
    if (conn.closed) return
    conn.closed = true
    clearInterval(conn.timer)
    if (live === conn) live = null
    log('drop', { conn: conn.id, why, heldMs: Date.now() - conn.openedAt, remote: conn.remote })
    conn.ws.terminate()
  }

  const sendAlert = (conn, id) => {
    const alert = pendingAlerts.get(id)
    alert.sends++
    alert.sentAt = Date.now()
    log('alert_send', { conn: conn.id, id, sends: alert.sends, firstSentAt: alert.firstSentAt })
    send(conn, { t: 'alert', id, ts: alert.firstSentAt })
  }

  const raiseAlert = (kind) => {
    const id = ++alertSeq
    pendingAlerts.set(id, { firstSentAt: Date.now(), sentAt: 0, sends: 0, kind })
    if (live) sendAlert(live, id)
    else log('alert_waiting', { id, kind, why: 'no phone connected' })
  }

  const onMessage = (conn, raw) => {
    let msg
    try {
      msg = JSON.parse(String(raw))
    } catch {
      log('bad_frame', { conn: conn.id, bytes: raw.length })
      return
    }
    const now = Date.now()
    if (msg.t === 'hb_ack') {
      const sent = conn.hbSent.get(msg.seq)
      conn.hbSent.delete(msg.seq)
      conn.missed = 0
      log('hb_ack', { conn: conn.id, seq: msg.seq, rttMs: sent === undefined ? null : now - sent, phone: msg.s })
    } else if (msg.t === 'alert_ack') {
      const alert = pendingAlerts.get(msg.id)
      if (!alert) return
      pendingAlerts.delete(msg.id)
      log('alert_ack', {
        conn: conn.id, id: msg.id, kind: alert.kind, sends: alert.sends,
        // From the moment the alert was raised, across any drop, to the phone saying it posted it.
        delayMs: now - alert.firstSentAt,
        lastSendMs: now - alert.sentAt,
        posted: msg.posted === true, phone: msg.s,
      })
    } else if (msg.t === 'hello') {
      log('phone_hello', { conn: conn.id, ...msg, t: undefined })
    } else if (msg.t === 'log') {
      const lines = Array.isArray(msg.lines) ? msg.lines : []
      let upto = conn.logUpto
      for (const line of lines) {
        if (!line || !Number.isInteger(line.i) || line.i <= upto) continue
        fs.appendFileSync(PHONE_LOG, JSON.stringify({ rx: now, pin: conn.pin.slice(0, 12), ...line }) + '\n')
        upto = line.i
      }
      conn.logUpto = upto
      send(conn, { t: 'log_ack', upto })
    } else if (msg.t === 'test') {
      raiseAlert('asked')
    }
  }

  const adopt = (ws, req, pin) => {
    const conn = {
      id: `${Date.now().toString(36)}`, ws, pin, openedAt: Date.now(), closed: false,
      remote: `${req.socket.remoteAddress}:${req.socket.remotePort}`,
      hbSent: new Map(), missed: 0, logUpto: -1, timer: null,
    }
    if (live) drop(live, 'replaced by a newer connection')
    live = conn
    log('connect', {
      conn: conn.id, remote: conn.remote, pin: pin.slice(0, 12),
      tls: req.socket.getProtocol(), cipher: req.socket.getCipher().name,
    })
    send(conn, { t: 'hello', ts: Date.now(), heartbeatMs: HEARTBEAT_MS })
    for (const id of pendingAlerts.keys()) sendAlert(conn, id)

    conn.timer = setInterval(() => {
      if (conn.hbSent.size >= MISSED_BEFORE_DEAD) {
        drop(conn, `${conn.hbSent.size} heartbeats unanswered`)
        return
      }
      if (conn.hbSent.size > 0) log('hb_missed', { conn: conn.id, waiting: [...conn.hbSent.keys()] })
      const seq = ++hbSeq
      conn.hbSent.set(seq, Date.now())
      send(conn, { t: 'hb', seq, ts: Date.now() })
    }, HEARTBEAT_MS)

    ws.on('message', (raw) => onMessage(conn, raw))
    ws.on('close', (code) => drop(conn, `closed by the phone (${code})`))
    ws.on('error', (err) => drop(conn, `socket error: ${err.code ?? err.message}`))
  }

  const tlsOptions = {
    key: fs.readFileSync(KEY_FILE),
    cert: fs.readFileSync(CERT_FILE),
    minVersion: 'TLSv1.3',
    requestCert: true,
    // The chain is self-signed on purpose. OpenSSL still checks that the client
    // holds the private key; admitClient then pins the public key.
    rejectUnauthorized: false,
  }

  for (const host of args.hosts) {
    const server = https.createServer(tlsOptions, (req, res) => {
      res.writeHead(404).end()
    })
    server.on('upgrade', (req, socket, head) => {
      const admitted = admitClient(req.socket.getPeerX509Certificate())
      if (!admitted.ok) {
        log('refused', { remote: req.socket.remoteAddress, why: admitted.why, pin: admitted.pin?.slice(0, 12) })
        socket.destroy()
        return
      }
      if (admitted.fresh) log('paired', { pin: admitted.pin })
      wss.handleUpgrade(req, socket, head, (ws) => adopt(ws, req, admitted.pin))
    })
    server.on('tlsClientError', (err, socket) => {
      log('tls_error', { remote: socket.remoteAddress, error: err.code ?? err.message })
    })
    server.on('error', (err) => {
      log('listen_error', { host, error: err.code ?? err.message })
      process.exitCode = 1
    })
    server.listen(args.port, host, () => log('listening', { host, port: args.port }))
  }

  const scheduleAlert = () => {
    const minutes = args.alertMin + Math.random() * (args.alertMax - args.alertMin)
    setTimeout(() => {
      raiseAlert('random')
      scheduleAlert()
    }, minutes * 60_000)
    log('alert_scheduled', { inMinutes: Math.round(minutes) })
  }

  log('start', { pid: process.pid, node: process.version, alertMin: args.alertMin, alertMax: args.alertMax })
  keepAwake()
  scheduleAlert()

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
    process.on(signal, () => {
      log('stop', { signal })
      process.exit(0)
    })
  }
}

const [command, ...rest] = process.argv.slice(2)
try {
  const args = parseArgs(rest)
  if (command === 'init') init(args)
  else if (command === 'run') run(args)
  else throw new Error('usage: node server.mjs init|run [flags]')
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
