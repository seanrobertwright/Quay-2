// A stand-in for `laya-serve` in Quay's tests (#1345), run as `node fake_laya_serve.mjs [flags]`.
// Like the real one it takes its address from LAYA_HOST and LAYA_PORT and binds only once it has
// "loaded". It answers GET /openapi.json with laya-serve's title and paths, GET /health, and
// POST /v1/systemone. Flags tell it how to misbehave:
//
//   --slow-ms N     wait N ms before binding the port, as a model load does
//   --exit-ms N     exit with code 3 N ms after starting
//   --hang          bind the port but never answer a request
//   --env-out FILE  write the LAYA_* variables it was given to FILE as JSON before binding
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const slowMs = Number(flag('--slow-ms') ?? 0);
const exitMs = flag('--exit-ms');
const hang = args.includes('--hang');
const envOut = flag('--env-out');

if (exitMs !== undefined) setTimeout(() => process.exit(3), Number(exitMs));

if (envOut) {
  const laya = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase().startsWith('LAYA_')));
  writeFileSync(envOut, JSON.stringify(laya));
}

const OPENAPI = JSON.stringify({
  openapi: '3.1.0',
  info: { title: 'laya-serve', version: '0.6.0' },
  paths: { '/health': {}, '/v1/systemone': { post: {} } },
});

const server = createServer((req, res) => {
  if (hang) return;
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body);
  };
  if (req.method === 'GET' && req.url === '/openapi.json') return json(200, OPENAPI);
  if (req.method === 'GET' && req.url === '/health') return json(200, '{"status":"ok"}');
  if (req.method === 'POST' && req.url === '/v1/systemone') return json(200, '{"answers":{},"usage":{}}');
  json(404, '{"detail":"Not Found"}');
});

setTimeout(() => server.listen(Number(process.env.LAYA_PORT), process.env.LAYA_HOST ?? '0.0.0.0'), slowMs);
