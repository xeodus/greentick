import { telegramClient } from './telegram.ts';

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('Set TELEGRAM_BOT_TOKEN in the local environment.');
  process.exitCode = 1;
} else {
  try {
    const updates = await telegramClient(token)('getUpdates', { limit: 100, allowed_updates: ['message'] });
    if (!Array.isArray(updates)) throw new Error('Updates unavailable.');
    const chats = new Set(updates.flatMap((update) => {
      const chat = update?.message?.chat;
      return chat?.type === 'private' && Number.isSafeInteger(chat.id) && update.message.text === '/start' ? [chat.id] : [];
    }));
    if (chats.size === 1) console.log(`TELEGRAM_ALLOWED_CHAT_ID=${[...chats][0]}`);
    else {
      console.error(chats.size ? 'Multiple private chats started the bot. Use a dedicated bot for this pilot.'
        : 'Open the dedicated bot in Telegram and send /start first.');
      process.exitCode = 1;
    }
  } catch {
    console.error('Cannot read Telegram updates. Check the token and stop any other consumer for this bot.');
    process.exitCode = 1;
  }
}
