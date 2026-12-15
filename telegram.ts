import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { acknowledge, activity, currentState, readHealth } from './pilot-store.ts';

import { limits } from './operator-report.ts';
import type { watchlistOf } from './watch-config.ts';

export function watchlistDescription(watchlist: ReturnType<typeof watchlistOf>) {
  return [
    watchlist.name,
    ...watchlist.pools.map(({name,address}) => name + ' · ' + address),
    '$' + limits.minimum.toLocaleString('en-US') + ' minimum withdrawal · ' + limits.floor +
      ' WSOL + qualifying trade · ' + limits.minutes + '-minute window',
  ].join('\n');
}

export const commands = [
  { command: 'help', description: 'See commands and how to review an alert' },
  { command: 'status', description: 'Check the last scan and pending investigations' },
  { command: 'incidents', description: 'Review incidents and acknowledgements' },
  { command: 'recent', description: 'Read the last three liquidity decisions' },
  { command: 'watchlist', description: 'See watched pools and coverage rules' },
  { command: 'start', description: 'Get started with GreenTick' },
];

const help = [
  'GreenTick · Solana liquidity monitor',
  ...commands.map(({command, description}) => '/' + command + ' — ' + description),
  'Tap Acknowledge on an alert to record your review. The incident stays open until fresh evidence confirms recovery.',
].join('\n');

type Payload = Record<string, unknown>;
type Update = {
  update_id: number;
  message?: { chat: { id: number; type: string }; text?: string };
  callback_query?: { id: string; data?: string; message?: {
    message_id?: number;
    chat: { id: number; type: string };
    reply_markup?: {inline_keyboard?: {url?: string; text: string}[][]};
  } };
};
export type TelegramCall = (method: string, data: Payload) => Promise<unknown>;

export class TelegramFailure extends Error {
  retryAfter: number;
  permanent: boolean;
  constructor(status: number, retryAfter = 0) {
    super(`Telegram request failed (HTTP ${status}).`);
    this.retryAfter = retryAfter;
    this.permanent = status >= 400 && status < 500 && status !== 429 && status !== 408;
  }
}

export function telegramClient(token: string): TelegramCall {
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('Invalid Telegram bot token format.');
  return async (method, data) => {
    let response: Response;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
      });
    } catch {
      throw new TelegramFailure(503);
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.ok !== true) {
      const hint = body?.parameters?.retry_after;
      throw new TelegramFailure(response.ok ? 502 : response.status,
        Number.isSafeInteger(hint) && hint > 0 ? hint : 0);
    }
    return body.result;
  };
}

// Probe the actual destination without operator credentials. Delivery must
// still succeed when the console is local, public without auth, or offline.
async function reviewLink(origin: string | undefined, id: string) {
  if (!origin || !/^[a-f0-9]{24}$/.test(id)) return;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.href !== url.origin + '/' ||
        !/\.[a-z]{2,}$/i.test(url.hostname) || /\.(localhost|local|internal|lan|home)$/i.test(url.hostname)) return;
    const destination = url.origin + '/incidents/' + id;
    const response = await fetch(destination, {redirect:'error', signal:AbortSignal.timeout(2000)});
    await response.body?.cancel();
    if (response.status === 401 && /^Basic realm="GreenTick"(?:,|$)/i.test(response.headers.get('www-authenticate') ?? '')) {
      return destination;
    }
  } catch { /* The incident ID in the brief remains usable. */ }
}

export async function flushTelegram(db: DatabaseSync, scope: string, chat: string, call: TelegramCall, now: number, consoleUrl?: string) {
  const rows = db.prepare(`SELECT * FROM pilot_outbox WHERE scope=? AND status='pending'
    AND due<=? ORDER BY due,rowid LIMIT 5`).all(scope, now);
  for (const row of rows) {
    const incident = String(row.incident);
    const open = currentState(db, scope)?.incidents.find((entry) => entry.id === incident)?.status === 'open';
    const link = await reviewLink(consoleUrl, incident);
    const buttons = [
      ...(open ? [{ text: 'Acknowledge', callback_data: `ack:${incident}` }] : []),
      ...(link ? [{ text: 'Review incident', url: link }] : []),
    ];
    const attempts = Number(row.attempts) + 1;
    try {
      const result = await call('sendMessage', { chat_id: chat, text: String(row.message).slice(0, 4000),
        link_preview_options: { is_disabled: true }, ...(buttons.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}) });
      const messageId = (result as {message_id?: unknown})?.message_id;
      if (typeof messageId !== 'number' || !Number.isSafeInteger(messageId)) throw new TelegramFailure(502);
      db.prepare("UPDATE pilot_outbox SET status='sent',attempts=?,telegram_id=? WHERE id=?").run(attempts, messageId, row.id);
    } catch (error) {
      const failure = error instanceof TelegramFailure ? error : new TelegramFailure(503);
      const failed = failure.permanent || attempts >= 8;
      db.prepare('UPDATE pilot_outbox SET status=?,attempts=?,due=? WHERE id=?').run(failed ? 'failed' : 'pending',
        attempts, now + Math.max(failure.retryAfter, Math.min(900, 5 * 2 ** (attempts - 1))), row.id);
      // A rate limit applies to the whole destination, including messages queued later.
      if (failure.retryAfter) {
        db.prepare("UPDATE pilot_outbox SET due=max(due,?) WHERE scope=? AND status='pending'")
          .run(now + failure.retryAfter, scope);
        break;
      }
    }
  }
}

