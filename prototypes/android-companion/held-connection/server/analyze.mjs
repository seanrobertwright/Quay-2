// Reads state/server-log.jsonl and state/phone-log.jsonl and reports one night
// of the held-connection measurement (issue #1456) against its pass marks.
//
//   node analyze.mjs --from 2026-12-27T22:30 --to 2026-12-28T07:00
//
// Times are this PC's local time, in and out.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const STATE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'state')
const ALERT_PASS_MS = 60_000

// The only place a time is parsed or printed.
function parseLocal(flag, text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(text ?? '')
  if (!m) throw new Error(`${flag} must look like 2026-12-27T22:30, got "${text}"`)
  const [year, month, day, hour, minute] = m.slice(1).map(Number)
  const date = new Date(year, month - 1, day, hour, minute)
  if (date.getMonth() !== month - 1 || date.getDate() !== day || hour > 23 || minute > 59) {
    throw new Error(`${flag} is not a real time: "${text}"`)
  }
  return date.getTime()
}

function clock(ms) {
  const d = new Date(ms)
  const two = (n) => String(n).padStart(2, '0')
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

function span(ms) {
  if (ms < 1000) return `${ms} ms`
  if (ms < 120_000) return `${(ms / 1000).toFixed(1)} s`
  return `${(ms / 60_000).toFixed(1)} min`
}

function readLines(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

function args(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--from') out.from = parseLocal('--from', argv[i + 1])
    else if (argv[i] === '--to') out.to = parseLocal('--to', argv[i + 1])
    else throw new Error(`unknown flag ${argv[i]}`)
  }
  if (out.from === undefined || out.to === undefined) throw new Error('usage: node analyze.mjs --from <time> --to <time>')
  if (out.to <= out.from) throw new Error('--to is not after --from')
  return out
}

function main() {
  const { from, to } = args(process.argv.slice(2))
  const inWindow = (ms) => ms >= from && ms <= to
  const server = readLines(path.join(STATE, 'server-log.jsonl'))
  const night = server.filter((e) => inWindow(e.ts))

  // A reconnect can deliver the same phone line twice; the install id and line number name it.
  const seen = new Set()
  const phone = readLines(path.join(STATE, 'phone-log.jsonl')).filter((e) => {
    const key = `${e.e}:${e.i}`
    if (seen.has(key)) return false
    seen.add(key)
    return inWindow(e.t)
  })

  console.log(`Window: ${clock(from)} to ${clock(to)} (${span(to - from)})\n`)

  console.log('## Connection')
  const drops = night.filter((e) => e.ev === 'drop')
  const connects = night.filter((e) => e.ev === 'connect')
  console.log(`connects: ${connects.length}, drops: ${drops.length}`)
  for (const d of drops) {
    const back = server.find((e) => e.ev === 'connect' && e.ts > d.ts)
    const away = back ? span(back.ts - d.ts) : 'never came back'
    console.log(`  drop at ${clock(d.ts)} after holding ${span(d.heldMs)}; away ${away}; ${d.why}`)
  }
  for (const e of night.filter((x) => ['refused', 'tls_error', 'listen_error', 'start', 'stop'].includes(x.ev))) {
    console.log(`  ${e.ev} at ${clock(e.ts)} ${e.why ?? e.error ?? ''}`)
  }

  console.log('\n## Heartbeats')
  const acks = night.filter((e) => e.ev === 'hb_ack' && e.rttMs !== null)
  const rtts = acks.map((e) => e.rttMs).sort((a, b) => a - b)
  const missed = night.filter((e) => e.ev === 'hb_missed')
  console.log(`answered: ${acks.length}, a heartbeat still unanswered when the next was due: ${missed.length}`)
  if (rtts.length > 0) {
    console.log(`answer time: median ${span(percentile(rtts, 50))}, 95th ${span(percentile(rtts, 95))}, worst ${span(rtts.at(-1))}`)
    console.log(`answers slower than 5 s: ${rtts.filter((r) => r > 5000).length}`)
  }
  for (const m of missed) console.log(`  unanswered at ${clock(m.ts)}: ${m.waiting.join(', ')}`)

  console.log('\n## Alerts')
  const raised = new Map()
  for (const e of night) {
    if (e.ev === 'alert_send' && !raised.has(e.id)) raised.set(e.id, { at: e.firstSentAt })
    if (e.ev === 'alert_waiting' && !raised.has(e.id)) raised.set(e.id, { at: e.ts })
  }
  for (const e of server) {
    if (e.ev === 'alert_ack' && raised.has(e.id)) Object.assign(raised.get(e.id), { ack: e })
  }
  let late = 0
  let lost = 0
  for (const [id, a] of raised) {
    if (!a.ack) {
      lost++
      console.log(`  alert ${id} raised ${clock(a.at)}: NEVER ANSWERED`)
      continue
    }
    const ok = a.ack.delayMs <= ALERT_PASS_MS && a.ack.posted
    if (!ok) late++
    const doze = a.ack.phone?.idle ? 'deep Doze' : a.ack.phone?.light ? 'light Doze' : a.ack.phone?.screen ? 'screen on' : 'screen off'
    console.log(`  alert ${id} raised ${clock(a.at)}: ${span(a.ack.delayMs)}${a.ack.sends > 1 ? ` (${a.ack.sends} sends)` : ''}, ${a.ack.posted ? 'shown' : 'NOT SHOWN'}, ${doze}, ${a.ack.phone?.net}${ok ? '' : '  <-- over 60 s'}`)
  }
  console.log(`raised: ${raised.size}, late or not shown: ${late}, never answered: ${lost}`)
  console.log(`PASS MARK 1 (every alert within 60 s): ${raised.size > 0 && late === 0 && lost === 0 ? 'PASS' : 'FAIL'}`)

  console.log('\n## Phone state, from the heartbeat answers')
  const snaps = acks.map((e) => e.phone).filter(Boolean)
  if (snaps.length >= 2) {
    const first = snaps[0]
    const last = snaps.at(-1)
    const count = (test) => snaps.filter(test).length
    const pct = (n) => `${((100 * n) / snaps.length).toFixed(0)}%`
    console.log(`battery: ${first.batt}% at ${clock(first.t)} to ${last.batt}% at ${clock(last.t)} (${first.batt - last.batt} points, ${((first.uAh - last.uAh) / 1000).toFixed(0)} mAh)`)
    console.log(`charging at any answer: ${count((s) => s.chg) > 0 ? 'YES, the battery numbers are not a clean run' : 'no'}`)
    console.log(`answers in deep Doze: ${pct(count((s) => s.idle))}, light Doze: ${pct(count((s) => s.light))}, screen on: ${pct(count((s) => s.screen))}`)
    const awake = last.up - first.up
    const elapsed = last.er - first.er
    console.log(`CPU asleep for ${((100 * (elapsed - awake)) / elapsed).toFixed(0)}% of the time between the first and last answer`)
    console.log(`networks seen: ${[...new Set(snaps.map((s) => s.net))].join(', ')}`)
    console.log(`battery exemption held: ${count((s) => !s.exempt) === 0 ? 'yes' : 'NO for some answers'}; battery saver on: ${count((s) => s.saver) > 0 ? 'yes at times' : 'no'}`)
    console.log(`last answer ${clock(last.t)}, ${span(to - acks.at(-1).ts)} before the window closed`)
  } else {
    console.log('fewer than two answers in the window')
  }
  const restarts = phone.filter((e) => ['service_restarted', 'service_destroyed', 'foreground_refused', 'boot_start_refused'].includes(e.ev))
  console.log(`PASS MARK 2 (service still running in the morning): ${snaps.length >= 2 && to - acks.at(-1).ts < 3 * 60_000 && restarts.length === 0 ? 'PASS' : 'CHECK BY HAND'}`)
  console.log('PASS MARK 3 (app at 5% of a full charge or less): from the phone\'s own battery screen, noted by the operator')

  console.log('\n## Phone events')
  const byKind = new Map()
  for (const e of phone) byKind.set(e.ev, (byKind.get(e.ev) ?? 0) + 1)
  console.log([...byKind].map(([k, n]) => `${k}: ${n}`).join(', ') || 'none uploaded for this window')
  const notable = ['drop', 'stale', 'connect_failed', 'service_restarted', 'service_destroyed', 'foreground_refused',
    'boot_receiver', 'started_at_boot', 'boot_start_refused', 'net_lost', 'tls_setup_failed', 'app_opened']
  for (const e of phone) {
    const blocked = e.ev === 'net_blocked' && e.blocked === true
    const watchdog = e.ev === 'connecting' && e.why === 'watchdog'
    if (!notable.includes(e.ev) && !blocked && !watchdog) continue
    const s = e.s ? ` [${e.s.idle ? 'deep Doze' : e.s.light ? 'light Doze' : e.s.screen ? 'screen on' : 'screen off'}, ${e.s.net}, ${e.s.batt}%]` : ''
    console.log(`  ${clock(e.t)} ${e.ev}${e.why ? `: ${e.why}` : ''}${e.action ? `: ${e.action}` : ''}${watchdog ? ' (the 10-minute alarm found the link down)' : ''}${s}`)
  }
}

try {
  main()
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
