import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { acknowledge, activity, currentState, readHealth } from './pilot-store.ts';

type Payload = Record<string, unknown>;
type Update = {
  update_id: number;
  message?: { chat: { id: number; type: string }; text?: string };
  callback_query?: { id: string; data?: string; message?: { chat: { id: number; type: string } } };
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

export async function flushTelegram(db: DatabaseSync, scope: string, chat: string, call: TelegramCall, now: number, consoleUrl?: string) {
  const rows = db.prepare(`SELECT * FROM pilot_outbox WHERE scope=? AND status='pending'
    AND due<=? ORDER BY due,rowid LIMIT 5`).all(scope, now);
  for (const row of rows) {
    const incident = String(row.incident);
    const open = currentState(db, scope)?.incidents.find((entry) => entry.id === incident)?.status === 'open';
    const buttons = [
      ...(open ? [{ text: 'Acknowledge', callback_data: `ack:${incident}` }] : []),
      ...(consoleUrl && incident ? [{ text: 'Inspect incident', url: `${consoleUrl}/incidents/${incident}` }] : []),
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
  name: string, now: number) {
  const offset = Number(db.prepare('SELECT next_offset FROM pilot_telegram WHERE scope=?').get(scope)?.next_offset ?? 0);
  const updates = await call('getUpdates', { offset, timeout: 2, limit: 20, allowed_updates: ['message', 'callback_query'] });
  if (!Array.isArray(updates)) throw new TelegramFailure(502);
  const authorized = (candidate?: {id: number; type: string}) => candidate?.type === 'private' && String(candidate.id) === chat;
  for (const update of updates as Update[]) {
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < offset) continue;
    const callback = update.callback_query;
    const message = update.message;
    if (callback && authorized(callback.message?.chat) && /^ack:[a-f0-9]{24}$/.test(callback.data ?? '')) {
      const ok = acknowledge(db, scope, callback.data!.slice(4), now);
      await call('answerCallbackQuery', { callback_query_id: callback.id, text: ok ? 'Acknowledged' : 'Incident is no longer open' })
        .catch(() => undefined);
    } else if (message && authorized(message.chat)) {
      const command = message.text?.trim().split(/[\s@]/)[0];
      let reply: string | undefined;
      if (command === '/status') {
        const health = readHealth(db, scope);
        const label = !health || now - health.attemptedAt >= 180 ? 'Monitor has not checked in recently' : health.status;
        reply = `${name} — ${label}\nLast complete scan ${health?.completeAt ? new Date(health.completeAt * 1000).toISOString() : 'unavailable'}\nPending investigations ${health?.pending ?? 0}`;
      }
      if (command === '/start' || command === '/help') reply = 'GreenTick watches Solana liquidity. Use /status, /watchlist, /incidents or /recent.';
      if (command === '/watchlist') reply = name;
      if (command === '/incidents') reply = (currentState(db, scope)?.incidents ?? []).slice(-5).reverse()
        .map((item) => `${item.status} · ${item.id}\n${item.openingReason}`).join('\n\n') || 'No incidents.';
      if (command === '/recent') reply = activity(db, scope).slice(0, 3).map((item) => item.brief).join('\n\n') || 'No recorded activity.';
      if (reply) await call('sendMessage', { chat_id: chat, text: reply.slice(0, 4000), link_preview_options: { is_disabled: true } });
    }
    db.prepare(`INSERT INTO pilot_telegram VALUES(?,?)
      ON CONFLICT(scope) DO UPDATE SET next_offset=max(next_offset,excluded.next_offset)`).run(scope, update.update_id + 1);
  }
}

export async function telegramLoop(db: DatabaseSync, scope: string, chat: string, call: TelegramCall,
  name: string, signal: AbortSignal, consoleUrl?: string) {
  while (!signal.aborted) {
    let wait = 1000;
    try {
      const now = Math.floor(Date.now() / 1000);
      await flushTelegram(db, scope, chat, call, now, consoleUrl);
      await pollTelegram(db, scope, chat, call, name, now);
    } catch (error) {
      wait = Math.max(5000, error instanceof TelegramFailure ? error.retryAfter * 1000 : 0);
      console.error('Telegram update cycle unavailable.');
    }
    await delay(wait, undefined, { signal }).catch(() => undefined);
  }
}
