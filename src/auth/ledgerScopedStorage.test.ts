import { afterEach, beforeEach, expect, it } from 'vitest';
import type { SaveShiftCommand } from '../db/shifts';
import { createDraftKey } from '../offline/shiftDraft';
import { clearPendingShiftStorage, findPendingNewShift, readPendingShift, rememberPendingShift } from './pendingShiftStorage';
import { currentAuthGeneration, recordAuthSession } from './sessionGeneration';
import { clearShiftEditReviews, readShiftEditReview, storeShiftEditReview, updateShiftEditReviewDraftRevision, type ShiftEditReview } from './shiftEditReviewStorage';

const userId = '00000000-0000-0000-0000-000000000001';
const ledgerA = '00000000-0000-0000-0000-000000000100';
const ledgerB = '00000000-0000-0000-0000-000000000101';
const shiftId = '00000000-0000-0000-0000-000000000300';

function command(householdId: string, editedShiftId?: string): SaveShiftCommand {
  return {
    householdId,
    shiftId: editedShiftId,
    workDate: '2026-08-06',
    expectedVersion: editedShiftId ? 1 : 0,
    idempotencyKey: '00000000-0000-0000-0000-000000000200',
    segments: [{ startMinute: 1020, endMinute: 1080, role: 'normal' }],
    dueBackCents: 1000,
    cashCents: 0,
    deductionCents: 0,
    deductionReason: null,
    note: null,
  };
}

function draftKey(householdId: string, editedShiftId?: string): string {
  return createDraftKey({ authenticatedUserId: userId, householdId, shiftId: editedShiftId }) as string;
}

beforeEach(() => {
  recordAuthSession('SIGNED_IN', userId, 'ledger-scope-session');
});

afterEach(() => {
  clearPendingShiftStorage();
  clearShiftEditReviews();
  recordAuthSession('SIGNED_OUT', null);
});

it('offers a pending new shift only on the ledger it was entered for', () => {
  rememberPendingShift(draftKey(ledgerA), command(ledgerA));

  expect(findPendingNewShift(ledgerA)?.command.householdId).toBe(ledgerA);
  expect(findPendingNewShift(ledgerB)).toBeUndefined();
  expect(readPendingShift(draftKey(ledgerB), ledgerB)).toBeUndefined();
  expect(readPendingShift(draftKey(ledgerA), ledgerB)).toBeUndefined();
});

it('offers a pending shift edit only on its own ledger', () => {
  rememberPendingShift(draftKey(ledgerA, shiftId), command(ledgerA, shiftId));

  expect(readPendingShift(draftKey(ledgerA, shiftId), ledgerA, shiftId)).toBeDefined();
  expect(readPendingShift(draftKey(ledgerB, shiftId), ledgerB, shiftId)).toBeUndefined();
  expect(readPendingShift(draftKey(ledgerA, shiftId), ledgerB, shiftId)).toBeUndefined();
});

it('reopens a conflict review only on its own ledger', () => {
  const review: ShiftEditReview = {
    rejectedVersion: 1,
    baseline: {
      id: shiftId,
      householdId: ledgerA,
      version: 1,
      status: 'active',
      workDate: '2026-08-06',
      segments: [{ startMinute: 1020, endMinute: 1080, role: 'normal' }],
      dueBackCents: 1000,
      cashCents: 0,
      deductionCents: 0,
      deductionReason: null,
      note: null,
    },
    remaining: ['dueBack'],
    values: {
      workDate: '2026-08-06',
      segments: [{ start: '17:00', end: '18:00', role: 'normal' }],
      dueBack: '12.00',
      cash: '',
      deduction: '',
      deductionReason: '',
      note: '',
    },
  };
  storeShiftEditReview(draftKey(ledgerA, shiftId), currentAuthGeneration(), review);

  expect(readShiftEditReview(draftKey(ledgerA, shiftId), ledgerA, shiftId)?.remaining).toEqual(['dueBack']);
  expect(readShiftEditReview(draftKey(ledgerB, shiftId), ledgerB, shiftId)).toBeUndefined();
  expect(readShiftEditReview(draftKey(ledgerA, shiftId), ledgerB, shiftId)).toBeUndefined();

  const key = draftKey(ledgerA, shiftId);
  const generation = currentAuthGeneration();
  updateShiftEditReviewDraftRevision(key, generation, ledgerB, shiftId, 5);
  expect(readShiftEditReview(key, ledgerA, shiftId)?.draftRevision).toBeUndefined();
  updateShiftEditReviewDraftRevision(key, generation, ledgerA, shiftId, 5);
  updateShiftEditReviewDraftRevision(key, generation, ledgerA, shiftId, 4);
  expect(readShiftEditReview(key, ledgerA, shiftId)).toMatchObject({ draftRevision: 5, remaining: ['dueBack'] });
  storeShiftEditReview(key, generation);
  updateShiftEditReviewDraftRevision(key, generation, ledgerA, shiftId, 6);
  expect(readShiftEditReview(key, ledgerA, shiftId)).toBeUndefined();
});
