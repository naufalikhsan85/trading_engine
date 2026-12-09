import { config } from './config.js';
import { logger } from './logger.js';

/** No-op unless TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are configured. */
export async function sendTelegramAlert(text: string): Promise<void> {
  if (!config.telegramBotToken || !config.telegramChatId) return;

  try {
    const url = `https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: config.telegramChatId, text }),
    });
    if (!res.ok) {
      logger.warn({ component: 'telegram', status: res.status }, 'failed to send telegram alert');
    }
  } catch (err) {
    logger.warn({ component: 'telegram', err }, 'failed to send telegram alert');
  }
}
