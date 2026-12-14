import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Event, Observation, Pool, Reserve } from './evidence.ts';
import { decide, type Decision } from './policy.ts';

type Receipt = { event: Event; cutoff: number; decision: Decision; reserves: Reserve[]; pools?: Pool[] };
type Incident = {
  id: string;
  status: 'open' | 'resolved';
  openedAt: number;
  openingEvent: Event;
  openingReason: string;
  recovery?: { resolvedAt: number; reserve: Reserve; trade: NonNullable<Decision['trade']> };
};
export type WatchlistState = { events: Receipt[]; incidents: Incident[]; lastApplied: number | null };
type Transition = 'opened' | 'resolved' | 'none';

export type Outcome = Decision & {
  duplicate: boolean;
  receipt?: { event: Event; cutoff: number; pools: Pool[] };
  transition: Transition;
  incident: Incident | null;
  counts: { events: number; incidents: number };
};

function incidentId(scope: string, event: Event): string {
  return createHash('sha256').update(JSON.stringify([scope, event.pool, event.signature])).digest('hex').slice(0, 24);
}

function evidenceReserves(observation: Observation): Reserve[] {
  return observation.pools.flatMap(({ reserve }) => reserve ? [reserve] : []);
}

export function watchlistScope(provenance: Observation['provenance'], watchlist: Observation['watchlist']): string {
  return JSON.stringify([provenance, watchlist.mint, watchlist.pools.map((pool) => pool.address).sort()]);
}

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
    const prior = state.incidents.at(-1) ?? null;
    const open = prior?.status === 'open' ? prior : null;
    let decision = decide(observation, open?.openedAt ?? null);
    const { event, cutoff } = observation;
    const previous = event && state.events.find((receipt) =>
      receipt.event.signature === event.signature && receipt.event.pool === event.pool);
    let duplicate = false;
    let transition: Transition = 'none';
    let changed = false;

    if (decision.decision !== 'unknown' && previous) {
      decision = previous.decision;
      duplicate = true;
    } else if (cutoff !== null && state.lastApplied !== null && cutoff < state.lastApplied &&
        decision.decision !== 'unknown' && decision.decision !== 'no_incident') {
      decision = { decision: 'unknown', reason: 'Replay cutoff precedes the latest persisted decision.' };
    } else if (cutoff !== null) {
      if (event && (decision.decision === 'coverage_failed' || decision.decision === 'coverage_maintained')) {
        state.events.push({ event, cutoff, decision, reserves: evidenceReserves(observation), pools: observation.pools });
        changed = true;
        if (decision.decision === 'coverage_failed' && !open) {
          state.incidents.push({ id: incidentId(scope, event), status: 'open', openedAt: cutoff,
            openingEvent: event, openingReason: decision.reason });
          transition = 'opened';
        }
      } else if (decision.decision === 'recovered' && open) {
        const pool = observation.pools.find((item) => item.address === decision.coveredBy)!;
        open.status = 'resolved';
        open.recovery = { resolvedAt: cutoff, reserve: pool.reserve!, trade: decision.trade! };
        changed = true;
        transition = 'resolved';
      }
    }

    if (changed) {
      state.lastApplied = cutoff;
      db.prepare(`INSERT INTO watchlists (scope, state) VALUES (?, ?)
        ON CONFLICT (scope) DO UPDATE SET state = excluded.state`).run(scope, JSON.stringify(state));
    }
    const receipt = duplicate && previous ? {
      event: previous.event,
      cutoff: previous.cutoff,
      pools: previous.pools ?? watchlist.pools.map((pool, index) => ({
        ...pool,
        reserve: previous.reserves.length === watchlist.pools.length ? previous.reserves[index] :
          previous.reserves.length === 1 && pool.address === previous.decision.coveredBy ? previous.reserves[0] : null,
        trades: previous.decision.trade && pool.address === previous.decision.coveredBy ? [previous.decision.trade] : [],
      })),
    } : undefined;
    const outcome: Outcome = { ...decision, duplicate, receipt, transition, incident: state.incidents.at(-1) ?? null,
      counts: { events: state.events.length, incidents: state.incidents.length } };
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
