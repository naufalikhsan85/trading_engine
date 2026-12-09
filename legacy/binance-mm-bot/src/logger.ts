import pino from 'pino';
import { config } from './config.js';

const destination = config.logDir
  ? pino.multistream([
      { stream: process.stdout },
      { stream: pino.destination({ dest: `${config.logDir}/bot.log`, mkdir: true }) },
    ])
  : undefined;

export const logger = pino(
  {
    level: config.logLevel,
    formatters: {
      level: (label) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  },
  destination,
);
