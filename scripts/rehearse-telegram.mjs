import { DatabaseSync } from 'node:sqlite';
import { investigate, materialSeeds, provider } from '../live-evidence.ts';
import { currentState, initPilot, recordDecision } from '../pilot-store.ts';
import { applyReplay, watchlistScope } from '../state.ts';
import { flushTelegram, pollTelegram, telegramClient } from '../telegram.ts';
import { providerFixture } from './provider-fixture.mjs';

const token = process.env.TELEGRAM_BOT_TOKEN;
const chat = process.env.TELEGRAM_TEST_CHAT_ID;
if (!token || !/^\d+$/.test(chat ?? '')) {
  console.error('Configure a dedicated Telegram bot and an explicitly authorized private TELEGRAM_TEST_CHAT_ID.');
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
const db = new DatabaseSync('.greentick-pilot.sqlite.rehearsal', {timeout: 5000});
const now = Math.floor(Date.now() / 1000);
const call = telegramClient(token);
try {
  initPilot(db);
  applyReplay(db, observation, (outcome) => recordDecision(db, scope, observation, outcome, seeds[0].tx_hash, now, true));
  await flushTelegram(db, scope, chat, call, now);
  const delivery = db.prepare('SELECT status,telegram_id FROM pilot_outbox WHERE scope=?').get(scope);
  if (delivery?.status !== 'sent') {
    console.error(`Synthetic delivery status ${delivery?.status ?? 'unavailable'}.`);
    process.exitCode = 1;
  } else {
    const incident = currentState(db, scope).incidents.at(-1);
    if (process.argv.includes('--check-ack')) await pollTelegram(db, scope, chat, call, 'Synthetic IRENE rehearsal', now);
    const acknowledged = !!db.prepare('SELECT time FROM pilot_ack WHERE scope=? AND incident=?').get(scope, incident.id);
    console.log(JSON.stringify({ provenance: 'synthetic', incident: incident.id, delivery: 'sent', acknowledged, status: incident.status }));
    if (process.argv.includes('--check-ack') && !acknowledged) process.exitCode = 1;
  }
} finally {
  db.close();
}
