export const POSITION_STATUSES = ['OPEN', 'PARTIAL', 'EXITING', 'CLOSED', 'FAILED'] as const;

export type PositionStatus = (typeof POSITION_STATUSES)[number];
