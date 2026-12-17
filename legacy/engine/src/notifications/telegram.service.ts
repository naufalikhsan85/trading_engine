import { config } from '../config/config.js';
import { logger } from '../shared/utils/logger.js';

/** T060: sends messages via the Telegram Bot API. No-op if not configured. */
export class TelegramService {
  private readonly enabled: boolean;

  constructor(
    private readonly botToken: string = config.TELEGRAM_BOT_TOKEN,
    private readonly chatId: string = config.TELEGRAM_CHAT_ID,
  ) {
    this.enabled = botToken.length > 0 && chatId.length > 0;
  }

  /** Returns true if the message was sent, false if Telegram is not configured or the request failed. */
  async sendMessage(text: string): Promise<boolean> {
    if (!this.enabled) return false;

    try {
      const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: this.chatId, text }),
      });

      if (!response.ok) {
        logger.error({ status: response.status }, 'Telegram message failed to send');
        return false;
      }

      return true;
    } catch (err) {
      logger.error({ err }, 'Telegram message failed to send');
      return false;
    }
  }
}
