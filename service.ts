import { timingSafeEqual, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadObservation } from './evidence.ts';
import { activity, currentState, initPilot, readHealth, recordDecision } from './pilot-store.ts';
import { applyReplay, watchlistScope } from './state.ts';
import { telegramClient, telegramLoop } from './telegram.ts';
import { irene, loadConfig, watchlistOf } from './watch-config.ts';
import { runWatch } from './watch.ts';

const mode = process.env.GREENTICK_MODE ?? 'demo';
if (mode !== 'demo' && mode !== 'live') throw new Error('Choose demo or live mode.');
const demo = mode === 'demo';
const configPath = process.env.GREENTICK_CONFIG;
const config = !demo && configPath ? loadConfig(configPath) : irene;
const watchlist = watchlistOf(config);
const scope = watchlistScope('live', watchlist);
const statePath = process.env.GREENTICK_STATE ?? '.greentick-pilot.sqlite';
const password = process.env.GREENTICK_CONSOLE_PASSWORD;
const botToken = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_ALLOWED_CHAT_ID;
if (!demo && (!password || password.length < 16 || !botToken || !chatId || !/^\d+$/.test(chatId) ||
    !process.env.COINGECKO_API_KEY)) throw new Error('Live mode requires provider credentials, a private Telegram chat and a console password of at least 16 characters.');
const call = !demo ? telegramClient(botToken!) : null;
const publicConsole = !demo && process.env.GREENTICK_CONSOLE_URL ? new URL(process.env.GREENTICK_CONSOLE_URL) : null;
if (publicConsole && (publicConsole.protocol !== 'https:' || publicConsole.href !== publicConsole.origin + '/')) {
  throw new Error('The Telegram console link must be an HTTPS origin.');
}

const db = new DatabaseSync(demo ? ':memory:' : statePath, { timeout: 5000 });
initPilot(db);
const scopes = demo ? ['irene', 'pump'].map((name) => {
  const observation = loadObservation(undefined, name);
  const historicalScope = watchlistScope('historical', observation.watchlist);
  applyReplay(db, observation, (outcome) => recordDecision(db, historicalScope, observation, outcome,
    observation.event?.signature ?? name, observation.cutoff ?? 0, false));
  return historicalScope;
}) : [scope];

const stop = new AbortController();
const hash = (value: string) => createHash('sha256').update(value).digest();
const requiredAuth = hash('Basic ' + Buffer.from(`operator:${password ?? ''}`).toString('base64'));
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const json = (status: number, payload: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  };
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') return json(405, { error: 'Read-only endpoint.' });
  if (url.pathname === '/healthz') return json(200, { ok: !stop.signal.aborted });
  if (!demo && !timingSafeEqual(hash(req.headers.authorization ?? ''), requiredAuth)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="GreenTick", charset="UTF-8"');
    return json(401, { error: 'Operator authentication required.' });
  }
  if (url.pathname.startsWith('/api/')) {
    const page = Number(url.searchParams.get('page') ?? '0');
    if (!Number.isSafeInteger(page) || page < 0 || page > 1000) return json(400, { error: 'Invalid page.' });
    const health = demo ? null : readHealth(db, scope);
    const stale = !health || Math.floor(Date.now() / 1000) - health.attemptedAt >= 180;
    const events = scopes.flatMap((item) => activity(db, item, page)).sort((a,b) => (b.cutoff ?? 0) - (a.cutoff ?? 0));
    const incidents = scopes.flatMap((item) => (currentState(db, item)?.incidents ?? []).map((incident) => ({
      ...incident, provenance: demo ? 'historical' : 'live',
      acknowledgedAt: db.prepare('SELECT time FROM pilot_ack WHERE scope=? AND incident=?').get(item, incident.id)?.time ?? null,
    }))).reverse();
    const delivery = demo ? [] : db.prepare('SELECT status, count(*) AS count FROM pilot_outbox WHERE scope=? GROUP BY status').all(scope);
    const gaps = demo ? [] : db.prepare('SELECT start,end,reason FROM pilot_gaps WHERE scope=? ORDER BY end DESC LIMIT 10').all(scope);
    if (url.pathname === '/api/overview') return json(200, { mode, watchlist, health, stale, activity: events, incidents: incidents.slice(0,30), delivery, gaps });
    if (url.pathname === '/api/activity') return json(200, { activity: events });
    if (url.pathname === '/api/watchlists') return json(200, { watchlist });
    if (url.pathname === '/api/watchlists/irene' || url.pathname === '/api/health') return json(200, { mode, watchlist, health, stale, delivery, gaps });
    if (url.pathname === '/api/incidents') return json(200, { incidents: incidents.slice(page * 30, page * 30 + 30) });
    const match = /^\/api\/incidents\/([a-f0-9]{24})$/.exec(url.pathname);
    if (match) {
      const incident = incidents.find(({id}) => id === match[1]);
      if (!incident) return json(404, { error: 'Incident unavailable.' });
      const evidence = scopes.flatMap((item) => db.prepare(`SELECT result FROM pilot_activity
        WHERE scope=? AND json_extract(result,'$.incident.id')=? ORDER BY cutoff ASC LIMIT 100`).all(item, incident.id))
        .map(({result}) => JSON.parse(String(result)));
      return json(200, { incident, evidence });
    }
    return json(404, { error: 'Unknown API route.' });
  }
  const asset = /^\/assets\/[\w.-]+\.(js|css)$/.exec(url.pathname);
  const page = /^\/(?:incidents\/[a-f0-9]{24}|watchlists\/irene)?$/.test(url.pathname);
  if (!asset && !page) return json(404, { error: 'Page unavailable.' });
  try {
    const data = readFileSync(new URL(`./dist${asset ? url.pathname : '/index.html'}`, import.meta.url));
    res.writeHead(200, { 'content-type': asset ? (asset[1] === 'js' ? 'text/javascript' : 'text/css') : 'text/html; charset=utf-8' });
    res.end(data);
  } catch {
    json(503, { error: 'Console assets unavailable. Run npm run build.' });
  }
});

const host = process.env.GREENTICK_BIND ?? '127.0.0.1';
const port = Number(process.env.PORT ?? '3000');
server.listen(port, host, () => console.log(`GreenTick ${mode} console listening on ${host}:${port}`));
const workers: Promise<void>[] = [];
if (call) {
  const args = ['--state', statePath, '--json'];
  if (configPath) args.push('--config', configPath);
  workers.push(runWatch(args, { notify: true, signal: stop.signal }).catch(() => {
    console.error('Monitoring worker stopped.');
    process.exitCode = 1;
    shutdown();
  }));
  workers.push(telegramLoop(db, scope, chatId!, call,
    [watchlist.name, ...watchlist.pools.map(({ name, address }) => `${name} · ${address}`),
      '$25,000 minimum withdrawal · 10 WSOL + qualifying trade · five-minute window'].join('\n'),
    stop.signal, publicConsole?.origin));
}
function shutdown() {
  if (stop.signal.aborted) return;
  stop.abort();
  server.close(() => { void Promise.allSettled(workers).then(() => db.close()); });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
