import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { initPilot } from './pilot-store.ts';
import { watchlistScope } from './state.ts';
import { telegramClient, telegramLoop, watchlistDescription } from './telegram.ts';
import { irene, loadConfig, watchlistOf } from './watch-config.ts';

const token = process.env.TELEGRAM_BOT_TOKEN;
const chat = process.env.TELEGRAM_ALLOWED_CHAT_ID;
const path = process.env.GREENTICK_STATE;
if (!token || !chat || !/^[1-9]\d*$/.test(chat) || !path) {
  throw Error('Set the private bot token, operator chat and persistent database path.');
}

const config = process.env.GREENTICK_CONFIG ? loadConfig(process.env.GREENTICK_CONFIG) : irene;
const watchlist = watchlistOf(config);
const scope = watchlistScope('live', watchlist);
const call = telegramClient(token);
const db = new DatabaseSync(path, {timeout:5000});
const stop = new AbortController();
process.once('SIGTERM', () => stop.abort());
process.once('SIGINT', () => stop.abort());

let lastHeartbeat = 0;
function recordPoll() {
  const now = Date.now();
  if (now - lastHeartbeat < 10000) return;
  writeFileSync(path + '.heartbeat', String(now));
  if (!lastHeartbeat) console.log('Private bot connected to Telegram.');
  lastHeartbeat = now;
}

try {
  initPilot(db);
  await telegramLoop(db, scope, chat, call, watchlistDescription(watchlist), stop.signal,
    process.env.GREENTICK_CONSOLE_URL, recordPoll);
} finally {
  db.close();
}
