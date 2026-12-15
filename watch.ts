import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { decide } from './policy.ts';
import { report } from './brief.ts';
import { at, rpcUrl, windowSeconds, type Observation } from './evidence.ts';
import { investigate, materialSeeds, provider, verify, type Request, type Seed } from './live-evidence.ts';
import { applyReplay, watchlistScope } from './state.ts';

import { irene, loadConfig, watchlistOf } from './watch-config.ts';
import { currentState, initPilot, readHealth, recordDecision, recordScan, setHealth } from './pilot-store.ts';

const retentionSeconds = 900;
const maxInvestigations = 3;
const pollMilliseconds = 60_000;

export async function runWatch(args = process.argv.slice(2), options: { notify?: boolean; signal?: AbortSignal } = {}) {
  const { values } = parseArgs({ args, options: {
    watchlist: { type: 'string', default: 'irene' }, once: { type: 'boolean' },
    json: { type: 'boolean' }, state: { type: 'string', default: '.greentick.sqlite' },
    fixture: { type: 'string' }, config: { type: 'string' },
  } });
  if (values.watchlist !== 'irene') throw new Error('Choose --watchlist irene.');
  if (values.fixture && !values.once) throw new Error('Provider fixtures require --once.');
  let request: Request = fetch;
  let fixedNow: number | undefined;
  let key = process.env.COINGECKO_API_KEY;
  if (values.fixture) {
    const fixture = JSON.parse(readFileSync(values.fixture, 'utf8'));
    if (fixture?.provenance !== 'synthetic' || typeof fixture.responses !== 'object' ||
        !fixture.responses || !Number.isSafeInteger(at(fixture.now))) {
      throw new Error('Provider fixture must have synthetic provenance, a clock and response mappings.');
    }
    fixedNow = at(fixture.now);
    key = 'synthetic';
    request = async (url, init) => {
      const rpc = init?.method === 'POST' ? JSON.parse(String(init.body)) : null;
      const lookup = rpc ? JSON.stringify([rpc.method, ...rpc.params]) : url;
      const saved = Object.hasOwn(fixture.responses, lookup) ? fixture.responses[lookup] : undefined;
      return saved ? Response.json(saved.body ?? null, { status: saved.status ?? 200 }) : Response.json(null, { status: 404 });
    };
  }
  if (!key || /[\r\n]/.test(key)) throw new Error('Set COINGECKO_API_KEY in the environment.');
  const config = values.config ? loadConfig(values.config) : irene;
  const watchlist = watchlistOf(config);
  const endpoint = new URL(process.env.GREENTICK_RPC_URL ?? rpcUrl);
  if (endpoint.protocol !== 'https:') throw new Error('Solana RPC endpoint must use HTTPS.');
  const provenance = values.fixture ? 'synthetic' : 'live';
  const scope = watchlistScope(provenance, watchlist);
  const api = provider(request, key, config, endpoint.href === rpcUrl + "/" ? rpcUrl : endpoint.href);
  const db = new DatabaseSync(values.state!, { timeout: 5000 });
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  options.signal?.addEventListener('abort', shutdown, { once: true });
  function emit(status: string, message: string, details = {}) {
    console.log(values.json ? JSON.stringify({ status, provenance, message, ...details }) :
      `${provenance === 'synthetic' ? 'Synthetic provider fixture' : 'Live investigation'} | ${message}`);
  }
  try {
    initPilot(db);
    db.exec(`CREATE TABLE IF NOT EXISTS pending_withdrawals (
      scope TEXT NOT NULL, signature TEXT NOT NULL, block_time INTEGER NOT NULL,
      slot INTEGER NOT NULL, seed TEXT NOT NULL, PRIMARY KEY (scope, signature)
    ) STRICT`);
    const enqueue = db.prepare('INSERT OR IGNORE INTO pending_withdrawals VALUES (?, ?, ?, ?, ?)');
    const remove = db.prepare('DELETE FROM pending_withdrawals WHERE scope = ? AND signature = ?');
    const pending = db.prepare(`SELECT p.*, i.attempts, i.next_at, i.observation FROM pending_withdrawals p
      LEFT JOIN pilot_investigations i USING(scope,signature) WHERE p.scope=? ORDER BY block_time,slot,signature`);
    const save = db.prepare(`INSERT INTO pilot_investigations VALUES(?,?,?,?,?,?)
      ON CONFLICT(scope,signature) DO UPDATE SET attempts=excluded.attempts,next_at=excluded.next_at,
      observation=excluded.observation,reason=excluded.reason`);
    const gap = db.prepare('INSERT OR IGNORE INTO pilot_gaps VALUES(?,?,?,?)');
    const notify = options.notify === true && provenance === 'live';
    let lastRecovery = 0;
    function apply(observation: Observation, id: string, now: number) {
      const outcome = applyReplay(db, observation, (result) => recordDecision(db, scope, observation, result, id, fixedNow ?? Math.floor(Date.now()/1000), notify));
      const result = report(observation, outcome);
      if (values.json) console.log(JSON.stringify({ status: outcome.decision === 'unknown' ? 'unknown' : 'decided', ...result }));
      else console.log(result.brief);
      return outcome;
    }

    async function cycle() {
      const now = fixedNow ?? Math.floor(Date.now() / 1000);
      const scanStarted = performance.now();
      const previousHealth = readHealth(db, scope);
      const completed = new Set(currentState(db, scope)?.events.map(({ event }) => event.signature) ?? []);
      let observed = false;
      let scanned = false;
      let complete = false;
      let outsideWindow = 0;
      let detail = '';
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let pageIndex = 0; pageIndex < (values.fixture ? 1 : 3); pageIndex++) {
        try {
          const page = materialSeeds(await api.events(cursor));
          scanned = true;
          for (const seed of page.seeds) {
            const timestamp = at(seed.block_timestamp);
            if (timestamp >= now - retentionSeconds && timestamp <= now) {
              observed = true;
              if (!completed.has(seed.tx_hash)) enqueue.run(scope, seed.tx_hash, timestamp, seed.block_number, JSON.stringify(seed));
            } else outsideWindow++;
          }
          if (!page.cursor) { complete = !page.truncated; break; }
          if (cursors.has(page.cursor)) break;
          cursors.add(page.cursor);
          cursor = page.cursor;
        } catch (error) {
          detail = error instanceof Error ? error.message : 'Withdrawal scan unavailable.';
          if (!scanned) emit('scan_unknown', detail);
          break;
        }
      }
      if (scanned && !complete) {
        detail ||= 'CoinGecko discovery exceeded the page budget or returned a repeated cursor.';
        emit('scan_incomplete', detail);
      }
      if (!complete) gap.run(scope, now - retentionSeconds, now, detail);
      if (previousHealth && previousHealth.attemptedAt < now - retentionSeconds) {
        gap.run(scope, previousHealth.attemptedAt, now - retentionSeconds, 'Monitor offline beyond the discovery window.');
      }
      const rows = pending.all(scope);
      recordScan(db, scope, { attemptedAt: now, completeAt: complete ? now : previousHealth?.completeAt ?? null,
        status: complete ? 'complete' : scanned ? 'incomplete' : 'unavailable', pending: rows.length, detail }, notify, watchlist.name, Math.round(performance.now()-scanStarted));
      let attempted = 0;
      let deferred = 0;
      let expired = 0;
      let blocked = false;
      for (const row of rows) {
        if (stop.signal.aborted) break;
        const seed: Seed = JSON.parse(String(row.seed));
        const id = seed.tx_hash;
        if (completed.has(id)) { remove.run(scope, id); continue; }
        const blockTime = Number(row.block_time);
        let observation: Observation | null = row.observation ? JSON.parse(String(row.observation)) : null;
        if (!observation && blockTime < now - retentionSeconds) {
          expired++;
          gap.run(scope, blockTime, blockTime + windowSeconds, String(row.attempts ?
            'Investigation expired after evidence retries.' : 'Investigation expired before acquiring evidence.'));
          remove.run(scope, id);
          emit('expired', 'Investigation aged out without a verdict. Incident state was preserved.', { signature: id });
          continue;
        }
        if (!observation && (blockTime + windowSeconds > now || attempted >= maxInvestigations ||
            (!values.fixture && Number(row.next_at) > now))) {
          blocked = true;
          deferred++;
          continue;
        }
        if (!observation) {
          attempted++;
          observation = await investigate(api, seed, provenance, config);
          const attempts = Number(row.attempts ?? 0) + 1;
          const outcome = decide(observation, null);
          const conclusive = outcome.decision !== 'unknown';
          save.run(scope, id, attempts, now + Math.min(300, 30 * 2 ** Math.min(attempts - 1, 4)),
            conclusive ? JSON.stringify(observation) : null, outcome.reason);
          if (!conclusive) {
            apply(observation, id, now);
            blocked = true;
            continue;
          }
        }
        if (blocked) { deferred++; continue; }
        const applied = apply(observation, id, now);
        if (applied.decision === 'unknown') gap.run(scope, blockTime, blockTime + windowSeconds, applied.reason);
        remove.run(scope, id);
      }
      const remaining = pending.all(scope).length;
      const health = readHealth(db, scope)!;
      setHealth(db, scope, { ...health, pending: remaining, quiet: complete && !observed && !remaining && !expired && !attempted });
      if (deferred) emit('pending', `${deferred} withdrawal(s) queued for a later cycle.`, { count: deferred });
      if (complete && !attempted && !deferred && !expired && !remaining) {
        emit('quiet', 'No new eligible withdrawal observed in the 15-minute scan window.', { outsideWindow });
      }
      if (notify && complete && !remaining && now - lastRecovery >= windowSeconds && !stop.signal.aborted) {
        const open = currentState(db, scope)?.incidents.at(-1);
        if (open?.status === 'open' && now - 30 > open.openedAt) {
          lastRecovery = now;
          const recovery = await verify(api, now - 30, provenance, config);
          apply(recovery, `recovery-check:${open.id}`, now);
        }
      }
    }
    do {
      await cycle();
      if (values.once || stop.signal.aborted) break;
      await delay(pollMilliseconds, undefined, { signal: stop.signal }).catch(() => undefined);
    } while (!stop.signal.aborted);
  } finally {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
    options.signal?.removeEventListener('abort', shutdown);
    db.close();
  }
}

if (import.meta.main) runWatch().catch((error) => {
  console.error(error instanceof SyntaxError ? 'Invalid provider fixture JSON.' : error.message);
  process.exitCode = 1;
});
