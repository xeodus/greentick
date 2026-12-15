import { DatabaseSync } from 'node:sqlite';
import type { Observation } from './evidence.ts';
import {transitionReplay,watchlistScope,type Outcome,type WatchlistState} from './lifecycle.ts';
export {watchlistScope,type Outcome,type WatchlistState};
export function applyReplay(statePath: string | DatabaseSync, observation: Observation, onCommit?: (outcome: Outcome) => void): Outcome {
  const { watchlist } = observation;
  const scope = watchlistScope(observation.provenance, watchlist);
  const db = typeof statePath === 'string' ? new DatabaseSync(statePath, { timeout: 5000 }) : statePath;
  let transaction = false;
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS watchlists (
      scope TEXT PRIMARY KEY, state TEXT NOT NULL
    ) STRICT`);
    db.exec('BEGIN IMMEDIATE');
    transaction = true;
    const row = db.prepare('SELECT state FROM watchlists WHERE scope = ?').get(scope);
    const state: WatchlistState = row ? JSON.parse(String(row.state)) : { events: [], incidents: [], lastApplied: null };
    const {changed,outcome}=transitionReplay(state,observation,scope);
    if(changed){
      db.prepare(`INSERT INTO watchlists (scope, state) VALUES (?, ?)
        ON CONFLICT (scope) DO UPDATE SET state = excluded.state`).run(scope, JSON.stringify(state));
    }
    onCommit?.(outcome);
    db.exec('COMMIT');
    transaction = false;
    return outcome;
  } catch (error) {
    if (transaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    if (typeof statePath === 'string') db.close();
  }
}
