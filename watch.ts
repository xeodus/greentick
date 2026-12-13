import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { report } from './brief.ts';
import { at, watchlist, windowSeconds } from './evidence.ts';
import { investigate, materialSeeds, provider, type Request, type Seed } from './live-evidence.ts';
import { applyReplay, watchlistScope } from './state.ts';

const retentionSeconds = 900;
const maxInvestigations = 3;
const pollMilliseconds = 60_000;

async function main() {
  const { values } = parseArgs({ options: {
    watchlist: { type: 'string', default: 'irene' }, once: { type: 'boolean' },
    json: { type: 'boolean' }, state: { type: 'string', default: '.greentick.sqlite' },
    fixture: { type: 'string' },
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
  const provenance = values.fixture ? 'synthetic' : 'live';
  const scope = watchlistScope(provenance, watchlist);
  const api = provider(request, key);
  const db = new DatabaseSync(values.state!, { timeout: 5000 });
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  function emit(status: string, message: string, details = {}) {
    console.log(values.json ? JSON.stringify({ status, provenance, message, ...details }) :
      `${provenance === 'synthetic' ? 'Synthetic provider fixture' : 'Live investigation'} | ${message}`);
  }
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS watchlists (scope TEXT PRIMARY KEY, state TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS pending_withdrawals (
        scope TEXT NOT NULL, signature TEXT NOT NULL, block_time INTEGER NOT NULL,
        slot INTEGER NOT NULL, seed TEXT NOT NULL, PRIMARY KEY (scope, signature)
      ) STRICT`);
    const enqueue = db.prepare('INSERT OR IGNORE INTO pending_withdrawals VALUES (?, ?, ?, ?, ?)');
    const remove = db.prepare('DELETE FROM pending_withdrawals WHERE scope = ? AND signature = ?');
    const pending = db.prepare('SELECT seed, block_time FROM pending_withdrawals WHERE scope = ? ORDER BY block_time, slot, signature');
    const persisted = db.prepare('SELECT state FROM watchlists WHERE scope = ?');
    async function cycle() {
      const now = fixedNow ?? Math.floor(Date.now() / 1000);
      const record = persisted.get(scope);
      const completed = new Set<string>(record ?
        JSON.parse(String(record.state)).events.map(({ event }: { event: { signature: string } }) => event.signature) : []);
      let scanned = false;
      let truncated = false;
      let outsideWindow = 0;
      try {
        const page = materialSeeds(await api.events());
        truncated = page.truncated;
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const seed of page.seeds) {
            const timestamp = at(seed.block_timestamp);
            if (timestamp >= now - retentionSeconds && timestamp <= now) {
              if (!completed.has(seed.tx_hash)) enqueue.run(scope, seed.tx_hash, timestamp, seed.block_number, JSON.stringify(seed));
            } else {
              outsideWindow++;
            }
          }
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        scanned = true;
      } catch (error) {
        emit('scan_unknown', error instanceof Error ? error.message : 'Withdrawal scan unavailable.');
      }
      if (truncated) emit('scan_incomplete', 'CoinGecko has more pages. This cycle checks the first page only.');
      let attempted = 0;
      let deferred = 0;
      let expired = 0;
      for (const row of pending.all(scope)) {
        if (stop.signal.aborted) break;
        const seed: Seed = JSON.parse(String(row.seed));
        if (completed.has(seed.tx_hash)) {
          remove.run(scope, seed.tx_hash);
          continue;
        }
        const blockTime = Number(row.block_time);
        if (blockTime < now - retentionSeconds) {
          expired++;
          remove.run(scope, seed.tx_hash);
          emit('expired', 'Investigation aged out without a verdict. Incident state was preserved.', { signature: seed.tx_hash });
          continue;
        }
        if (blockTime + windowSeconds > now || attempted >= maxInvestigations) {
          deferred++;
          continue;
        }
        attempted++;
        const observation = await investigate(api, seed, provenance);
        const outcome = applyReplay(db, observation);
        const result = report(observation, outcome);
        if (values.json) console.log(JSON.stringify({ status: outcome.decision === 'unknown' ? 'unknown' : 'decided', ...result }));
        else console.log(result.brief);
        if (outcome.decision === 'unknown') {
          // Keep newer decisions behind the unresolved cutoff so retrying it cannot rewrite later state.
          break;
        }
        remove.run(scope, seed.tx_hash);
      }
      if (deferred) emit('pending', `${deferred} withdrawal(s) queued for a later cycle.`, { count: deferred });
      if (scanned && !truncated && !attempted && !deferred && !expired) {
        emit('quiet', 'No new eligible withdrawal observed in the 15-minute scan window.', { outsideWindow });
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
    db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof SyntaxError ? 'Invalid provider fixture JSON.' : error.message);
  process.exitCode = 1;
});
