import { type CardStatus } from '../constants/enums';

/**
 * Allowed card status transitions (single source of truth for API, UI and print agent bridge).
 * REVOKED and EXPIRED are terminal. Any non-terminal card may be revoked.
 */
export const CARD_TRANSITIONS: Readonly<Record<CardStatus, readonly CardStatus[]>> = {
  DRAFT: ['PENDING_APPROVAL', 'REVOKED'],
  PENDING_APPROVAL: ['APPROVED', 'REJECTED', 'REVOKED'],
  // A rejected card is returned to its author as a DRAFT (the reason is stored on the card).
  REJECTED: ['DRAFT', 'REVOKED'],
  APPROVED: ['QUEUED_PRINT', 'REVOKED'],
  QUEUED_PRINT: ['PRINTING', 'APPROVED', 'REVOKED'],
  // A failed job returns the card to the queue (retry) or back to APPROVED (cancelled).
  PRINTING: ['PRINTED', 'QUEUED_PRINT', 'APPROVED', 'REVOKED'],
  PRINTED: ['ISSUED', 'REVOKED', 'EXPIRED'],
  ISSUED: ['REVOKED', 'EXPIRED'],
  REVOKED: [],
  EXPIRED: [],
};

export const TERMINAL_CARD_STATUSES = [
  'REVOKED',
  'EXPIRED',
] as const satisfies readonly CardStatus[];

/** Statuses that count as an "active" card of a person (everything not yet terminal). */
export const ACTIVE_CARD_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'REJECTED',
  'APPROVED',
  'QUEUED_PRINT',
  'PRINTING',
  'PRINTED',
  'ISSUED',
] as const satisfies readonly CardStatus[];

/** Statuses in which the physical card is in circulation and a verification can succeed. */
export const CIRCULATING_CARD_STATUSES = ['ISSUED'] as const satisfies readonly CardStatus[];

/** Cards the Print Operator is allowed to see / print. */
export const PRINTABLE_CARD_STATUSES = [
  'APPROVED',
  'QUEUED_PRINT',
] as const satisfies readonly CardStatus[];

export function canTransitionCard(from: CardStatus, to: CardStatus): boolean {
  return CARD_TRANSITIONS[from].includes(to);
}

export function assertCardTransition(from: CardStatus, to: CardStatus): void {
  if (!canTransitionCard(from, to)) {
    throw new Error(`Illegal card status transition: ${from} -> ${to}`);
  }
}

export function isTerminalCardStatus(status: CardStatus): boolean {
  return (TERMINAL_CARD_STATUSES as readonly CardStatus[]).includes(status);
}

export function isActiveCardStatus(status: CardStatus): boolean {
  return (ACTIVE_CARD_STATUSES as readonly CardStatus[]).includes(status);
}

/**
 * Maker-checker rule: when strict mode is enabled, the creator of a card must never be the
 * approver of the same card.
 */
export function canApproveCard(params: {
  strictMakerChecker: boolean;
  createdById: string;
  approverId: string;
}): boolean {
  return !params.strictMakerChecker || params.createdById !== params.approverId;
}
