import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const supabase = vi.hoisted(() => ({ rpc: vi.fn() }));
const draftState = vi.hoisted(() => ({
  createdKeys: [] as string[],
  nextRevision: 1000,
  revisions: new Map<string, number>(),
  pendingLoads: new Map<string, Promise<unknown>>(),
  records: new Map<string, unknown>(),
  baseVersions: new Map<string, number>(),
  unresolvedConflicts: new Set<string>(),
  acceptedVersions: new Map<string, number>(),
  /** While set, draft writes stay in flight until it resolves. */
  saveGate: undefined as Promise<void> | undefined,
  clearUnavailable: false,
  saveMode: 'saved' as 'saved' | 'unavailable',
}));

vi.mock('../../db/client', () => ({ supabase }));
vi.mock('./useWageRates', () => ({
  useWageRates: () => ({
    isPending: false,
    data: [
      { role: 'normal', rateCentsPerHour: 1000, effectiveFrom: '2000-01-01', effectiveTo: null },
      { role: 'supervisor', rateCentsPerHour: 1200, effectiveFrom: '2000-01-01', effectiveTo: null },
    ],
  }),
}));
vi.mock('./useLastShift', () => ({ useLastShift: () => ({ data: undefined }) }));
vi.mock('../../offline/shiftDraft', () => ({
  clearDraftWithStatus: async (key: string, options?: { expectedRevision?: number; shouldProceed?: () => boolean }) => {
    if (draftState.clearUnavailable || (options?.shouldProceed && !options.shouldProceed())) {
      return 'unavailable';
    }
    if (options?.expectedRevision !== undefined) {
      if (!draftState.records.has(key)) {
        return draftState.saveMode;
      }
      if ((draftState.revisions.get(key) ?? 0) !== options.expectedRevision) {
        return 'unavailable';
      }
    }
    draftState.records.delete(key);
    draftState.revisions.delete(key);
    draftState.baseVersions.delete(key);
    draftState.unresolvedConflicts.delete(key);
    return draftState.saveMode;
  },
  createDraftKey: ({ authenticatedUserId, householdId, shiftId, plannedShiftId }: {
    authenticatedUserId: string;
    householdId: string;
    shiftId?: string;
    plannedShiftId?: string;
  }) => {
    const key = `tipledger:${authenticatedUserId}:${householdId}:${shiftId ?? (plannedShiftId ? `planned-${plannedShiftId}` : 'new')}`;
    draftState.createdKeys.push(key);
    return key;
  },
  loadDraft: async (key: string) => draftState.pendingLoads.get(key) ?? draftState.records.get(key),
  loadDraftWithRevision: async (key: string) => {
    const draft = await (draftState.pendingLoads.get(key) ?? draftState.records.get(key));
    if (!draft) {
      return undefined;
    }
    return {
      draft,
      revision: draftState.revisions.get(key) ?? 0,
      baseVersion: draftState.baseVersions.get(key),
      unresolvedConflict: draftState.unresolvedConflicts.has(key),
      acceptedVersion: draftState.acceptedVersions.get(key),
    };
  },
  recordAcceptedShiftVersion: async (key: string, version: number, options?: { shouldProceed?: () => boolean }) => {
    if (options?.shouldProceed && !options.shouldProceed()) {
      return 'unavailable';
    }
    const accepted = Math.max(version, draftState.acceptedVersions.get(key) ?? -1);
    draftState.acceptedVersions.set(key, accepted);
    const baseVersion = draftState.baseVersions.get(key);
    if (baseVersion !== undefined && baseVersion < accepted) {
      draftState.records.delete(key);
      draftState.revisions.delete(key);
      draftState.baseVersions.delete(key);
    }
    return 'saved';
  },
  saveDraftWithStatus: async (key: string, draft: unknown, options?: { baseVersion?: number; unresolvedConflict?: boolean; onSavedRevision?: (revision: number) => void; shouldProceed?: () => boolean }) => {
    if (draftState.saveGate) await draftState.saveGate;
    if (options?.shouldProceed && !options.shouldProceed()) {
      return 'unavailable';
    }
    if (draftState.saveGate) await draftState.saveGate;
    if (options?.baseVersion !== undefined && options.baseVersion < (draftState.acceptedVersions.get(key) ?? -1)) {
      return 'unavailable';
    }
    if (draftState.saveMode === 'saved') {
      const revision = (draftState.nextRevision += 1);
      draftState.records.set(key, draft);
      draftState.revisions.set(key, revision);
      if (options?.baseVersion === undefined) {
        draftState.baseVersions.delete(key);
      } else {
        draftState.baseVersions.set(key, options.baseVersion);
      }
      if (options?.baseVersion !== undefined && options.unresolvedConflict) draftState.unresolvedConflicts.add(key);
      else draftState.unresolvedConflicts.delete(key);
      options?.onSavedRevision?.(revision);
    }
    return draftState.saveMode;
  },
}));

import { act } from '@testing-library/react';
import { recordAuthSession } from '../../auth/sessionGeneration';
import { ShiftForm } from './ShiftForm';
import type { SavedShift } from '../../db/shifts';

const authenticatedUserId = '00000000-0000-0000-0000-000000000001';
const householdId = '00000000-0000-0000-0000-000000000100';
const draftKey = `tipledger:${authenticatedUserId}:${householdId}:new`;
const secondHouseholdId = '00000000-0000-0000-0000-000000000101';
const secondShiftId = '00000000-0000-0000-0000-000000000210';

function savedShift(overrides: Partial<SavedShift> = {}): SavedShift {
  return {
    id: '00000000-0000-0000-0000-000000000200',
    householdId,
    workDate: '2026-08-08',
    version: 1,
    status: 'active',
    note: null,
    segments: [{ id: '00000000-0000-0000-0000-000000000201', startMinute: 1020, endMinute: 1310, durationMinutes: 290, role: 'normal', rateCentsPerHour: 1000 }],
    dueBackCents: 100,
    cashCents: 0,
    deductionCents: 0,
    deductionReason: null,
    durationMinutes: 290,
    grossWageCents: 4833,
    netWageCents: 4833,
    totalTipCents: 100,
    grossEarningsCents: 4933,
    netRecordedEarningsCents: 4933,
    createdBy: authenticatedUserId,
    createdAt: '2026-08-08T21:50:00.000Z',
    updatedAt: '2026-08-08T21:50:00.000Z',
    ...overrides,
  };
}

function enterValidShift() {
  fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '17:00' } });
  fireEvent.change(screen.getByLabelText('End time'), { target: { value: '21:50' } });
}

