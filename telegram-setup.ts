import { commands, telegramClient } from './telegram.ts';

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('Set TELEGRAM_BOT_TOKEN in the local environment.');
  process.exitCode = 1;
} else if (process.argv[2] === '--menu') {
  const chat_id = process.env.TELEGRAM_ALLOWED_CHAT_ID;
  if (!chat_id || !/^[1-9]\d*$/.test(chat_id)) throw Error('Configure the private operator chat first.');
  const call = telegramClient(token);
  const scope = {type: 'chat', chat_id};
  await call('setMyCommands', {scope, commands});
  await call('setChatMenuButton', {chat_id, menu_button:{type:'commands'}});
  const saved = await call('getMyCommands', {scope}) as typeof commands;
  const menu = await call('getChatMenuButton', {chat_id}) as {type:string};
  if (menu.type !== 'commands' || saved.length !== commands.length || commands.some((c,i) =>
    c.command !== saved[i].command || c.description !== saved[i].description)) throw Error('Telegram command verification failed.');
  console.log('Private menu verified', saved.map(c => '/' + c.command).join(' '));
} else {
  try {
    const updates = await telegramClient(token)('getUpdates', { limit: 100, allowed_updates: ['message', 'callback_query'] });
    if (!Array.isArray(updates) || updates.length >= 100) throw new Error('Updates unavailable.');
    const chats = new Set(updates.flatMap((update) => {
      const chat = update?.message?.chat;
      return chat?.type === 'private' && Number.isSafeInteger(chat.id) && chat.id > 0 &&
        update.message.from?.id === chat.id && update.message.text === '/start' ? [chat.id] : [];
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
