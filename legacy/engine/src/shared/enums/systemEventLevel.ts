export const SYSTEM_EVENT_LEVELS = ['INFO', 'WARNING', 'ERROR', 'CRITICAL'] as const;

export type SystemEventLevel = (typeof SYSTEM_EVENT_LEVELS)[number];
