import { describe, expect, it } from 'vitest';
import { TelegramService } from './telegram.service.js';

describe('TelegramService', () => {
  it('T060: sendMessage is a no-op and returns false when not configured', async () => {
    const telegram = new TelegramService('', '');
    const sent = await telegram.sendMessage('test message');
    expect(sent).toBe(false);
  });
});
