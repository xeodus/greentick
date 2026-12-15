import { closeSync, existsSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadObservation } from '../evidence.ts';
import { syntheticRecovery } from './demo-fixtures.mjs';
import { DatabaseSync } from 'node:sqlite';
import { investigate, materialSeeds, provider } from '../live-evidence.ts';
import { currentState, initPilot, recordDecision, rehearsalPath as path } from '../pilot-store.ts';
import { applyReplay, watchlistScope } from '../state.ts';
import { flushTelegram, pollTelegram, telegramClient } from '../telegram.ts';
import { providerFixture } from './provider-fixture.mjs';

const [action, ...extra] = process.argv.slice(2);
const interactive = action === '--interactive';
const sending = action === undefined || interactive;
if (extra.length || (!sending && action !== '--check-ack' && action !== '--recover')) {
  throw Error('Expected --interactive, --check-ack, --recover or no arguments.');
}
const checking = interactive || action === '--check-ack';
const recovering = action === '--recover';
const token = process.env.TELEGRAM_BOT_TOKEN;
const chat = process.env.TELEGRAM_TEST_CHAT_ID;
if (!recovering && (!token || !/^\d+$/.test(chat ?? ''))) {
  console.error('Configure a dedicated Telegram bot and an explicitly authorized private TELEGRAM_TEST_CHAT_ID.');
  process.exit(1);
}
if (!sending && !existsSync(path)) {
  console.error('No rehearsal database found. Run the delivery rehearsal first.');
  process.exit(1);
}
if (sending && existsSync(path)) {
  console.error('Existing rehearsal. Use --check-ack or start in a fresh directory.');
  process.exit(1);
}
const fixture = providerFixture();
const api = provider(async (url, init) => {
  const rpc = init?.method === 'POST' ? JSON.parse(init.body) : null;
  const response = fixture.responses[rpc ? JSON.stringify([rpc.method, ...rpc.params]) : url];
  return response ? Response.json(response.body) : Response.json(null, { status: 404 });
}, 'rehearsal');
const { seeds } = materialSeeds(await api.events());
const observation = await investigate(api, seeds[0], 'synthetic');
const scope = watchlistScope(observation.provenance, observation.watchlist);
// Claim a fresh run atomically before any outbound request.
if (sending) closeSync(openSync(path, 'wx', 0o600));
const db = new DatabaseSync(path, {timeout: 5000});
const now = Math.floor(Date.now() / 1000);
const call = recovering ? null : telegramClient(token);
try {
  if (sending) {
    initPilot(db);
    applyReplay(db, observation, (outcome) => recordDecision(db, scope, observation, outcome, seeds[0].tx_hash, now, true));
    await flushTelegram(db, scope, chat, call, now);
  }
  const incident = currentState(db, scope)?.incidents.at(-1);
  const delivery = incident && db.prepare('SELECT status,telegram_id FROM pilot_outbox WHERE scope=? AND incident=?')
    .get(scope, incident.id);
  if (delivery?.status !== 'sent' || !Number.isSafeInteger(delivery.telegram_id)) {
    console.error(`Synthetic delivery status ${delivery?.status ?? 'unavailable'}.`);
    process.exitCode = 1;
  } else {
    const hasAck = () => !!db.prepare('SELECT time FROM pilot_ack WHERE scope=? AND incident=?').get(scope, incident.id);
    if (checking) {
      const deadline = Date.now() + 300_000;
      if (interactive) console.error('Synthetic alert sent. Listening for up to five minutes.');
      const rehearsalCall = async (method, params) => {
        if (method === 'getUpdates') {
          const updates = await call(method, params);
          return updates.map(update => {
            const callback = update.callback_query;
            const matches = callback?.message?.message_id === delivery.telegram_id && callback?.data === 'ack:' + incident.id;
            const command = interactive && update.message?.date >= now;
            return matches || command ? update : {update_id: update.update_id};
          });
        }
        if (method === 'answerCallbackQuery' || method === 'editMessageText' ||
            (interactive && method === 'sendMessage')) return call(method, params);
        throw Error('Unexpected rehearsal operation.');
      };
      do {
        await pollTelegram(db, scope, chat, rehearsalCall, 'Synthetic IRENE rehearsal · Live scans disabled');
      } while (interactive && !hasAck() && Date.now() < deadline);
    }
    const acknowledged = hasAck();
    if (recovering && !acknowledged) throw Error('Acknowledge this rehearsal before testing recovery.');
    if (recovering && incident.status === 'open') {
      const dir = mkdtempSync(join(tmpdir(), 'gt-recovery-'));
      try {
        const file = join(dir, 'recovery.json');
        writeFileSync(file, JSON.stringify(syntheticRecovery()));
        const recovery = loadObservation(file);
        applyReplay(db, recovery, outcome => {
          if (outcome.transition !== 'resolved' || outcome.incident?.id !== incident.id) {
            throw Error('Recovery failed to resolve the rehearsed incident.');
          }
          recordDecision(db, scope, recovery, outcome, 'recovery', now, false);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const status = currentState(db, scope).incidents.at(-1).status;
    console.log(JSON.stringify({ provenance: 'synthetic', incident: incident.id, delivery: 'sent', acknowledged, status }));
    if (checking && (!acknowledged || incident.status !== 'open')) process.exitCode = 1;
  }
} finally {
  db.close();
}
