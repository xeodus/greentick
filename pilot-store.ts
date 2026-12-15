import { DatabaseSync } from 'node:sqlite';
import { operatorReport } from './operator-report.ts';
import type { Observation } from './evidence.ts';
import type { Outcome, WatchlistState } from './state.ts';

export const rehearsalPath = '.greentick-pilot.sqlite.rehearsal';

export type Report = ReturnType<typeof operatorReport>;
export type Health = { quiet?: boolean; attemptedAt: number; completeAt: number | null; status: 'complete' | 'incomplete' | 'unavailable'; pending: number; detail: string };

export function initPilot(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS watchlists(scope TEXT PRIMARY KEY,state TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_activity(
      scope TEXT NOT NULL, item TEXT NOT NULL, cutoff INTEGER NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY(scope,item)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pilot_activity_time ON pilot_activity(scope, cutoff DESC, item DESC);
    CREATE TABLE IF NOT EXISTS pilot_scans(
      scope TEXT NOT NULL, started INTEGER NOT NULL, status TEXT NOT NULL, elapsed_ms INTEGER,
      pending INTEGER NOT NULL, PRIMARY KEY(scope,started)) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_decisions(
      scope TEXT NOT NULL, item TEXT NOT NULL, observed INTEGER NOT NULL, cutoff INTEGER,
      decision TEXT NOT NULL, PRIMARY KEY(scope,item,observed)) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_health(scope TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_outbox(
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, incident TEXT NOT NULL, message TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      telegram_id INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pilot_outbox_due ON pilot_outbox(scope,status,due);
    CREATE TABLE IF NOT EXISTS pilot_ack(scope TEXT NOT NULL, incident TEXT NOT NULL, time INTEGER NOT NULL,
      PRIMARY KEY(scope,incident)) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_telegram(scope TEXT PRIMARY KEY, next_offset INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_investigations(
      scope TEXT NOT NULL, signature TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL DEFAULT 0, observation TEXT, reason TEXT,
      PRIMARY KEY(scope,signature)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_gaps(scope TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
      reason TEXT NOT NULL, PRIMARY KEY(scope,start,end)) STRICT;
  `);
}

export function recordDecision(db: DatabaseSync, scope: string, observation: Observation, outcome: Outcome, key: string,
  now: number, notify: boolean) {
  if (outcome.duplicate) return;
  const result = operatorReport(observation, outcome);
  const item = outcome.transition === 'resolved' ? `recovery:${outcome.incident?.id}` : key;
  db.prepare(`INSERT INTO pilot_activity VALUES(?,?,?,?)
    ON CONFLICT(scope,item) DO UPDATE SET cutoff=excluded.cutoff,result=excluded.result`)
    .run(scope, item, observation.cutoff ?? now, JSON.stringify(result));
  db.prepare('INSERT OR IGNORE INTO pilot_decisions VALUES(?,?,?,?,?)')
    .run(scope,item,now,observation.cutoff,outcome.decision);
  if (notify && outcome.incident && outcome.transition !== 'none') {
    db.prepare('INSERT OR IGNORE INTO pilot_outbox(id,scope,incident,message,due) VALUES(?,?,?,?,?)')
      .run(`${scope}:${outcome.incident.id}:${outcome.transition}`, scope, outcome.incident.id, result.notification, now);
  }
}

export function currentState(db: DatabaseSync, scope: string): WatchlistState | null {
  const row = db.prepare('SELECT state FROM watchlists WHERE scope=?').get(scope);
  return row ? JSON.parse(String(row.state)) : null;
}

export function activity(db: DatabaseSync, scope: string, page = 0): Report[] {
  return db.prepare('SELECT result FROM pilot_activity WHERE scope=? ORDER BY cutoff DESC,item DESC LIMIT 30 OFFSET ?')
    .all(scope, page * 30).map(({result}) => JSON.parse(String(result)));
}

export function setHealth(db: DatabaseSync, scope: string, health: Health) {
  db.prepare('INSERT INTO pilot_health VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET value=excluded.value')
    .run(scope, JSON.stringify(health));
}

export function recordScan(db: DatabaseSync, scope: string, health: Health, notify: boolean, name: string, elapsedMs: number | null = null) {
  const previous = readHealth(db, scope);
  const wasDegraded = previous ? previous.status !== 'complete' : false;
  const degraded = health.status !== 'complete';
  db.exec('BEGIN IMMEDIATE');
  try {
    setHealth(db, scope, health);
    db.prepare('INSERT OR IGNORE INTO pilot_scans VALUES(?,?,?,?,?)')
      .run(scope,health.attemptedAt,health.status,elapsedMs,health.pending);
    const oldest = health.attemptedAt - 30 * 86400;
    db.prepare('DELETE FROM pilot_scans WHERE scope=? AND started<?').run(scope,oldest);
    db.prepare('DELETE FROM pilot_decisions WHERE scope=? AND observed<?').run(scope,oldest);
    if (notify && degraded !== wasDegraded) {
      const summary = degraded ? 'Discovery degraded. Review monitoring gaps.' : 'Discovery restored. Review any recorded gaps.';
      db.prepare('INSERT OR IGNORE INTO pilot_outbox(id,scope,incident,message,due) VALUES(?,?,?,?,?)')
        .run(`${scope}:health:${health.attemptedAt}:${health.status}`, scope, '', `GreenTick · ${name}\n${summary}`, health.attemptedAt);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function readHealth(db: DatabaseSync, scope: string): Health | null {
  const row = db.prepare('SELECT value FROM pilot_health WHERE scope=?').get(scope);
  return row ? JSON.parse(String(row.value)) : null;
}

export function acknowledge(db: DatabaseSync, scope: string, id: string, now: number) {
  if (!currentState(db, scope)?.incidents.some((item) => item.id === id && item.status === 'open')) return false;
  db.prepare('INSERT OR IGNORE INTO pilot_ack VALUES(?,?,?)').run(scope, id, now);
  return true;
}
