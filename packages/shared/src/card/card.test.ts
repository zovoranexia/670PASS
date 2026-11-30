import { describe, expect, it } from 'vitest';
import { CARD_STATUS_VALUES } from '../constants/enums';
import {
  ACTIVE_CARD_STATUSES,
  CARD_TRANSITIONS,
  assertCardTransition,
  canApproveCard,
  canTransitionCard,
  isActiveCardStatus,
  isTerminalCardStatus,
} from './state-machine';
import { formatCardSerial, isValidIdNumberFormat } from './serial';
import { extractDynamicFields, renderTemplateString } from './template-fields';

describe('card state machine', () => {
  it('defines transitions for every status and only to valid statuses', () => {
    for (const status of CARD_STATUS_VALUES) {
      expect(CARD_TRANSITIONS[status]).toBeDefined();
      for (const next of CARD_TRANSITIONS[status]) expect(CARD_STATUS_VALUES).toContain(next);
    }
  });

  it('follows the maker-checker happy path', () => {
    const path = [
      'DRAFT',
      'PENDING_APPROVAL',
      'APPROVED',
      'QUEUED_PRINT',
      'PRINTING',
      'PRINTED',
      'ISSUED',
    ] as const;
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransitionCard(path[i]!, path[i + 1]!)).toBe(true);
    }
  });

  it('forbids skipping approval and leaving terminal states', () => {
    expect(canTransitionCard('DRAFT', 'APPROVED')).toBe(false);
    expect(canTransitionCard('PENDING_APPROVAL', 'QUEUED_PRINT')).toBe(false);
    expect(canTransitionCard('REVOKED', 'ISSUED')).toBe(false);
    expect(canTransitionCard('EXPIRED', 'DRAFT')).toBe(false);
    expect(() => assertCardTransition('DRAFT', 'ISSUED')).toThrow(/Illegal card status transition/);
  });

  it('returns rejected cards to DRAFT', () => {
    expect(canTransitionCard('PENDING_APPROVAL', 'REJECTED')).toBe(true);
    expect(canTransitionCard('REJECTED', 'DRAFT')).toBe(true);
  });

  it('allows every non-terminal card to be revoked', () => {
    for (const status of ACTIVE_CARD_STATUSES)
      expect(canTransitionCard(status, 'REVOKED')).toBe(true);
    expect(isTerminalCardStatus('REVOKED')).toBe(true);
    expect(isActiveCardStatus('ISSUED')).toBe(true);
    expect(isActiveCardStatus('EXPIRED')).toBe(false);
  });

  it('applies the strict maker-checker rule', () => {
    expect(canApproveCard({ strictMakerChecker: true, createdById: 'a', approverId: 'a' })).toBe(
      false,
    );
    expect(canApproveCard({ strictMakerChecker: true, createdById: 'a', approverId: 'b' })).toBe(
      true,
    );
    expect(canApproveCard({ strictMakerChecker: false, createdById: 'a', approverId: 'a' })).toBe(
      true,
    );
  });
});

describe('card serial formatting', () => {
  const ctx = { prefix: 'KTN', year: 2026, month: 3, sequence: 42 };

  it('formats the default pattern', () => {
    expect(formatCardSerial('{PREFIX}-{YYYY}-{SEQ:6}', ctx)).toBe('KTN-2026-000042');
  });

  it('supports YY, MM and custom widths', () => {
    expect(formatCardSerial('{PREFIX}{YY}{MM}-{SEQ:4}', ctx)).toBe('KTN2603-0042');
    expect(formatCardSerial('{SEQ}', ctx)).toBe('000042');
  });

  it('validates formats', () => {
    expect(isValidIdNumberFormat('{PREFIX}-{SEQ:6}')).toBe(true);
    expect(isValidIdNumberFormat('{PREFIX}-{YYYY}')).toBe(false); // no sequence
    expect(isValidIdNumberFormat('{SEQ:6}-{SEQ:4}')).toBe(false); // two sequences
    expect(isValidIdNumberFormat('{FOO}-{SEQ:6}')).toBe(false); // unknown token
    expect(isValidIdNumberFormat('{SEQ:13}')).toBe(false); // too wide
    expect(() => formatCardSerial('{FOO}', ctx)).toThrow();
  });
});

describe('template fields', () => {
  it('renders dynamic tokens and blanks unknown ones', () => {
    const out = renderTemplateString(
      '{{ fullName }} / {{cardSerialNo}} / {{nope}} / {{bloodType}}',
      {
        fullName: 'Maria da Silva',
        cardSerialNo: 'KTN-2026-000042',
      },
    );
    expect(out).toBe('Maria da Silva / KTN-2026-000042 /  / ');
  });

  it('extracts referenced fields once, in order', () => {
    expect(extractDynamicFields('{{fullName}} {{department}} {{fullName}}')).toEqual([
      'fullName',
      'department',
    ]);
  });
});