function renderForm(overrides: Partial<ComponentProps<typeof ShiftForm>> = {}) {
  return render(
    <ShiftForm
      authenticatedUserId={authenticatedUserId}
      householdId={householdId}
      onSaved={vi.fn()}
      {...overrides}
    />,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe('ShiftForm offline drafts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    draftState.createdKeys.length = 0;
    draftState.nextRevision = 1000;
    draftState.revisions.clear();
    draftState.pendingLoads.clear();
    draftState.records.clear();
    draftState.baseVersions.clear();
    draftState.unresolvedConflicts.clear();
    draftState.acceptedVersions.clear();
    draftState.saveGate = undefined;
    draftState.clearUnavailable = false;
    draftState.saveMode = 'saved';
    supabase.rpc.mockResolvedValue({ data: savedShift(), error: null });
  });

  it('retries the exact shift command after an unconfirmed save and reopening', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '' }, status: 0 });
    const firstForm = renderForm();
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '24.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByRole('button', { name: 'Retry shift save' });
    const firstCommand = supabase.rpc.mock.calls[0][1].p_command;
    expect(firstCommand.idempotencyKey).toEqual(expect.any(String));
    firstForm.unmount();

    renderForm();
    expect(screen.getByLabelText('Due-back tips')).toHaveValue('24.50');
    expect(screen.getByLabelText('Due-back tips')).toBeDisabled();
    expect(supabase.rpc).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Retry shift save' }));
    await waitFor(() => expect(supabase.rpc).toHaveBeenCalledTimes(2));
    expect(supabase.rpc.mock.calls[1][1].p_command).toEqual(firstCommand);
    await screen.findByText('Shift saved');
    recordAuthSession('SIGNED_OUT', null);
  });

  it('recovers a planned shift from Add shift even before its IndexedDB draft finishes loading', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const plannedShiftId = '00000000-0000-0000-0000-000000000301';
    const plannedKey = `tipledger:${authenticatedUserId}:${householdId}:planned-${plannedShiftId}`;
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '' }, status: 0 });
    const first = renderForm({ prefill: { plannedShiftId, workDate: '2026-08-08', start: '17:00', end: '21:50' } });
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '24.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByRole('button', { name: 'Retry shift save' });
    first.unmount();
    const draft = draftState.records.get(plannedKey);
    const load = deferred<unknown>();
    draftState.pendingLoads.set(plannedKey, load.promise);

    const second = renderForm();
    expect(screen.getByLabelText('Due-back tips')).toHaveValue('24.50');
    fireEvent.click(screen.getByRole('button', { name: 'Retry shift save' }));
    await waitFor(() => expect(supabase.rpc).toHaveBeenCalledTimes(2));
    expect(supabase.rpc.mock.calls[1][1].p_command).toEqual(supabase.rpc.mock.calls[0][1].p_command);
    await act(async () => load.resolve(draft));
    await screen.findByText('Shift saved');
    expect(draftState.records.has(plannedKey)).toBe(false);
    second.unmount();

    renderForm();
    expect(screen.getByLabelText('Due-back tips')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Retry shift save' })).not.toBeInTheDocument();
    recordAuthSession('SIGNED_OUT', null);
  });

  it('restores a fast-entry change after closing before debounce', async () => {
    const firstForm = renderForm();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '24.50' } });
    expect(draftState.records.has(draftKey)).toBe(false);
    firstForm.unmount();

    renderForm();
    await waitFor(() => expect(screen.getByLabelText('Due-back tips')).toHaveValue('24.50'));
  });

  it('retries a generic pending save from a same-date planned shift only', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '' }, status: 0 });
    const generic = renderForm();
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '24.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByRole('button', { name: 'Retry shift save' });
    const pending = supabase.rpc.mock.calls[0][1].p_command;
    generic.unmount();

    const prefill = { plannedShiftId: '00000000-0000-0000-0000-000000000301', workDate: pending.workDate, start: '18:00', end: '22:00' };
    const other = renderForm({ prefill: { ...prefill, workDate: pending.workDate === '2026-08-08' ? '2026-08-09' : '2026-08-08' } });
    expect(screen.getByLabelText('Start time')).toHaveValue('18:00');
    expect(screen.queryByRole('button', { name: 'Retry shift save' })).not.toBeInTheDocument();
    other.unmount();

    renderForm({ prefill });
    expect(screen.getByLabelText('Start time')).toHaveValue('17:00');
    expect(screen.getByLabelText('Due-back tips')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry shift save' }));
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[1][1].p_command).toEqual(pending);
    expect(draftState.records.has(draftKey)).toBe(false);
    recordAuthSession('SIGNED_OUT', null);
  });

  it('opens another planned shift without retrying the first planned shift', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const prefill = { plannedShiftId: '00000000-0000-0000-0000-000000000301', workDate: '2026-08-08', start: '17:00', end: '21:50' };
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '' }, status: 0 });
    const first = renderForm({ prefill });
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '24.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByRole('button', { name: 'Retry shift save' });
    const pending = supabase.rpc.mock.calls[0][1].p_command;
    first.unmount();

    const sameDate = renderForm({ prefill: { ...prefill, plannedShiftId: '00000000-0000-0000-0000-000000000303' } });
    expect(screen.queryByRole('button', { name: 'Retry shift save' })).not.toBeInTheDocument();
    sameDate.unmount();

    const other = renderForm({ prefill: { ...prefill, plannedShiftId: '00000000-0000-0000-0000-000000000302', workDate: '2026-08-09', start: '18:00' } });
    expect(screen.getByLabelText('Start time')).toHaveValue('18:00');
    expect(screen.getByLabelText('Due-back tips')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Retry shift save' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[1][1].p_command).toMatchObject({ workDate: '2026-08-09' });
    expect(supabase.rpc.mock.calls[1][1].p_command.idempotencyKey).not.toBe(pending.idempotencyKey);
    other.unmount();

    renderForm({ prefill });
    fireEvent.click(screen.getByRole('button', { name: 'Retry shift save' }));
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[2][1].p_command).toEqual(pending);
    recordAuthSession('SIGNED_OUT', null);
  });

  it.each([
    ['start-only plan', '17:00', '22:00', '17:00', ''],
    ['pre-06:00 plan and overnight save', '22:00', '02:00', '01:00', '03:00'],
    ['overnight plan and pre-06:00 save', '01:00', '03:00', '22:00', '02:00'],
  ])('recovers the exact generic pending save for a %s', async (_label, savedStart, savedEnd, start, end) => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '' }, status: 0 });
    const generic = renderForm();
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: savedStart } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: savedEnd } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByRole('button', { name: 'Retry shift save' });
    const pending = supabase.rpc.mock.calls[0][1].p_command;
    generic.unmount();

    renderForm({ prefill: { plannedShiftId: '00000000-0000-0000-0000-000000000301', workDate: pending.workDate, start, end } });
    expect(screen.getByLabelText('Start time')).toHaveValue(savedStart);
    expect(supabase.rpc).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Retry shift save' }));
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[1][1].p_command).toEqual(pending);
    recordAuthSession('SIGNED_OUT', null);
  });

  it('does not retry a generic lunch save when opening a planned dinner on the same date', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '' }, status: 0 });
    const generic = renderForm();
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '11:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '14:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByRole('button', { name: 'Retry shift save' });
    const pending = supabase.rpc.mock.calls[0][1].p_command;
    generic.unmount();

    renderForm({ prefill: { plannedShiftId: '00000000-0000-0000-0000-000000000301', workDate: pending.workDate, start: '17:00', end: '22:00' } });
    expect(screen.getByLabelText('Start time')).toHaveValue('17:00');
    expect(screen.queryByRole('button', { name: 'Retry shift save' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[1][1].p_command).toMatchObject({
      workDate: pending.workDate,
      segments: [expect.objectContaining({ startMinute: 1020, endMinute: 1320 })],
    });
    expect(supabase.rpc.mock.calls[1][1].p_command.idempotencyKey).not.toBe(pending.idempotencyKey);
    recordAuthSession('SIGNED_OUT', null);
  });

  it('keeps the exact retry if the browser cannot remove the draft after confirming the save', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    draftState.clearUnavailable = true;
    const first = renderForm();
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '24.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Shift saved');
    expect(draftState.records.has(draftKey)).toBe(true);
    first.unmount();

    draftState.clearUnavailable = false;
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Retry shift save' }));
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[1][1].p_command).toEqual(supabase.rpc.mock.calls[0][1].p_command);
    expect(draftState.records.has(draftKey)).toBe(false);
    recordAuthSession('SIGNED_OUT', null);
  });

  it('blocks a reopened edit until the remaining saved-field conflict is resolved', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const original = savedShift({ version: 4, note: 'Original note' });
    const refreshed = savedShift({ version: 5, cashCents: 300, note: 'Saved note' });
    const latest = { ...refreshed, version: 6, cashCents: 450 };
    const onReloadShift = vi.fn().mockResolvedValue(refreshed);
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
    const first = renderForm({ initialShift: original, onReloadShift });
    fireEvent.change(screen.getByLabelText('Cash tips'), { target: { value: '5.00' } });
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Local note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Cash tips conflict');
    expect(screen.getByText('Note conflict')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Cash tips' }));
    expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
    first.unmount();

    const editKey = `tipledger:${authenticatedUserId}:${householdId}:${original.id}`;
    const load = deferred<unknown>();
    draftState.pendingLoads.set(editKey, load.promise);
    onReloadShift.mockResolvedValue(latest);
    supabase.rpc.mockImplementation(async (_name, { p_command }) => (
      p_command.expectedVersion === latest.version
        ? { data: { ...latest, version: 7, note: p_command.note }, error: null }
        : { data: null, error: { code: 'PT409' }, status: 409 }
    ));
    const reopened = renderForm({ initialShift: latest, onReloadShift });
    expect(screen.getByRole('alert')).toHaveTextContent('Review saved version 6');
    expect(screen.queryByText('Cash tips conflict')).not.toBeInTheDocument();
    expect(screen.getByText('Note conflict')).toBeVisible();
    expect(screen.getByLabelText('Cash tips')).toHaveValue('4.50');
    expect(screen.getByLabelText('Note')).toHaveValue('Local note');
    const submit = screen.getByRole('button', { name: 'Save shift' });
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest('form')!);
    expect(supabase.rpc).toHaveBeenCalledOnce();

    await act(async () => load.resolve(draftState.records.get(editKey)));
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep my edit for Note' }));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[1][1].p_command).toMatchObject({ expectedVersion: latest.version, note: 'Local note', cashCents: 450 });
    reopened.unmount();

    renderForm({ initialShift: { ...latest, version: 7 }, onReloadShift });
    expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
    recordAuthSession('SIGNED_OUT', null);
  });

  it.each([
    ['Keep my edit for Note', 'Newer tab note'],
    ['Use saved value for Note', 'Saved note'],
  ])('reviews another tab’s newer draft instead of a reopened older review: %s', async (choice, note) => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const original = savedShift({ version: 4, note: 'Original note' });
    const refreshed = savedShift({ version: 5, note: 'Saved note' });
    const onReloadShift = vi.fn().mockResolvedValue(refreshed);
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
    const first = renderForm({ initialShift: original, onReloadShift });
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Local note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Note conflict');
    first.unmount();

    const editKey = `tipledger:${authenticatedUserId}:${householdId}:${original.id}`;
    const newerDraft = { ...(draftState.records.get(editKey) as object), note: 'Newer tab note' };
    const newerRevision = ++draftState.nextRevision;
    draftState.records.set(editKey, newerDraft);
    draftState.revisions.set(editKey, newerRevision);

    await act(async () => { renderForm({ initialShift: refreshed, onReloadShift }); });
    expect(screen.getByLabelText('Note')).toHaveValue('Newer tab note');
    expect(screen.getByText('Note conflict')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
    expect(draftState.records.get(editKey)).toEqual(newerDraft);
    expect(draftState.revisions.get(editKey)).toBe(newerRevision);
    const stored = JSON.parse(window.sessionStorage.getItem('tipledger.shift-edit-review.v1')!).reviews[editKey];
    expect(stored).toMatchObject({ values: { note: 'Newer tab note' }, draftRevision: newerRevision });

    supabase.rpc.mockResolvedValueOnce({ data: { ...refreshed, version: 6, note }, error: null });
    fireEvent.click(screen.getByRole('button', { name: choice }));
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[1][1].p_command).toMatchObject({ expectedVersion: 5, note });
    recordAuthSession('SIGNED_OUT', null);
  });

  it('autosaves edits again after another tab’s newer draft replaced a reopened review', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const original = savedShift({ version: 4, note: 'Original note' });
    const refreshed = savedShift({ version: 5, note: 'Saved note' });
    const onReloadShift = vi.fn().mockResolvedValue(refreshed);
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
    const first = renderForm({ initialShift: original, onReloadShift });
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Local note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Note conflict');
    first.unmount();

    const editKey = `tipledger:${authenticatedUserId}:${householdId}:${original.id}`;
    const newerRevision = ++draftState.nextRevision;
    draftState.records.set(editKey, { ...(draftState.records.get(editKey) as object), note: 'Newer tab note' });
    draftState.revisions.set(editKey, newerRevision);

    await act(async () => { renderForm({ initialShift: refreshed, onReloadShift }); });
    expect(screen.getByLabelText('Note')).toHaveValue('Newer tab note');
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Typed after reopening' } });
    await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ note: 'Typed after reopening' })));
    expect(draftState.revisions.get(editKey)).toBeGreaterThan(newerRevision);

    fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Note' }));
    await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ note: 'Saved note' })));
    recordAuthSession('SIGNED_OUT', null);
  });

  it('autosaves edits again after another tab’s newer matching draft cleared a reopened review', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const original = savedShift({ version: 4, note: 'Original note' });
    const refreshed = savedShift({ version: 5, note: 'Saved note' });
    const onReloadShift = vi.fn().mockResolvedValue(refreshed);
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
    const first = renderForm({ initialShift: original, onReloadShift });
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Local note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Note conflict');
    first.unmount();

    const editKey = `tipledger:${authenticatedUserId}:${householdId}:${original.id}`;
    draftState.records.set(editKey, { ...(draftState.records.get(editKey) as object), note: 'Saved note' });
    draftState.revisions.set(editKey, ++draftState.nextRevision);

    await act(async () => { renderForm({ initialShift: refreshed, onReloadShift }); });
    expect(screen.queryByText('Note conflict')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Saved note');
    await waitFor(() => expect(draftState.records.has(editKey)).toBe(false));

    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Typed after reopening' } });
    await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ note: 'Typed after reopening' })));
    recordAuthSession('SIGNED_OUT', null);
  });

  it.each([
    ['typed in', (): void => { fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Typed in review' } }); }, 'Typed in review', true],
    ['resolved with Keep mine', (): void => { fireEvent.click(screen.getByRole('button', { name: 'Keep my edit for Note' })); }, 'Local note', false],
  ])('keeps a reopened review the user %s over another tab’s newer draft', async (_how, work, note, stillConflicting) => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const original = savedShift({ version: 4, note: 'Original note' });
    const refreshed = savedShift({ version: 5, note: 'Saved note' });
    const onReloadShift = vi.fn().mockResolvedValue(refreshed);
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
    const first = renderForm({ initialShift: original, onReloadShift });
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Local note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Note conflict');
    work();
    await waitFor(() => expect(draftState.records.get(`tipledger:${authenticatedUserId}:${householdId}:${original.id}`)).toEqual(expect.objectContaining({ note })));
    first.unmount();

    const editKey = `tipledger:${authenticatedUserId}:${householdId}:${original.id}`;
    const stored = () => JSON.parse(window.sessionStorage.getItem('tipledger.shift-edit-review.v1')!).reviews[editKey];
    expect(stored()).toMatchObject({ editedInSession: true });
    const newerDraft = { ...(draftState.records.get(editKey) as object), note: 'Newer tab note' };
    const newerRevision = ++draftState.nextRevision;
    draftState.records.set(editKey, newerDraft);
    draftState.revisions.set(editKey, newerRevision);

    await act(async () => { renderForm({ initialShift: refreshed, onReloadShift }); });
    expect(screen.getByLabelText('Note')).toHaveValue(note);
    expect(screen.queryByText('Note conflict') !== null).toBe(stillConflicting);
    expect(stored()).toMatchObject({ values: { note }, editedInSession: true });
    expect(draftState.records.get(editKey)).toEqual(newerDraft);
    expect(draftState.revisions.get(editKey)).toBe(newerRevision);
    recordAuthSession('SIGNED_OUT', null);
  });

  it('drops the rejected draft after a reopened review saves the saved value', async () => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const original = savedShift({ version: 4, cashCents: 0 });
    const refreshed = savedShift({ version: 5, cashCents: 3000 });
    const accepted = { ...refreshed, version: 6 };
    const onReloadShift = vi.fn().mockResolvedValue(refreshed);
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
    const first = renderForm({ initialShift: original, onReloadShift });
    fireEvent.change(screen.getByLabelText('Cash tips'), { target: { value: '50.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Cash tips conflict');
    first.unmount();

    const editKey = `tipledger:${authenticatedUserId}:${householdId}:${original.id}`;
    await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ cash: '50.00' })));
    supabase.rpc.mockResolvedValueOnce({ data: accepted, error: null });
    let reopened!: ReturnType<typeof renderForm>;
    await act(async () => { reopened = renderForm({ initialShift: refreshed, onReloadShift }); });
    fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Cash tips' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
    await screen.findByText('Shift saved');
    expect(supabase.rpc.mock.calls[1][1].p_command).toMatchObject({ expectedVersion: 5, cashCents: 3000 });
    expect(draftState.records.has(editKey)).toBe(false);
    reopened.unmount();

    await act(async () => { renderForm({ initialShift: accepted, onReloadShift }); });
    expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Cash tips')).toHaveValue('30.00');
    recordAuthSession('SIGNED_OUT', null);
  });

  it.each([
    ['keeps a conflict choice made in a reopened editor', false],
    ['never recreates a review the reopened editor already saved', true],
  ])('when the closed editor’s draft write finishes late, %s', async (_name, saveFirst) => {
    recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
    const original = savedShift({ version: 4, cashCents: 0 });
    const refreshed = savedShift({ version: 5, cashCents: 3000 });
    const onReloadShift = vi.fn().mockResolvedValue(refreshed);
    const editKey = `tipledger:${authenticatedUserId}:${householdId}:${original.id}`;
    const storedReview = () => JSON.parse(window.sessionStorage.getItem('tipledger.shift-edit-review.v1') ?? '{"reviews":{}}').reviews[editKey];
    const gate = deferred<void>();
    draftState.saveGate = gate.promise;
    try {
      supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
      const first = renderForm({ initialShift: original, onReloadShift });
      fireEvent.change(screen.getByLabelText('Cash tips'), { target: { value: '50.00' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
      await screen.findByText('Cash tips conflict');
      first.unmount();
      expect(storedReview()).toMatchObject({ remaining: ['cash'], values: { cash: '50.00' } });
      expect(draftState.records.has(editKey)).toBe(false);

      if (saveFirst) supabase.rpc.mockResolvedValueOnce({ data: { ...refreshed, version: 6 }, error: null });
      await act(async () => { renderForm({ initialShift: refreshed, onReloadShift }); });
      fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Cash tips' }));
      if (saveFirst) {
        fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
        await screen.findByText('Shift saved');
        expect(storedReview()).toBeUndefined();
      }

      await act(async () => {
        gate.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      if (saveFirst) {
        // The version 6 save was accepted first, so the late version 4 write is dropped.
        expect(draftState.acceptedVersions.get(editKey)).toBe(6);
        expect(draftState.records.has(editKey)).toBe(false);
        expect(storedReview()).toBeUndefined();
      } else {
        await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ cash: '50.00' })));
        expect(storedReview()).toMatchObject({
          remaining: [],
          values: { cash: '30.00' },
          draftRevision: draftState.revisions.get(editKey),
        });
      }
    } finally {
      draftState.saveGate = undefined;
      recordAuthSession('SIGNED_OUT', null);
    }
  });

  it('flushes fast entry immediately when the page becomes hidden', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      renderForm();
      fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '24.50' } });
      expect(draftState.records.has(draftKey)).toBe(false);
      fireEvent(document, new Event('visibilitychange'));
      expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '24.50' }));
    } finally {
      visibility.mockRestore();
    }
  });

  it('restores an unsaved form after a reload and marks it as not yet saved', async () => {
    draftState.records.set(draftKey, {
      workDate: '2026-08-07',
      segments: [{ start: '17:00', end: '21:50', role: 'supervisor' }],
      dueBack: '151.44',
      cash: '20.00',
      deduction: '',
      deductionReason: '',
      note: 'Local only',
    });

    renderForm();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Open work date calendar' })).toHaveTextContent('August 7, 2026'));
    expect(screen.getByLabelText('Due-back tips')).toHaveValue('151.44');
    expect(screen.getByLabelText('Note')).toHaveValue('Local only');
    expect(screen.getByRole('status')).toHaveTextContent('Not yet saved');
  });

  it('clears the local draft only after the server returns an authoritative saved shift', async () => {
    const user = userEvent.setup();
    renderForm();
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '12.50' } });

    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '12.50' })));
    await user.click(screen.getByRole('button', { name: 'Save shift' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Shift saved');
    expect(draftState.records.has(draftKey)).toBe(false);
  });

  it('retains a local draft when the save result is unknown and never claims that the shift was saved', async () => {
    const user = userEvent.setup();
    supabase.rpc.mockRejectedValueOnce(new Error('offline'));
    renderForm();
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Cash tips'), { target: { value: '2.00' } });

    await user.click(screen.getByRole('button', { name: 'Save shift' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to confirm that this shift was saved. Please retry.');
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ cash: '2.00' })));
    expect(screen.queryByText('Shift saved')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Not yet saved');
  });

  it('retains a local draft when the server definitively rejects the save', async () => {
    const user = userEvent.setup();
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '22023', message: 'invalid command' } });
    renderForm();
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '3.00' } });

    await user.click(screen.getByRole('button', { name: 'Save shift' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to save this shift. Review the details and try again.');
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '3.00' })));
    expect(screen.queryByText('Shift saved')).not.toBeInTheDocument();
  });

  it('keeps the form usable and truthful when this browser cannot store drafts or run a service worker', async () => {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
    draftState.saveMode = 'unavailable';
    renderForm();
    enterValidShift();

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('cannot keep a local draft'));
    expect(screen.getByRole('status')).toHaveTextContent('Not yet saved');
    expect(screen.getByRole('button', { name: 'Save shift' })).toBeEnabled();
  });

  it('resets to B when B has no draft, keeps A under A identity, and submits only B', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const bKey = `tipledger:${authenticatedUserId}:${secondHouseholdId}:new`;
    const { rerender } = renderForm({ onSaved });
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '12.50' } });

    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '12.50' })));
    rerender(
      <ShiftForm
        authenticatedUserId={authenticatedUserId}
        householdId={secondHouseholdId}
        onSaved={onSaved}
      />,
    );

    await waitFor(() => expect(draftState.createdKeys).toContain(bKey));
    expect(screen.getByLabelText('Due-back tips')).toHaveValue('');
    expect(screen.getByLabelText('Start time')).toHaveValue('');
    expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '12.50' }));
    expect(draftState.records.has(bKey)).toBe(false);

    enterValidShift();
    await user.click(screen.getByRole('button', { name: 'Save shift' }));
    await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('save_shift', {
      p_command: expect.objectContaining({ householdId: secondHouseholdId }),
    }));
    expect(supabase.rpc.mock.calls[0][1].p_command).not.toHaveProperty('shiftId');
  });

  it('restores only B draft and ignores an A restore that resolves after the identity changes', async () => {
    const aLoad = deferred<unknown>();
    const bLoad = deferred<unknown>();
    const bKey = `tipledger:${authenticatedUserId}:${secondHouseholdId}:${secondShiftId}`;
    draftState.pendingLoads.set(draftKey, aLoad.promise);
    draftState.pendingLoads.set(bKey, bLoad.promise);
    const initialB = savedShift({
      id: secondShiftId,
      householdId: secondHouseholdId,
      workDate: '2026-08-07',
      dueBackCents: 500,
    });
    const { rerender } = renderForm();

    rerender(
      <ShiftForm
        authenticatedUserId={authenticatedUserId}
        householdId={secondHouseholdId}
        initialShift={initialB}
        onSaved={vi.fn()}
      />,
    );
    bLoad.resolve({
      workDate: '2026-08-07',
      segments: [{ start: '17:00', end: '21:50', role: 'supervisor' }],
      dueBack: '22.22',
      cash: '',
      deduction: '',
      deductionReason: '',
      note: 'B only',
    });

    await waitFor(() => expect(screen.getByLabelText('Due-back tips')).toHaveValue('22.22'));
    aLoad.resolve({
      workDate: '2026-08-08',
      segments: [{ start: '17:00', end: '21:50', role: 'normal' }],
      dueBack: '11.11',
      cash: '',
      deduction: '',
      deductionReason: '',
      note: 'A stale draft',
    });

    await Promise.resolve();
    expect(screen.getByLabelText('Due-back tips')).toHaveValue('22.22');
    expect(screen.getByLabelText('Note')).toHaveValue('B only');
    expect(draftState.createdKeys).toContain(bKey);
  });

  describe('for a planned shift from 7shifts', () => {
    const prefill = { plannedShiftId: '00000000-0000-0000-0000-000000000601', workDate: '2026-08-09', start: '16:30', end: '23:00' };
    const plannedKey = `tipledger:${authenticatedUserId}:${householdId}:planned-${prefill.plannedShiftId}`;
    const fastEntryDraft = {
      workDate: '2026-08-07',
      segments: [{ start: '17:00', end: '21:50', role: 'normal' as const }],
      dueBack: '151.44',
      cash: '',
      deduction: '',
      deductionReason: '',
      note: '',
    };

    it('keeps its own draft and leaves Add shift’s draft alone', async () => {
      draftState.records.set(draftKey, fastEntryDraft);
      renderForm({ prefill });

      await waitFor(() => expect(draftState.createdKeys).toContain(plannedKey));
      expect(screen.getByRole('button', { name: 'Open work date calendar' })).toHaveTextContent('August 9, 2026');
      expect(screen.getByLabelText('Due-back tips')).toHaveValue('');

      fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '12.50' } });

      await waitFor(() => expect(draftState.records.get(plannedKey)).toEqual(expect.objectContaining({
        workDate: prefill.workDate,
        dueBack: '12.50',
      })));
      expect(draftState.records.get(draftKey)).toEqual(fastEntryDraft);
    });

    it('resumes its own draft when the planned shift is opened again', async () => {
      draftState.records.set(plannedKey, {
        ...fastEntryDraft,
        workDate: prefill.workDate,
        segments: [{ start: prefill.start, end: '22:15', role: 'normal' }],
      });
      renderForm({ prefill });

      await waitFor(() => expect(screen.getByLabelText('Due-back tips')).toHaveValue('151.44'));
      expect(screen.getByLabelText('End time')).toHaveValue('22:15');
      expect(screen.getByRole('status')).toHaveTextContent('Not yet saved');
    });

    it('clears only its own draft after saving', async () => {
      const user = userEvent.setup();
      const onSaved = vi.fn();
      draftState.records.set(draftKey, fastEntryDraft);
      draftState.records.set(plannedKey, { ...fastEntryDraft, workDate: prefill.workDate, segments: [{ start: prefill.start, end: prefill.end, role: 'normal' }] });
      renderForm({ prefill, onSaved });

      await waitFor(() => expect(screen.getByLabelText('Due-back tips')).toHaveValue('151.44'));
      await user.click(screen.getByRole('button', { name: 'Save shift' }));

      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect(draftState.records.has(plannedKey)).toBe(false);
      expect(draftState.records.get(draftKey)).toEqual(fastEntryDraft);
    });
  });

  it('does not erase the next session’s same-key draft when an old save resolves after sign-out and same-user sign-in', async () => {
    const user = userEvent.setup();
    recordAuthSession('SIGNED_IN', authenticatedUserId);
    const oldSave = deferred<{ data: SavedShift; error: null }>();
    supabase.rpc.mockReturnValueOnce(oldSave.promise);
    const oldOnSaved = vi.fn();

    const firstSession = renderForm({ onSaved: oldOnSaved });
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '12.50' } });
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '12.50' })));

    await user.click(screen.getByRole('button', { name: 'Save shift' }));

    // Sign out unmounts the old form and clears drafts, then the same user signs back in and writes a new draft.
    firstSession.unmount();
    recordAuthSession('SIGNED_OUT', null);
    draftState.records.clear();
    recordAuthSession('SIGNED_IN', authenticatedUserId);

    renderForm();
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '99.00' } });
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '99.00' })));

    // The stale save from the earlier auth generation now resolves.
    await act(async () => {
      oldSave.resolve({ data: savedShift(), error: null });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(oldOnSaved).not.toHaveBeenCalled();
    expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '99.00' }));
  });

  it('does not erase a same-key draft if the auth generation changes while the form is still mounted', async () => {
    const user = userEvent.setup();
    recordAuthSession('SIGNED_IN', authenticatedUserId);
    const pendingSave = deferred<{ data: SavedShift; error: null }>();
    supabase.rpc.mockReturnValueOnce(pendingSave.promise);
    const onSaved = vi.fn();

    renderForm({ onSaved });
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '15.00' } });
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '15.00' })));

    await user.click(screen.getByRole('button', { name: 'Save shift' }));

    recordAuthSession('SIGNED_OUT', null);
    recordAuthSession('SIGNED_IN', authenticatedUserId);
    draftState.records.set(draftKey, {
      workDate: '2026-08-08',
      segments: [{ start: '17:00', end: '21:50', role: 'normal' }],
      dueBack: '77.00',
      cash: '',
      deduction: '',
      deductionReason: '',
      note: 'Next session draft',
    });

    await act(async () => {
      pendingSave.resolve({ data: savedShift(), error: null });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onSaved).not.toHaveBeenCalled();
    expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '77.00', note: 'Next session draft' }));
  });

  it('clears the saved draft when the form is closed during a save in the same session, preventing duplicate saves on reopen', async () => {
    const user = userEvent.setup();
    recordAuthSession('SIGNED_IN', authenticatedUserId);
    const pendingSave = deferred<{ data: SavedShift; error: null }>();
    supabase.rpc.mockReturnValueOnce(pendingSave.promise);
    const onSaved = vi.fn();

    const firstForm = renderForm({ onSaved });
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '40.00' } });
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '40.00' })));

    await user.click(screen.getByRole('button', { name: 'Save shift' }));
    firstForm.unmount();

    await act(async () => {
      pendingSave.resolve({ data: savedShift({ dueBackCents: 4000 }), error: null });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onSaved).not.toHaveBeenCalled();
    expect(draftState.records.has(draftKey)).toBe(false);
  });

  it('preserves a replacement draft written after reopening Add shift in the same session while an earlier save is still pending', async () => {
    const user = userEvent.setup();
    recordAuthSession('SIGNED_IN', authenticatedUserId);
    const earlierSave = deferred<{ data: SavedShift; error: null }>();
    supabase.rpc.mockReturnValueOnce(earlierSave.promise);
    const onSaved = vi.fn();

    const firstForm = renderForm({ onSaved });
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '40.00' } });
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '40.00' })));

    await user.click(screen.getByRole('button', { name: 'Save shift' }));
    firstForm.unmount();

    // User reopens Add shift in the same session and edits a replacement draft before the earlier save finishes.
    renderForm();
    await waitFor(() => expect(screen.getByLabelText('Due-back tips')).toHaveValue('40.00'));
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '85.00' } });
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '85.00' })));

    await act(async () => {
      earlierSave.resolve({ data: savedShift({ dueBackCents: 4000 }), error: null });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onSaved).not.toHaveBeenCalled();
    expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '85.00' }));
  });

  it('clears a restored draft when a reopened form submits it unchanged so reopening again starts clean', async () => {
    const user = userEvent.setup();
    recordAuthSession('SIGNED_IN', authenticatedUserId);

    // Autosave in first form, then close without submitting.
    const firstForm = renderForm();
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '40.00' } });
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '40.00' })));
    firstForm.unmount();

    // Reopen and submit the restored draft without editing it.
    const secondForm = renderForm();
    await waitFor(() => expect(screen.getByLabelText('Due-back tips')).toHaveValue('40.00'));
    await user.click(screen.getByRole('button', { name: 'Save shift' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Shift saved');
    expect(draftState.records.has(draftKey)).toBe(false);
    secondForm.unmount();

    // Reopening a third time must not restore the already-saved draft.
    renderForm();
    await waitFor(() => expect(screen.getByLabelText('Due-back tips')).toHaveValue(''));
    expect(screen.queryByText('Not yet saved')).not.toBeInTheDocument();
  });

  it('preserves a replacement draft written in another tab when a closed form’s earlier save finishes', async () => {
    const user = userEvent.setup();
    recordAuthSession('SIGNED_IN', authenticatedUserId);
    const tabASave = deferred<{ data: SavedShift; error: null }>();
    supabase.rpc.mockReturnValueOnce(tabASave.promise);
    const onSaved = vi.fn();

    const tabAForm = renderForm({ onSaved });
    enterValidShift();
    fireEvent.change(screen.getByLabelText('Due-back tips'), { target: { value: '40.00' } });
    await waitFor(() => expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '40.00' })));

    await user.click(screen.getByRole('button', { name: 'Save shift' }));
    tabAForm.unmount();

    // Another tab autosaves a newer revision to the shared IndexedDB key before Tab A's save resolves.
    draftState.records.set(draftKey, {
      workDate: '2026-08-08',
      segments: [{ start: '17:00', end: '21:50', role: 'normal' }],
      dueBack: '91.50',
      cash: '',
      deduction: '',
      deductionReason: '',
      note: 'Tab B replacement',
    });
    draftState.revisions.set(draftKey, 9999);

    await act(async () => {
      tabASave.resolve({ data: savedShift({ dueBackCents: 4000 }), error: null });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onSaved).not.toHaveBeenCalled();
    expect(draftState.records.get(draftKey)).toEqual(expect.objectContaining({ dueBack: '91.50', note: 'Tab B replacement' }));
  });

  describe('late drafts from a superseded shift version', () => {
    const editKey = `tipledger:${authenticatedUserId}:${householdId}:${savedShift().id}`;
    const original = savedShift({ version: 4, cashCents: 2000 });
    const refreshed = savedShift({ version: 5, cashCents: 3000 });
    const accepted = { ...refreshed, version: 6 };

    /**
     * Edits version 4 to $50.00 while version 5 holds $30.00, closes the editor
     * with the $50.00 draft write still in flight, then reopens the review,
     * picks Use saved and saves version 6. Returns the release of the late write.
     */
    async function acceptSavedValueWhileDraftWriteIsPending() {
      recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
      const onReloadShift = vi.fn().mockResolvedValue(refreshed);
      const lateWrite = deferred<void>();
      draftState.saveGate = lateWrite.promise;
      supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
      const first = renderForm({ initialShift: original, onReloadShift });
      fireEvent.change(screen.getByLabelText('Cash tips'), { target: { value: '50.00' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
      await screen.findByText('Cash tips conflict');
      first.unmount();
      expect(draftState.records.has(editKey)).toBe(false);

      supabase.rpc.mockResolvedValueOnce({ data: accepted, error: null });
      let reopened!: ReturnType<typeof renderForm>;
      await act(async () => { reopened = renderForm({ initialShift: refreshed, onReloadShift }); });
      fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Cash tips' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
      await screen.findByText('Shift saved');
      expect(supabase.rpc.mock.calls[1][1].p_command).toMatchObject({ expectedVersion: 5, cashCents: 3000 });
      reopened.unmount();

      return async () => {
        draftState.saveGate = undefined;
        await act(async () => {
          lateWrite.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
      };
    }

    it('never prefills a closed editor’s draft write that finishes after the saved value was accepted', async () => {
      const finishLateWrite = await acceptSavedValueWhileDraftWriteIsPending();
      await finishLateWrite();
      expect(draftState.records.has(editKey)).toBe(false);

      await act(async () => { renderForm({ initialShift: accepted }); });
      expect(screen.getByLabelText('Cash tips')).toHaveValue('30.00');
      expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Draft saved on this device/)).not.toBeInTheDocument();
      recordAuthSession('SIGNED_OUT', null);
    });

    it('still rejects the late draft write after a reload', async () => {
      const finishLateWrite = await acceptSavedValueWhileDraftWriteIsPending();
      // A reload keeps only what IndexedDB holds.
      sessionStorage.clear();
      recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session-after-reload');
      await finishLateWrite();
      expect(draftState.acceptedVersions.get(editKey)).toBe(6);
      expect(draftState.records.has(editKey)).toBe(false);

      await act(async () => { renderForm({ initialShift: accepted }); });
      expect(screen.getByLabelText('Cash tips')).toHaveValue('30.00');
      expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
      recordAuthSession('SIGNED_OUT', null);
    });

    it('ignores and clears a stored draft made against an older version than the accepted one', async () => {
      recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
      draftState.records.set(editKey, { workDate: '2026-08-08', segments: [{ start: '17:00', end: '21:50', role: 'normal' }], dueBack: '1.00', cash: '50.00', deduction: '', deductionReason: '', note: '' });
      draftState.revisions.set(editKey, 2000);
      draftState.baseVersions.set(editKey, 4);
      draftState.acceptedVersions.set(editKey, 6);

      await act(async () => { renderForm({ initialShift: accepted }); });
      expect(screen.getByLabelText('Cash tips')).toHaveValue('30.00');
      await waitFor(() => expect(draftState.records.has(editKey)).toBe(false));
      recordAuthSession('SIGNED_OUT', null);
    });

    it('keeps a newer draft another tab wrote on the accepted version', async () => {
      const finishLateWrite = await acceptSavedValueWhileDraftWriteIsPending();
      const newerDraft = { workDate: '2026-08-08', segments: [{ start: '17:00', end: '21:50', role: 'normal' }], dueBack: '1.00', cash: '45.00', deduction: '', deductionReason: '', note: '' };
      draftState.records.set(editKey, newerDraft);
      draftState.revisions.set(editKey, 9999);
      draftState.baseVersions.set(editKey, 6);
      await finishLateWrite();
      expect(draftState.records.get(editKey)).toEqual(newerDraft);
      expect(draftState.revisions.get(editKey)).toBe(9999);

      await act(async () => { renderForm({ initialShift: accepted }); });
      expect(screen.getByLabelText('Cash tips')).toHaveValue('45.00');
      expect(screen.getByText(/Draft saved on this device/)).toBeVisible();
      expect(draftState.records.get(editKey)).toEqual(newerDraft);
      recordAuthSession('SIGNED_OUT', null);
    });

    it('still restores an offline edit and reviews the conflict when no newer version was accepted here', async () => {
      recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
      const onReloadShift = vi.fn().mockResolvedValue(refreshed);
      const first = renderForm({ initialShift: original, onReloadShift });
      fireEvent.change(screen.getByLabelText('Cash tips'), { target: { value: '50.00' } });
      first.unmount();
      await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ cash: '50.00' })));
      expect(draftState.baseVersions.get(editKey)).toBe(4);
      expect(draftState.acceptedVersions.has(editKey)).toBe(false);

      supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
      await act(async () => { renderForm({ initialShift: original, onReloadShift }); });
      expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
      fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
      await screen.findByText('Cash tips conflict');
      expect(supabase.rpc.mock.calls[0][1].p_command).toMatchObject({ expectedVersion: 4, cashCents: 5000 });
      expect(screen.getByRole('alert')).toHaveTextContent('Review saved version 5');
      expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
      expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ cash: '50.00' }));
      recordAuthSession('SIGNED_OUT', null);
    });

    describe('a draft made on this device against an older version than the one opened', () => {
      const staleDraft = { workDate: '2026-08-08', segments: [{ start: '17:00', end: '21:50', role: 'normal' }], dueBack: '1.00', cash: '50.00', deduction: '', deductionReason: '', note: '' };
      const storedReview = () => JSON.parse(window.sessionStorage.getItem('tipledger.shift-edit-review.v1') ?? '{"reviews":{}}').reviews[editKey];

      async function openNewerVersionOverStoredDraft(baseVersion: number | undefined, draft = staleDraft) {
        recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
        draftState.records.set(editKey, draft);
        draftState.revisions.set(editKey, 2000);
        if (baseVersion !== undefined) draftState.baseVersions.set(editKey, baseVersion);
        expect(draftState.acceptedVersions.has(editKey)).toBe(false);
        await act(async () => { renderForm({ initialShift: refreshed }); });
      }

      it('opens the conflict review instead of saving the draft over the newer version', async () => {
        await openNewerVersionOverStoredDraft(4);

        expect(screen.getByText('Cash tips conflict')).toBeVisible();
        expect(screen.getByRole('alert')).toHaveTextContent('Review saved version 5');
        expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
        expect(screen.getByText('$30.00')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
        fireEvent.submit(screen.getByRole('button', { name: 'Save shift' }).closest('form')!);
        await act(async () => { await Promise.resolve(); });
        expect(supabase.rpc).not.toHaveBeenCalled();
        expect(draftState.records.get(editKey)).toEqual(staleDraft);
        expect(storedReview()).toMatchObject({ rejectedVersion: 4, baseline: { version: 5 }, remaining: ['cash'], values: { cash: '50.00' }, draftRevision: 2000 });
        recordAuthSession('SIGNED_OUT', null);
      });

      it('saves the saved value after Use saved and clears the draft', async () => {
        await openNewerVersionOverStoredDraft(4);
        supabase.rpc.mockResolvedValueOnce({ data: accepted, error: null });

        fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Cash tips' }));
        expect(screen.getByLabelText('Cash tips')).toHaveValue('30.00');
        fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
        await screen.findByText('Shift saved');

        expect(supabase.rpc).toHaveBeenCalledTimes(1);
        expect(supabase.rpc.mock.calls[0][1].p_command).toMatchObject({ expectedVersion: 5, cashCents: 3000 });
        await waitFor(() => expect(draftState.records.has(editKey)).toBe(false));
        expect(storedReview()).toBeUndefined();
        recordAuthSession('SIGNED_OUT', null);
      });

      it('saves the draft value only after Keep mine and clears the draft', async () => {
        await openNewerVersionOverStoredDraft(4);
        supabase.rpc.mockResolvedValueOnce({ data: { ...accepted, cashCents: 5000 }, error: null });

        fireEvent.click(screen.getByRole('button', { name: 'Keep my edit for Cash tips' }));
        expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
        fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
        await screen.findByText('Shift saved');

        expect(supabase.rpc).toHaveBeenCalledTimes(1);
        expect(supabase.rpc.mock.calls[0][1].p_command).toMatchObject({ expectedVersion: 5, cashCents: 5000 });
        await waitFor(() => expect(draftState.records.has(editKey)).toBe(false));
        expect(storedReview()).toBeUndefined();
        recordAuthSession('SIGNED_OUT', null);
      });

      it('keeps reviewing an unresolved field in a fresh tab after another field is resolved', async () => {
        recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
        const saved = { ...refreshed, note: 'Saved note' };
        draftState.records.set(editKey, { ...staleDraft, note: 'Draft note' });
        draftState.revisions.set(editKey, 2000);
        draftState.baseVersions.set(editKey, 4);
        await act(async () => { renderForm({ initialShift: saved }); });
        expect(screen.getByText('Cash tips conflict')).toBeVisible();
        expect(screen.getByText('Note conflict')).toBeVisible();

        fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Note' }));
        expect(screen.queryByText('Note conflict')).not.toBeInTheDocument();
        await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ cash: '50.00', note: 'Saved note' })));
        expect(draftState.baseVersions.get(editKey)).toBe(5);
        expect(draftState.unresolvedConflicts.has(editKey)).toBe(true);

        cleanup();
        sessionStorage.clear();
        recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session-fresh-tab');
        await act(async () => { renderForm({ initialShift: saved }); });

        expect(screen.getByText('Cash tips conflict')).toBeVisible();
        expect(screen.queryByText('Note conflict')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
        expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
        fireEvent.submit(screen.getByRole('button', { name: 'Save shift' }).closest('form')!);
        await act(async () => { await Promise.resolve(); });
        expect(supabase.rpc).not.toHaveBeenCalled();
        recordAuthSession('SIGNED_OUT', null);
      });

      it('stamps the draft with the saved version once every conflict is resolved', async () => {
        await openNewerVersionOverStoredDraft(4);
        fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Cash tips' }));
        await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ cash: '30.00' })));
        expect(draftState.baseVersions.get(editKey)).toBe(5);
        expect(draftState.unresolvedConflicts.has(editKey)).toBe(false);
        recordAuthSession('SIGNED_OUT', null);
      });

      it('reopens the review after a reload while the draft is unresolved', async () => {
        await openNewerVersionOverStoredDraft(4);
        cleanup();
        sessionStorage.clear();
        recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session-after-reload');

        await act(async () => { renderForm({ initialShift: refreshed }); });
        expect(screen.getByText('Cash tips conflict')).toBeVisible();
        expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
        expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
        recordAuthSession('SIGNED_OUT', null);
      });

      it('clears the draft without a review when it already matches the opened version', async () => {
        await openNewerVersionOverStoredDraft(4, { ...staleDraft, cash: '30.00' });

        expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
        expect(screen.getByLabelText('Cash tips')).toHaveValue('30.00');
        await waitFor(() => expect(draftState.records.has(editKey)).toBe(false));
        expect(storedReview()).toBeUndefined();
        recordAuthSession('SIGNED_OUT', null);
      });

      it('loads a draft made against the opened version without a review', async () => {
        await openNewerVersionOverStoredDraft(5);
        supabase.rpc.mockResolvedValueOnce({ data: { ...accepted, cashCents: 5000 }, error: null });

        expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
        expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
        expect(screen.getByText(/Draft saved on this device/)).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
        await screen.findByText('Shift saved');
        expect(supabase.rpc.mock.calls[0][1].p_command).toMatchObject({ expectedVersion: 5, cashCents: 5000 });
        recordAuthSession('SIGNED_OUT', null);
      });

      it('keeps a partly reviewed draft after another tab saved the newer version in this browser', async () => {
        recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
        const saved = { ...refreshed, note: 'Saved note' };
        draftState.records.set(editKey, { ...staleDraft, note: 'Draft note' });
        draftState.revisions.set(editKey, 2000);
        draftState.baseVersions.set(editKey, 4);
        await act(async () => { renderForm({ initialShift: saved }); });
        expect(screen.getByText('Cash tips conflict')).toBeVisible();
        // The other tab's save of version 5 lands while this review is open.
        draftState.acceptedVersions.set(editKey, 5);

        fireEvent.click(screen.getByRole('button', { name: 'Use saved value for Note' }));
        await waitFor(() => expect(draftState.records.get(editKey)).toEqual(expect.objectContaining({ cash: '50.00', note: 'Saved note' })));
        expect(draftState.baseVersions.get(editKey)).toBe(5);
        expect(draftState.unresolvedConflicts.has(editKey)).toBe(true);

        cleanup();
        sessionStorage.clear();
        recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session-fresh-tab');
        await act(async () => { renderForm({ initialShift: saved }); });

        expect(screen.getByText('Cash tips conflict')).toBeVisible();
        expect(screen.queryByText('Note conflict')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
        expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
        fireEvent.submit(screen.getByRole('button', { name: 'Save shift' }).closest('form')!);
        await act(async () => { await Promise.resolve(); });
        expect(supabase.rpc).not.toHaveBeenCalled();
        recordAuthSession('SIGNED_OUT', null);
      });

      it.each([
        ['matches', '30.00', false],
        ['matches and is still under review', '30.00', true],
        ['differs from', '50.00', false],
      ])('keeps a draft made against a newer version than the cached shift that was opened when it %s that shift', async (_case, cash, unresolved) => {
        recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
        const draft = { ...staleDraft, cash, note: 'Cached note' };
        draftState.records.set(editKey, draft);
        draftState.revisions.set(editKey, 2000);
        draftState.baseVersions.set(editKey, 5);
        if (unresolved) draftState.unresolvedConflicts.add(editKey);
        await act(async () => { renderForm({ initialShift: { ...refreshed, version: 4, note: 'Cached note' } }); });

        expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
        expect(screen.getByLabelText('Cash tips')).toHaveValue(cash);
        await act(async () => { await Promise.resolve(); });
        expect(draftState.records.get(editKey)).toEqual(draft);
        expect(draftState.revisions.get(editKey)).toBe(2000);
        expect(storedReview()).toBeUndefined();

        // A later autosave keeps the newer base version and the unresolved mark instead of the cached version.
        fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Typed offline' } });
        await waitFor(() => expect(draftState.records.get(editKey)).toEqual({ ...draft, note: 'Typed offline' }));
        expect(draftState.baseVersions.get(editKey)).toBe(5);
        expect(draftState.unresolvedConflicts.has(editKey)).toBe(unresolved);

        // Saving is left to the version check: it is sent against the cached version, never the newer one.
        supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
        fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
        await waitFor(() => expect(supabase.rpc).toHaveBeenCalledTimes(1));
        expect(supabase.rpc.mock.calls[0][1].p_command).toMatchObject({ expectedVersion: 4 });
        recordAuthSession('SIGNED_OUT', null);
      });

      it.each([
        ['still under review', true],
        ['made against a newer version', false],
      ])('reviews a draft %s once a save from the cached shift is rejected, even where the latest version matches the cached one', async (_case, unresolved) => {
        recordAuthSession('SIGNED_IN', authenticatedUserId, 'shift-test-session');
        draftState.records.set(editKey, staleDraft);
        draftState.revisions.set(editKey, 2000);
        draftState.baseVersions.set(editKey, 5);
        if (unresolved) draftState.unresolvedConflicts.add(editKey);
        const onReloadShift = vi.fn().mockResolvedValue(refreshed);
        await act(async () => { renderForm({ initialShift: { ...refreshed, version: 4 }, onReloadShift }); });
        expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');

        supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT409' }, status: 409 });
        fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
        expect(await screen.findByText('Cash tips conflict')).toBeVisible();
        expect(supabase.rpc.mock.calls[0][1].p_command).toMatchObject({ expectedVersion: 4 });
        expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
        expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
        fireEvent.submit(screen.getByRole('button', { name: 'Save shift' }).closest('form')!);
        await act(async () => { await Promise.resolve(); });
        expect(supabase.rpc).toHaveBeenCalledTimes(1);

        supabase.rpc.mockResolvedValueOnce({ data: { ...accepted, cashCents: 5000 }, error: null });
        fireEvent.click(screen.getByRole('button', { name: 'Keep my edit for Cash tips' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
        await screen.findByText('Shift saved');
        expect(supabase.rpc.mock.calls[1][1].p_command).toMatchObject({ expectedVersion: 5, cashCents: 5000 });
        recordAuthSession('SIGNED_OUT', null);
      });

      describe('stored by an older build without a base version', () => {
        it('opens the conflict review instead of saving the draft over the opened version', async () => {
          await openNewerVersionOverStoredDraft(undefined);

          expect(screen.getByText('Cash tips conflict')).toBeVisible();
          expect(screen.getByLabelText('Cash tips')).toHaveValue('50.00');
          expect(screen.getByRole('button', { name: 'Save shift' })).toBeDisabled();
          fireEvent.submit(screen.getByRole('button', { name: 'Save shift' }).closest('form')!);
          await act(async () => { await Promise.resolve(); });
          expect(supabase.rpc).not.toHaveBeenCalled();
          expect(draftState.records.get(editKey)).toEqual(staleDraft);
          expect(storedReview()).toMatchObject({ baseline: { version: 5 }, remaining: ['cash'], draftRevision: 2000 });
          recordAuthSession('SIGNED_OUT', null);
        });

        it.each([
          ['Keep my edit for Cash tips', 5000],
          ['Use saved value for Cash tips', 3000],
        ])('saves only after an explicit choice: %s', async (choice, cashCents) => {
          await openNewerVersionOverStoredDraft(undefined);
          supabase.rpc.mockResolvedValueOnce({ data: { ...accepted, cashCents }, error: null });

          fireEvent.click(screen.getByRole('button', { name: choice }));
          fireEvent.click(screen.getByRole('button', { name: 'Save shift' }));
          await screen.findByText('Shift saved');

          expect(supabase.rpc).toHaveBeenCalledTimes(1);
          expect(supabase.rpc.mock.calls[0][1].p_command).toMatchObject({ expectedVersion: 5, cashCents });
          await waitFor(() => expect(draftState.records.has(editKey)).toBe(false));
          recordAuthSession('SIGNED_OUT', null);
        });

        it('clears the draft when it already matches the opened version', async () => {
          await openNewerVersionOverStoredDraft(undefined, { ...staleDraft, cash: '30.00' });

          expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
          await waitFor(() => expect(draftState.records.has(editKey)).toBe(false));
          recordAuthSession('SIGNED_OUT', null);
        });
      });

      it.each([
        ['older', 4, ''],
        ['older', 4, '0'],
        ['unversioned', undefined, ''],
      ])('keeps an %s draft whose only difference is an unfinished deduction reason (amount "%s%s")', async (_kind, baseVersion, deduction) => {
        const draft = { ...staleDraft, cash: '30.00', deduction, deductionReason: 'Synthetic deduction reason to reconcile' };
        await openNewerVersionOverStoredDraft(baseVersion, draft);

        expect(screen.queryByText(/Review saved version/)).not.toBeInTheDocument();
        expect(screen.getByLabelText('Cash tips')).toHaveValue('30.00');
        expect(screen.getByDisplayValue('Synthetic deduction reason to reconcile')).toBeVisible();
        await act(async () => { await Promise.resolve(); });
        expect(draftState.records.get(editKey)).toEqual(draft);
        expect(storedReview()).toBeUndefined();
        recordAuthSession('SIGNED_OUT', null);
      });

      it('keeps an unfinished deduction reason while reviewing a differing field', async () => {
        const draft = { ...staleDraft, deductionReason: 'Synthetic deduction reason to reconcile' };
        await openNewerVersionOverStoredDraft(4, draft);

        expect(screen.getByText('Cash tips conflict')).toBeVisible();
        expect(screen.queryByText('Deduction conflict')).not.toBeInTheDocument();
        expect(screen.getByDisplayValue('Synthetic deduction reason to reconcile')).toBeVisible();
        expect(draftState.records.get(editKey)).toEqual(draft);
        recordAuthSession('SIGNED_OUT', null);
      });
    });
  });
});
