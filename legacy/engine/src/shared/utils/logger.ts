import pino from 'pino';
import { config } from '../../config/config.js';

export const loggerOptions: pino.LoggerOptions =
  config.NODE_ENV === 'development'
    ? {
        level: config.LOG_LEVEL,
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:standard' },
        },
      }
    : {
        level: config.LOG_LEVEL,
      };

export const logger = pino(loggerOptions);