export async function pollTelegram(db: DatabaseSync, scope: string, chat: string, call: TelegramCall,
  name: string, receivedAt?: number) {
  const offset = Number(db.prepare('SELECT next_offset FROM pilot_telegram WHERE scope=?').get(scope)?.next_offset ?? 0);
  const updates = await call('getUpdates', { offset, timeout: 2, limit: 20, allowed_updates: ['message', 'callback_query'] });
  const now = receivedAt ?? Math.floor(Date.now() / 1000);
  if (!Array.isArray(updates)) throw new TelegramFailure(502);
  const authorized = (candidate?: {id: number; type: string}) => candidate?.type === 'private' && String(candidate.id) === chat;
  for (const update of updates as Update[]) {
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < offset) continue;
    const callback = update.callback_query;
    const message = update.message;
    if (callback && authorized(callback.message?.chat) && /^ack:[a-f0-9]{24}$/.test(callback.data ?? '')) {
      const id = callback.data!.slice(4);
      const started = performance.now();
      const ok = acknowledge(db, scope, id, now);
      try {
        await call('answerCallbackQuery', { callback_query_id: callback.id, text: ok ? 'Acknowledged' : 'Incident is no longer open' });
        console.error('Telegram callback answered in %d ms after receipt.', Math.round(performance.now() - started));
      } catch (error) {
        console.error('Telegram callback answer failed.', error instanceof TelegramFailure ? error.message : '');
      }

      // Only edit the original notification recorded for this incident.
      const messageId = callback.message?.message_id;
      if (Number.isSafeInteger(messageId)) {
        const row = db.prepare("SELECT message FROM pilot_outbox WHERE scope=? AND incident=? AND telegram_id=? AND status='sent'")
          .get(scope, id, messageId!);
        if (row) {
          const links = callback.message?.reply_markup?.inline_keyboard?.flat().filter(button => button.url) ?? [];
          const label = ok ? '✓ Acknowledged · Review recorded' : 'Resolved · Incident closed';
          try {
            await call('editMessageText', {
              chat_id: chat, message_id: messageId,
              text: label + '\n\n' + String(row.message).slice(0, 4000),
              link_preview_options: { is_disabled: true },
              reply_markup: {inline_keyboard: links.length ? [links] : []},
            });
          } catch {
            console.error('Telegram alert display update failed.');
          }
        }
      }
    } else if (message && authorized(message.chat)) {
      const command = message.text?.trim().split(/[\s@]/)[0];
      let reply = command?.startsWith('/') ? help : undefined;
      if (command === '/status') {
        const health = readHealth(db, scope);
        const label = !health ? 'Monitoring paused · No scans recorded' :
          now - health.attemptedAt >= 180 ? 'Scan overdue' : 'Scan ' + health.status;
        reply = `${name.split('\n')[0]} · ${label}\nLast complete scan ${health?.completeAt ? new Date(health.completeAt * 1000).toISOString() : 'unavailable'}\nPending investigations ${health?.pending ?? 0}`;
      }
      if (command === '/watchlist') reply = name;
      if (command === '/incidents') reply = (currentState(db, scope)?.incidents ?? []).slice(-5).reverse()
        .map(item => {
          const ack = db.prepare('SELECT time FROM pilot_ack WHERE scope=? AND incident=?').get(scope, item.id);
          const review = ack ? 'Acknowledged' : item.status === 'open' ? 'Awaiting acknowledgement' : 'No acknowledgement';
          return `${item.status} · ${review}\n${item.id}\n${item.openingReason}`;
        }).join('\n\n') || 'No incidents.';
      if (command === '/recent') reply = activity(db, scope).slice(0, 3).map((item) => item.brief).join('\n\n') || 'No recorded activity.';
      if (reply) {
        try {
          await call('sendMessage', {chat_id:chat, text:reply.slice(0,4000), link_preview_options:{is_disabled:true}});
        } catch (error) {
          // A rejected reply must not block later updates forever.
          if (!(error instanceof TelegramFailure && error.permanent)) throw error;
          console.error('Telegram rejected a command reply.', error.message);
        }
      }
    }
    db.prepare(`INSERT INTO pilot_telegram VALUES(?,?)
      ON CONFLICT(scope) DO UPDATE SET next_offset=max(next_offset,excluded.next_offset)`).run(scope, update.update_id + 1);
  }
}

export async function telegramLoop(db: DatabaseSync, scope: string, chat: string, call: TelegramCall,
  name: string, signal: AbortSignal, consoleUrl?: string, onPoll?: () => void) {
  while (!signal.aborted) {
    let wait = 1000;
    try {
      const now = Math.floor(Date.now() / 1000);
      await flushTelegram(db, scope, chat, call, now, consoleUrl);
      await pollTelegram(db, scope, chat, call, name);
      onPoll?.();
    } catch (error) {
      wait = Math.max(5000, error instanceof TelegramFailure ? error.retryAfter * 1000 : 0);
      console.error('Telegram update cycle unavailable.', error instanceof TelegramFailure ? error.message : '');
    }
    await delay(wait, undefined, { signal }).catch(() => undefined);
  }
}
