import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { findPendingNewShift, forgetPendingShift, readPendingShift, rememberPendingShift } from '../../auth/pendingShiftStorage';
import { currentAuthGeneration, currentAuthSessionId, currentAuthUserId } from '../../auth/sessionGeneration';
import { readShiftEditReview, storeShiftEditReview, updateShiftEditReviewDraftRevision, type ShiftConflictField, type ShiftEditBaseline, type ShiftEditReview } from '../../auth/shiftEditReviewStorage';
import { calculateShift } from '../../domain/calculateShift';
import { durationMinutes } from '../../domain/time';
import type { Role, ShiftTotals } from '../../domain/types';
import { applyEffectiveRates } from '../../domain/wageRates';
import { SaveShiftError, saveShift, type SavedShift, type SaveShiftCommand } from '../../db/shifts';
import { getShift } from '../../db/shiftQueries';
import { edmontonShiftDate } from '../analytics/range';
import {
  clearDraftWithStatus,
  createDraftKey,
  loadDraftWithRevision,
  recordAcceptedShiftVersion,
  saveDraftWithStatus,
  type DraftRevision,
  type ShiftDraft,
} from '../../offline/shiftDraft';
import { Glyph } from '../../ui/Icons';
import { formatMediumDate, formatMoney } from '../../ui/format';
import { describeLastShift } from './lastShift';
import { SegmentFields } from './SegmentFields';
import { ShiftDatePicker } from './ShiftDatePicker';
import { ShiftPreview } from './ShiftPreview';
import { TipFields } from './TipFields';
import { useLastShift } from './useLastShift';
import { useWageRates } from './useWageRates';
import {
  minutesToTimeInput,
  parseCadCents,
  shiftFormEditBlocker,
  timeInputToMinutes,
  validateShiftForm,
  type FormSegment,
  type ShiftFormEditBlocker,
  type ShiftFormValues,
} from './shiftFormSchema';

/** Starting values for a new shift from a planned shift in 7shifts. */
export type ShiftPrefill = {
  /** The planned shift; its entry keeps its own draft, apart from Add shift's. */
  plannedShiftId: string;
  workDate: string;
  start: string;
  end: string;
};

function businessMinute(clockMinute: number): number {
  return clockMinute < 360 ? clockMinute + 1440 : clockMinute;
}

function overlapsPlannedShift(command: SaveShiftCommand, prefill: ShiftPrefill): boolean {
  if (command.workDate !== prefill.workDate) return false;
  const start = timeInputToMinutes(prefill.start);
  const end = timeInputToMinutes(prefill.end);
  if (start === undefined || (end === undefined && prefill.end !== '')) return false;
  const plannedStart = businessMinute(start);
  const plannedEnd = plannedStart + (end === undefined ? 1 : durationMinutes(start, end));
  return command.segments.some(({ startMinute, endMinute }) => {
    const segmentStart = businessMinute(startMinute);
    return segmentStart < plannedEnd && plannedStart < segmentStart + durationMinutes(startMinute, endMinute);
  });
}

type ShiftFormProps = {
  authenticatedUserId?: string;
  householdId: string;
  initialShift?: SavedShift;
  prefill?: ShiftPrefill;
  onEditExisting?: (shiftId: string) => void | Promise<void>;
  onReloadShift?: (shiftId: string) => Promise<SavedShift>;
  onSaved: (shift: SavedShift) => void;
};

type PendingAttempt = {
  fingerprint: string;
  key: string;
};

type PreviewState = {
  totals?: ShiftTotals;
  error?: string;
  /** Why the wage can't be previewed yet; the other totals still show. */
  wageUnavailable?: string;
};

type DraftStatus = 'idle' | 'saving' | 'stored' | 'unavailable';

const DRAFT_DEBOUNCE_MS = 350;

const EDIT_FIELD_LABELS = {
  workDate: 'Date',
  segments: 'Segments',
  dueBack: 'Due-back tips',
  cash: 'Cash tips',
  deduction: 'Deduction',
  note: 'Note',
} satisfies Record<ShiftConflictField, string>;

type EditField = keyof typeof EDIT_FIELD_LABELS;
const EDIT_FIELDS = Object.keys(EDIT_FIELD_LABELS) as EditField[];

function fieldValue(values: ShiftFormValues, field: EditField) {
  switch (field) {
    case 'segments':
      return JSON.stringify(values.segments.map(({ start, end, role }) => [start, end, role]));
    case 'dueBack':
    case 'cash': {
      const parsed = parseCadCents(values[field]);
      return 'cents' in parsed ? parsed.cents : values[field];
    }
    case 'deduction': {
      const parsed = parseCadCents(values.deduction);
      const amount = 'cents' in parsed ? parsed.cents : values.deduction;
      return JSON.stringify([amount, amount === 0 ? '' : values.deductionReason.trim()]);
    }
    default:
      return values[field].trim();
  }
}

function isBlankOrZeroAmount(amount: string) {
  if (!amount.trim()) return true;
  const parsed = parseCadCents(amount);
  return 'cents' in parsed && parsed.cents === 0;
}

function hasUnfinishedDeductionReason(values: ShiftFormValues) {
  return Boolean(values.deductionReason.trim()) && isBlankOrZeroAmount(values.deduction);
}

function mergeShiftEdit(base: ShiftFormValues | undefined, local: ShiftFormValues, saved: ShiftFormValues, remaining: EditField[]) {
  const merged = { ...local };
  const conflicts = [...remaining];
  function mergeField<K extends EditField>(field: K) {
    if (remaining.includes(field)) return;
    const localValue = fieldValue(local, field);
    const savedValue = fieldValue(saved, field);
    if (localValue === savedValue) return;
    const baseValue = base && fieldValue(base, field);
    if (localValue === baseValue) {
      merged[field] = saved[field];
      if (field === 'deduction') merged.deductionReason = saved.deductionReason;
    } else if (savedValue !== baseValue) conflicts.push(field);
  }
  EDIT_FIELDS.forEach(mergeField);
  return { merged, conflicts };
}

function initialValues(initialShift?: ShiftEditBaseline | SaveShiftCommand, prefill?: ShiftPrefill, lastUsedRole?: Role): ShiftFormValues {
  if (!initialShift) {
    return {
      workDate: prefill?.workDate ?? edmontonShiftDate(),
      segments: [{ start: prefill?.start ?? '', end: prefill?.end ?? '', role: prefill ? (lastUsedRole ?? 'normal') : 'normal' }],
      dueBack: '',
      cash: '',
      deduction: '',
      deductionReason: '',
      note: '',
    };
  }

  return {
    workDate: initialShift.workDate,
    segments: initialShift.segments.slice(0, 2).map((segment) => ({
      start: minutesToTimeInput(segment.startMinute),
      end: minutesToTimeInput(segment.endMinute),
      role: segment.role,
    })),
    dueBack: initialShift.dueBackCents ? (initialShift.dueBackCents / 100).toFixed(2) : '',
    cash: initialShift.cashCents ? (initialShift.cashCents / 100).toFixed(2) : '',
    deduction: initialShift.deductionCents ? (initialShift.deductionCents / 100).toFixed(2) : '',
    deductionReason: initialShift.deductionReason ?? '',
    note: initialShift.note ?? '',
  };
}

function reviewLatestShift(rejectedVersion: number, base: ShiftEditBaseline | undefined, values: ShiftFormValues, latest: SavedShift, remaining: EditField[] = []): ShiftEditReview {
  if (latest.status !== 'active' || shiftFormEditBlocker(latest.segments) !== null) {
    return { rejectedVersion, baseline: latest, remaining, values };
  }
  const { merged, conflicts } = mergeShiftEdit(base ? initialValues(base) : undefined, values, initialValues(latest), remaining);
  return { rejectedVersion, baseline: latest, remaining: conflicts, values: merged };
}

function createIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

function toShiftDraft(values: ShiftFormValues): ShiftDraft {
  return {
    workDate: values.workDate,
    segments: values.segments.map((segment) => ({ ...segment })),
    dueBack: values.dueBack,
    cash: values.cash,
    deduction: values.deduction,
    deductionReason: values.deductionReason,
    note: values.note,
  };
}

function matchesCommand(draft: ShiftDraft, command: SaveShiftCommand): boolean {
  const validated = validateShiftForm(draft).value;
  return validated !== undefined && JSON.stringify(validated) === JSON.stringify(validateShiftForm(initialValues(command)).value);
}

function draftStatusMessage(status: DraftStatus): string | undefined {
  if (status === 'saving') {
    return 'Saving a local draft. Not yet saved to TipLedger.';
  }
  if (status === 'stored') {
    return 'Draft saved on this device. Not yet saved to TipLedger.';
  }
  if (status === 'unavailable') {
    return 'Not yet saved. This browser cannot keep a local draft.';
  }
  return undefined;
}

function editBlockerMessage(blocker: ShiftFormEditBlocker): string {
  switch (blocker) {
    case 'too-many-segments':
      return 'This shift has more than two segments and cannot be edited in this form.';
    case 'full-day-segment':
      return 'A 00:00–24:00 segment cannot be edited in this form.';
    default: {
      const unhandled: never = blocker;
      return unhandled;
    }
  }
}

export function ShiftForm(props: ShiftFormProps) {
  const formIdentity = [
    props.authenticatedUserId ?? 'no-authenticated-user',
    props.householdId,
    props.initialShift?.id ?? 'new-shift',
    props.initialShift || !props.prefill ? 'no-prefill' : `planned-${props.prefill.plannedShiftId}`,
  ].join(':');

  return <ShiftFormSession key={formIdentity} {...props} />;
}

function ShiftFormSession(props: ShiftFormProps) {
  const [editBlocker] = useState(() => props.initialShift ? shiftFormEditBlocker(props.initialShift.segments) : null);
  if (editBlocker !== null) {
    return (
      <section className="shift-form" role="alert">
        {editBlockerMessage(editBlocker)}
      </section>
    );
  }

  return <EditableShiftForm {...props} />;
}

function EditableShiftForm({ authenticatedUserId, householdId, initialShift, prefill, onEditExisting, onReloadShift, onSaved }: ShiftFormProps) {
  const isNewShift = !initialShift;
  const isFastEntry = isNewShift && !prefill;
  const { data: lastShiftData } = useLastShift(householdId, isNewShift);
  const lastShift = isFastEntry ? lastShiftData : undefined;
  const lastUsedRole: Role = lastShiftData?.segments[0]?.role ?? 'normal';
  const plannedShiftId = initialShift ? undefined : prefill?.plannedShiftId;
  const draftKey = useMemo(
    () => (authenticatedUserId
      ? createDraftKey({ authenticatedUserId, householdId, shiftId: initialShift?.id, plannedShiftId })
      : undefined),
    [authenticatedUserId, householdId, initialShift?.id, plannedShiftId],
  );
  function readRetry(key: string) {
    const command = readPendingShift(key, householdId, initialShift?.id);
    if (command) return { draftKey: key, command };
    if (isFastEntry) return findPendingNewShift(householdId);
    if (prefill && !initialShift && authenticatedUserId) {
      const genericKey = createDraftKey({ authenticatedUserId, householdId });
      const generic = genericKey && readPendingShift(genericKey, householdId);
      if (genericKey && generic && overlapsPlannedShift(generic, prefill)) {
        return { draftKey: genericKey, command: generic };
      }
    }
  }
  const [retryAttempt, setRetryAttempt] = useState(() => authenticatedUserId === currentAuthUserId() && draftKey
    ? readRetry(draftKey)
    : undefined);
  const retryCommand = retryAttempt?.command;
  const [restoredReview] = useState(() => {
    if (authenticatedUserId !== currentAuthUserId() || !draftKey || !initialShift) return;
    const stored = readShiftEditReview(draftKey, householdId, initialShift.id);
    if (!stored) return;
    const reviewedVersion = stored.baseline?.version ?? stored.rejectedVersion;
    const rebased = !retryCommand && initialShift.version > reviewedVersion
      ? { ...reviewLatestShift(reviewedVersion, stored.baseline, stored.values, initialShift, stored.remaining), editedInSession: stored.editedInSession }
      : stored;
    return { stored, rebased };
  });
  // False once a newer draft from another tab replaced the restored review, so edits autosave again.
  const restoredReviewAuthoritativeRef = useRef(Boolean(restoredReview));
  // A stored draft made against a newer version than the cached shift that was opened.
  const [newerDraftBase, setNewerDraftBase] = useState<{ version: number; unresolvedConflict: boolean }>();
  const [review, setReview] = useState(restoredReview?.rebased);
  const [values, setValues] = useState<ShiftFormValues>(() => !retryCommand && review ? review.values : initialValues(retryCommand ?? initialShift, prefill, lastUsedRole));
  const [showDeduction, setShowDeduction] = useState(Boolean(values.deduction || values.deductionReason || review?.remaining.includes('deduction')));
  const [showNote, setShowNote] = useState(Boolean(values.note || review?.remaining.includes('note')));
  const [pending, setPending] = useState(false);
  const [requestError, setRequestError] = useState<string>();
  const [savedShift, setSavedShift] = useState<SavedShift>();
  const [draftDirty, setDraftDirty] = useState(false);
  const [draftStatus, setDraftStatus] = useState<DraftStatus>('idle');
  const formRef = useRef<HTMLFormElement>(null);
  const attemptRef = useRef<PendingAttempt | undefined>(undefined);
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const onSavedRef = useRef(onSaved);
  const draftDirtyRef = useRef(false);
  const draftLoadedRef = useRef(false);
  const draftGenerationRef = useRef(0);
  const authoritativeSaveRef = useRef(false);
  const draftRevisionRef = useRef<DraftRevision | undefined>(undefined);
  const initialShiftId = initialShift?.id;
  const reviewDraftRevisionRef = useRef(restoredReview?.stored.draftRevision);
  const draftWriteRef = useRef<Promise<'saved' | 'unavailable'> | undefined>(undefined);
  const flushDraftRef = useRef<(() => void) | undefined>(undefined);
  const restoredAttemptRef = useRef(retryAttempt);
  const draftLoadRef = useRef<{ key: string; promise: ReturnType<typeof loadDraftWithRevision> } | undefined>(undefined);
  const formAuthGenerationRef = useRef(currentAuthGeneration());
  const initialEditBaseRef = useRef(initialShift);
  const [initialEditVersion] = useState(initialShift?.version);
  const conflict = review?.baseline && review.baseline.version > review.rejectedVersion ? review.baseline : undefined;
  const failedRefreshVersion = conflict ? undefined : review?.rejectedVersion;
  const conflictingFields = review?.remaining ?? [];
  const editBaseVersion = initialShift ? Math.max(conflict?.version ?? initialEditVersion ?? 0, newerDraftBase?.version ?? 0) : undefined;
  // Stored with the draft so another tab reviews it again until every conflict is resolved.
  const draftHasUnresolvedConflict = conflict
    ? conflictingFields.length > 0
    : Boolean(newerDraftBase?.unresolvedConflict);

  useLayoutEffect(() => {
    mountedRef.current = true;
    function visibilityChanged() {
      if (document.visibilityState === 'hidden') flushDraftRef.current?.();
    }
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', visibilityChanged);
      flushDraftRef.current?.();
    };
  }, []);

  useLayoutEffect(() => {
    onSavedRef.current = onSaved;
  }, [onSaved]);

  useLayoutEffect(() => {
    if (draftKey && restoredReview && restoredReview.rebased !== restoredReview.stored) {
      storeShiftEditReview(draftKey, formAuthGenerationRef.current, { ...restoredReview.rebased, draftRevision: restoredReview.stored.draftRevision });
    }
  }, [draftKey, restoredReview]);

  useEffect(() => {
    let active = true;
    draftDirtyRef.current = false;
    draftLoadedRef.current = false;
    authoritativeSaveRef.current = false;
    draftRevisionRef.current = undefined;
    draftGenerationRef.current += 1;

    const key = restoredAttemptRef.current?.draftKey ?? draftKey;
    if (!key) {
      return () => {
        active = false;
      };
    }

    const promise = loadDraftWithRevision(key);
    draftLoadRef.current = { key, promise };
    void promise.then((loaded) => {
      if (!active || currentAuthGeneration() !== formAuthGenerationRef.current || authoritativeSaveRef.current) return;
      if (!loaded) {
        if (active && !draftDirtyRef.current) {
          setDraftStatus('idle');
        }
        return;
      }

      // A newer version of this shift was already saved from this browser.
      if (loaded.baseVersion !== undefined && loaded.acceptedVersion !== undefined && loaded.baseVersion < loaded.acceptedVersion) {
        const authGeneration = formAuthGenerationRef.current;
        void clearDraftWithStatus(key, {
          expectedRevision: loaded.revision,
          shouldProceed: () => currentAuthGeneration() === authGeneration,
        });
        if (!draftDirtyRef.current) {
          setDraftStatus('idle');
        }
        return;
      }

      // A draft another tab wrote after this review was stored replaces the review, unless the user already worked in it.
      const newerThanReview = restoredReview?.stored.draftRevision !== undefined && !restoredReview.stored.editedInSession && loaded.revision > restoredReview.stored.draftRevision;
      if (restoredReview && (!newerThanReview || restoredAttemptRef.current || key !== draftKey)) return;

      if (draftDirtyRef.current) {
        if (draftRevisionRef.current === undefined) {
          draftRevisionRef.current = loaded.revision;
        }
        return;
      }

      const restored = restoredAttemptRef.current;
      if (restored && (key !== restored.draftKey || !matchesCommand(loaded.draft, restored.command))) {
        return;
      }

      if (key === draftKey) draftRevisionRef.current = loaded.revision;

      const showReview = (next?: ShiftEditReview) => {
        if (authenticatedUserId === currentAuthUserId()) storeShiftEditReview(key, formAuthGenerationRef.current, next);
        restoredReviewAuthoritativeRef.current = false;
        setReview(next);
      };
      const showDraft = (draft: ShiftFormValues, remaining: EditField[] = []) => {
        draftLoadedRef.current = true;
        setValues(draft);
        setShowDeduction(Boolean(draft.deduction || draft.deductionReason || remaining.includes('deduction')));
        setShowNote(Boolean(draft.note || remaining.includes('note')));
        setDraftStatus('stored');
      };

      // Saving a draft as-is passes the version check, so one that was made
      // against an older version, has no known version, or was left with
      // unresolved conflicts must be reviewed against the opened version first.
      const opened = initialEditBaseRef.current;
      // The opened shift is an older cached copy: the draft cannot be compared with it, so it is
      // kept as stored and saving it is left to the version check until the shift is refreshed.
      if (!restored && key === draftKey && opened && loaded.baseVersion !== undefined && loaded.baseVersion > opened.version) {
        setNewerDraftBase({ version: loaded.baseVersion, unresolvedConflict: Boolean(loaded.unresolvedConflict) });
        if (newerThanReview) showReview(undefined);
        showDraft(loaded.draft);
        return;
      }
      if (!restored && key === draftKey && opened && (loaded.baseVersion === undefined || loaded.baseVersion < opened.version || loaded.unresolvedConflict)) {
        const saved = initialValues(opened);
        // A reason typed before its amount is not part of what gets saved, but is still the user's work.
        const unfinishedReason = hasUnfinishedDeductionReason(loaded.draft) && isBlankOrZeroAmount(saved.deduction);
        const comparable = unfinishedReason ? { ...loaded.draft, deduction: saved.deduction, deductionReason: saved.deductionReason } : loaded.draft;
        if (EDIT_FIELDS.every((field) => fieldValue(comparable, field) === fieldValue(saved, field))) {
          if (newerThanReview) showReview(undefined);
          if (unfinishedReason) {
            showDraft(loaded.draft);
            return;
          }
          const authGeneration = formAuthGenerationRef.current;
          draftRevisionRef.current = undefined;
          void clearDraftWithStatus(key, {
            expectedRevision: loaded.revision,
            shouldProceed: () => currentAuthGeneration() === authGeneration,
          });
          if (newerThanReview) setValues(saved);
          setDraftStatus('idle');
          return;
        }
        const rejectedVersion = loaded.baseVersion !== undefined && loaded.baseVersion < opened.version ? loaded.baseVersion : Math.max(0, opened.version - 1);
        const reviewed = reviewLatestShift(rejectedVersion, undefined, comparable, opened);
        const next = {
          ...reviewed,
          values: unfinishedReason ? { ...reviewed.values, deduction: loaded.draft.deduction, deductionReason: loaded.draft.deductionReason } : reviewed.values,
          draftRevision: loaded.revision,
        };
        showReview(next);
        showDraft(next.values, next.remaining);
        return;
      }

      if (newerThanReview) showReview(undefined);
      showDraft(loaded.draft);
    });

    return () => {
      active = false;
    };
  }, [authenticatedUserId, draftKey, restoredReview]);

  useEffect(() => {
    if (initialShift || !prefill || !lastShiftData || restoredAttemptRef.current || draftDirtyRef.current || draftLoadedRef.current) {
      return;
    }
    const role = lastShiftData.segments[0]?.role ?? 'normal';
    setValues((current) => {
      if (current.segments.length !== 1 || current.segments[0].role === role) {
        return current;
      }
      return {
        ...current,
        segments: [{ ...current.segments[0], role }],
      };
    });
  }, [initialShift, prefill, lastShiftData]);

  useEffect(() => {
    if (initialShift || !prefill) {
      return;
    }
    const dueBackInput = formRef.current?.querySelector<HTMLInputElement>('.tip-fields input[inputmode="decimal"]');
    dueBackInput?.focus({ preventScroll: true });
  }, [initialShift, prefill]);

  useLayoutEffect(() => {
    if (!draftKey || !draftDirty || authoritativeSaveRef.current) {
      return;
    }

    const generation = draftGenerationRef.current;
    const authGeneration = formAuthGenerationRef.current;
    function flush() {
      window.clearTimeout(timeout);
      flushDraftRef.current = undefined;
      if (!draftKey || generation !== draftGenerationRef.current || authoritativeSaveRef.current || currentAuthGeneration() !== authGeneration) {
        return;
      }

      const write = saveDraftWithStatus(draftKey, toShiftDraft(values), {
        baseVersion: editBaseVersion,
        unresolvedConflict: draftHasUnresolvedConflict,
        onSavedRevision: (revision) => {
          draftRevisionRef.current = revision;
          reviewDraftRevisionRef.current = revision;
          if (draftKey && initialShiftId) {
            updateShiftEditReviewDraftRevision(draftKey, authGeneration, householdId, initialShiftId, revision);
          }
        },
        shouldProceed: () => currentAuthGeneration() === authGeneration,
      });
      draftWriteRef.current = write;
      void write.then((status) => {
        if (draftWriteRef.current === write) {
          draftWriteRef.current = undefined;
        }
        if (mountedRef.current && generation === draftGenerationRef.current && !authoritativeSaveRef.current && currentAuthGeneration() === authGeneration) {
          setDraftStatus(status === 'saved' ? 'stored' : 'unavailable');
        }
      });
    }
    const timeout = window.setTimeout(flush, DRAFT_DEBOUNCE_MS);
    flushDraftRef.current = flush;

    return () => {
      window.clearTimeout(timeout);
      if (flushDraftRef.current === flush) flushDraftRef.current = undefined;
    };
  }, [draftDirty, draftHasUnresolvedConflict, draftKey, editBaseVersion, householdId, initialShiftId, values]);

  const validation = useMemo(() => validateShiftForm(values), [values]);
  const { data: wageRates, isPending: wageRatesPending, fetchStatus: wageRatesFetchStatus } = useWageRates(householdId);
  const isBlankNewShift = isFastEntry
    && values.segments.length === 1
    && values.segments[0].start === ''
    && values.segments[0].end === '';
  const preview = useMemo<PreviewState>(() => {
    if (!validation.value) {
      return {};
    }
    const { segments, workDate, dueBackCents, cashCents, deductionCents } = validation.value;
    const rated = wageRatesPending ? undefined : applyEffectiveRates(segments, wageRates ?? [], workDate);

    try {
      // Without a rate in effect the preview still runs, at a zero rate, so the
      // hours, tips and overflow check keep working offline or while rates load.
      // Only the wage is shown as unavailable.
      const totals = calculateShift({
        segments: rated ?? segments.map((segment) => ({ ...segment, rateCentsPerHour: 0 })),
        dueBackCents,
        cashCents,
        deductionCents,
      });
      if (rated) {
        return { totals };
      }
      if (!wageRatesPending) {
        return { totals, wageUnavailable: 'Wage rate unavailable for this date' };
      }
      return { totals, wageUnavailable: wageRatesFetchStatus === 'paused' ? 'Shows once you’re back online' : 'Loading wage rates…' };
    } catch {
      return { error: 'These shift amounts are too large to calculate safely.' };
    }
  }, [validation.value, wageRates, wageRatesPending, wageRatesFetchStatus]);

  const isLocked = pending || Boolean(savedShift) || Boolean(retryCommand);
  const conflictBlocksSave = failedRefreshVersion !== undefined
    || (conflict && (conflict.status !== 'active' || shiftFormEditBlocker(conflict.segments) !== null));
  const saveDisabled = pending || Boolean(savedShift) || (!retryCommand && (conflictBlocksSave || conflictingFields.length > 0 || !validation.value || Boolean(preview.error)));

  function markDraftEdited() {
    draftDirtyRef.current = true;
    authoritativeSaveRef.current = false;
    draftGenerationRef.current += 1;
    attemptRef.current = undefined;
    setRequestError(undefined);
    const canWriteDraft = Boolean(draftKey) && !restoredReviewAuthoritativeRef.current;
    setDraftDirty(canWriteDraft);
    if (canWriteDraft) {
      setDraftStatus('saving');
    }
  }

  function edit(mutator: (current: ShiftFormValues) => ShiftFormValues) {
    if (isLocked) return;
    const next = mutator(values);
    markDraftEdited();
    setValues(next);
    if (review) updateReview({ ...review, values: next, editedInSession: true });
  }

  function updateReview(next: ShiftEditReview) {
    if (!restoredReview && draftRevisionRef.current !== undefined) reviewDraftRevisionRef.current = draftRevisionRef.current;
    if (draftKey && initialShift && authenticatedUserId === currentAuthUserId()) {
      storeShiftEditReview(draftKey, formAuthGenerationRef.current, { ...next, draftRevision: reviewDraftRevisionRef.current });
    }
    setReview(next);
  }

  function resolveConflict(field: EditField, useSaved: boolean) {
    if (isLocked || !review || !conflict) return;
    let next = values;
    if (useSaved) {
      const saved = initialValues(conflict);
      next = field === 'deduction'
        ? { ...values, deduction: saved.deduction, deductionReason: saved.deductionReason }
        : { ...values, [field]: saved[field] };
      markDraftEdited();
      setValues(next);
    }
    updateReview({ ...review, values: next, remaining: review.remaining.filter((key) => key !== field), editedInSession: true });
  }

  // Copies the last shift's times and roles; the work date and tip fields keep what is entered.
  function copyLastShift() {
    if (!lastShift) {
      return;
    }
    edit((current) => ({ ...current, segments: lastShift.segments.map((segment) => ({ ...segment })) }));
  }

  function changeSegment(index: 0 | 1, segment: FormSegment) {
    edit((current) => ({
      ...current,
      segments: current.segments.map((existing, existingIndex) => (
        existingIndex === index ? segment : existing
      )),
    }));
  }

  function splitFirstSegment(segments: [FormSegment, FormSegment]) {
    edit((current) => ({
      ...current,
      segments,
    }));
  }

  async function reloadConflictingShift(shiftId: string, rejectedVersion: number, isCurrent: () => boolean) {
    const previous = review?.baseline ?? initialEditBaseRef.current;
    // A draft made against a newer version than the cached shift was never an edit of that shift,
    // so without a reviewed baseline every field that differs from the latest version is a conflict.
    const base = previous?.version === rejectedVersion && (review?.baseline || !newerDraftBase) ? previous : undefined;
    const failedReview = { rejectedVersion, baseline: base, remaining: [], values };
    try {
      const latest = await (onReloadShift ?? getShift)(shiftId);
      if (!isCurrent()) return;
      if (latest.id !== shiftId || latest.householdId !== householdId || latest.version <= rejectedVersion) {
        updateReview(failedReview);
        return;
      }
      const next = reviewLatestShift(rejectedVersion, base, values, latest);
      updateReview(next);
      if (next.values.deductionReason !== values.deductionReason || EDIT_FIELDS.some((field) => next.values[field] !== values[field])) {
        markDraftEdited();
        setValues(next.values);
      }
      if (next.values.deduction || next.values.deductionReason || next.remaining.includes('deduction')) setShowDeduction(true);
      if (next.values.note || next.remaining.includes('note')) setShowNote(true);
    } catch {
      if (isCurrent()) updateReview(failedReview);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingRef.current || savedShift || currentAuthGeneration() !== formAuthGenerationRef.current) {
      return;
    }
    const canPersist = authenticatedUserId === currentAuthUserId() && currentAuthSessionId();
    const stored = canPersist && draftKey ? readRetry(draftKey) : undefined;
    if (!retryAttempt && stored) {
      const restored = initialValues(stored.command);
      restoredAttemptRef.current = stored;
      draftGenerationRef.current += 1;
      draftRevisionRef.current = undefined;
      setDraftDirty(false);
      setValues(restored);
      setShowDeduction(Boolean(restored.deduction));
      setShowNote(Boolean(restored.note));
      setRetryAttempt(stored);
      return;
    }
    const submittedDraftKey = retryAttempt?.draftKey ?? draftKey;
    const storageKey = canPersist ? submittedDraftKey : undefined;
    const retry = retryCommand;
    if (!retry && (conflictBlocksSave || conflictingFields.length > 0 || !validation.value || preview.error)) {
      attemptRef.current = undefined;
      return;
    }

    const command = validation.value && {
      householdId,
      ...(initialShift ? { shiftId: initialShift.id } : {}),
      workDate: validation.value.workDate,
      expectedVersion: conflict?.version ?? initialEditBaseRef.current?.version ?? 0,
      segments: validation.value.segments,
      dueBackCents: validation.value.dueBackCents,
      cashCents: validation.value.cashCents,
      deductionCents: validation.value.deductionCents,
      deductionReason: validation.value.deductionReason,
      note: validation.value.note,
    };
    let commandToSave = retry;
    if (!commandToSave) {
      if (!command) return;
      const fingerprint = JSON.stringify(command);
      const key = attemptRef.current?.fingerprint === fingerprint
        ? attemptRef.current.key
        : createIdempotencyKey();
      attemptRef.current = { fingerprint, key };
      commandToSave = { ...command, idempotencyKey: key };
    }
    const startAuthGeneration = currentAuthGeneration();
    const isSameAuthSession = () => currentAuthGeneration() === startAuthGeneration;
    const isCurrentSubmission = () => mountedRef.current && isSameAuthSession();
    flushDraftRef.current?.();
    if (storageKey) rememberPendingShift(storageKey, commandToSave);
    pendingRef.current = true;
    setPending(true);
    setRequestError(undefined);

    try {
      const saved = await saveShift(commandToSave);
      if (!isSameAuthSession()) {
        return;
      }
      attemptRef.current = undefined;
      authoritativeSaveRef.current = true;
      draftGenerationRef.current += 1;
      draftDirtyRef.current = false;
      if (mountedRef.current) {
        setDraftDirty(false);
      }
      if (submittedDraftKey && commandToSave.shiftId) {
        // Before anything else, so a draft write still in flight from a closed editor cannot land.
        await recordAcceptedShiftVersion(submittedDraftKey, saved.version, { shouldProceed: isSameAuthSession });
        if (!isSameAuthSession()) {
          return;
        }
      }
      if (draftWriteRef.current) {
        await draftWriteRef.current;
        if (!isSameAuthSession()) {
          return;
        }
      }
      let expectedRevision = submittedDraftKey === draftKey ? draftRevisionRef.current : undefined;
      if (review && submittedDraftKey === draftKey && expectedRevision === undefined) {
        // The draft that produced this review holds values the review may have
        // rejected, so it is cleared by revision whatever was finally saved.
        expectedRevision = reviewDraftRevisionRef.current;
      }
      if (submittedDraftKey && (retryCommand || review) && expectedRevision === undefined) {
        const load = draftLoadRef.current;
        const loaded = await (load?.key === submittedDraftKey ? load.promise : loadDraftWithRevision(submittedDraftKey));
        if (!isSameAuthSession()) return;
        if (loaded && matchesCommand(loaded.draft, commandToSave)) expectedRevision = loaded.revision;
      }
      let draftSettled = true;
      if (submittedDraftKey && expectedRevision !== undefined) {
        // Still clear this exact draft revision if the user closed Add shift in
        // the same session (preventing a duplicate save on reopen), while
        // preserving any newer revision written by a reopened form, another
        // browser tab, or a newer auth session.
        const status = await clearDraftWithStatus(submittedDraftKey, {
          expectedRevision,
          shouldProceed: isSameAuthSession,
        });
        if (status !== 'saved' && storageKey && isSameAuthSession()) {
          const remaining = await loadDraftWithRevision(submittedDraftKey);
          draftSettled = remaining !== undefined && !matchesCommand(remaining.draft, commandToSave);
        }
        if (draftRevisionRef.current === expectedRevision) {
          draftRevisionRef.current = undefined;
        }
      }
      if (draftSettled && storageKey && isSameAuthSession()) forgetPendingShift(storageKey, commandToSave);
      if (review && storageKey && isSameAuthSession()) storeShiftEditReview(storageKey, startAuthGeneration);
      if (!isCurrentSubmission()) {
        return;
      }
      setSavedShift(saved);
      onSavedRef.current(saved);
    } catch (error) {
      if (error instanceof SaveShiftError && error.kind !== 'unknown') {
        attemptRef.current = undefined;
        if (storageKey && isSameAuthSession()) forgetPendingShift(storageKey, commandToSave);
        if (isCurrentSubmission()) setRetryAttempt(undefined);
      } else if (storageKey && isCurrentSubmission()) {
        setRetryAttempt({ draftKey: storageKey, command: commandToSave });
      }
      if (isCurrentSubmission()) {
        if (draftKey) {
          setDraftStatus((status) => (status === 'unavailable' ? status : 'stored'));
        }
        if (error instanceof SaveShiftError && error.kind === 'stale-version' && commandToSave.shiftId) {
          await reloadConflictingShift(commandToSave.shiftId, commandToSave.expectedVersion, isCurrentSubmission);
        } else {
          setRequestError(
            error instanceof SaveShiftError
              ? error.message
              : 'Unable to confirm that this shift was saved. Please retry.',
          );
        }
      }
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) {
        setPending(false);
      }
    }
  }

  return (
    <form className="shift-form" noValidate onSubmit={submit} ref={formRef}>
      <h1 className="shift-form__title">{initialShift ? 'Edit shift' : 'Add shift'}</h1>

      <div className="field work-date">
        <span className="field__label">Work date</span>
        <ShiftDatePicker
          describedBy={validation.errors.workDate ? 'work-date-error' : undefined}
          disabled={isLocked}
          householdId={householdId}
          invalid={Boolean(validation.errors.workDate)}
          onChange={(workDate) => edit((current) => ({ ...current, workDate }))}
          onEditExisting={onEditExisting ?? (() => undefined)}
          value={values.workDate}
        />
      </div>
      {validation.errors.workDate ? <p className="field-error" id="work-date-error">{validation.errors.workDate}</p> : null}

      {lastShift ? (
        <div className="last-shift">
          <div className="chip-row">
            {isBlankNewShift ? (
              <button
                aria-describedby="last-shift-detail"
                className="chip"
                disabled={isLocked}
                onClick={copyLastShift}
                type="button"
              >
                Last times
              </button>
            ) : null}
            <button
              aria-describedby="last-shift-detail"
              className="quiet-button"
              disabled={isLocked}
              onClick={copyLastShift}
              type="button"
            >
              <Glyph name="copy" size={16} />
              Same as last shift
            </button>
          </div>
          <p className="last-shift__detail" id="last-shift-detail">{describeLastShift(lastShift)}</p>
        </div>
      ) : null}

      <SegmentFields
        disabled={isLocked}
        errors={validation.errors}
        index={0}
        onChange={(segment) => changeSegment(0, segment)}
        onSplit={!values.segments[1] ? splitFirstSegment : undefined}
        segment={values.segments[0]}
        wageRates={wageRates}
        workDate={values.workDate}
      />
      {values.segments[1] ? (
        <>
          <SegmentFields
            disabled={isLocked}
            errors={validation.errors}
            index={1}
            onChange={(segment) => changeSegment(1, segment)}
            segment={values.segments[1]}
            wageRates={wageRates}
            workDate={values.workDate}
          />
          <button
            className="quiet-button quiet-button--danger"
            disabled={isLocked}
            onClick={() => edit((current) => ({ ...current, segments: [current.segments[0]] }))}
            type="button"
          >
            Remove second segment
          </button>
        </>
      ) : (
        <button
          className="quiet-button"
          disabled={isLocked}
          onClick={() => edit((current) => ({
            ...current,
            segments: [...current.segments, { start: current.segments[0].end, end: '', role: 'normal' }],
          }))}
          type="button"
        >
          <Glyph name="plus" size={16} />
          Add segment
        </button>
      )}
      {validation.errors.segments ? <p className="field-error" id="segments-error">{validation.errors.segments}</p> : null}

      <TipFields
        disabled={isLocked}
        errors={validation.errors}
        onChange={(field, value) => edit((current) => ({ ...current, [field]: value }))}
        onRevealDeduction={() => setShowDeduction(true)}
        onRevealNote={() => setShowNote(true)}
        showDeduction={showDeduction}
        showNote={showNote}
        values={values}
      />

      <ShiftPreview
        dueBackCents={validation.value?.dueBackCents}
        savedShift={savedShift}
        totals={preview.totals}
        wageUnavailable={preview.wageUnavailable}
      />
      {!savedShift && draftStatusMessage(draftStatus) ? (
        <p className="draft-status" role="status">{draftStatusMessage(draftStatus)}</p>
      ) : null}
      {preview.error ? <p className="form-alert" id="calculation-error" role="alert">{preview.error}</p> : null}
      {failedRefreshVersion !== undefined && initialShift ? (
        <div className="form-alert">
          <p role="alert">This shift changed. Unable to load the latest version.</p>
          <button className="quiet-button" disabled={pending} onClick={async () => {
            const generation = currentAuthGeneration();
            const isCurrent = () => mountedRef.current && currentAuthGeneration() === generation;
            setPending(true);
            await reloadConflictingShift(initialShift.id, failedRefreshVersion, isCurrent);
            if (isCurrent()) setPending(false);
          }} type="button">Retry refresh</button>
        </div>
      ) : conflict ? (
        <div className="form-alert">
          <p role="alert">{conflictBlocksSave
            ? `Saved version ${conflict.version} cannot be edited here. Your edits have been kept.`
            : `This shift changed. Review saved version ${conflict.version} before saving your edits.`}</p>
          <p>{formatMediumDate(conflict.workDate)} · {conflict.segments.map((segment) => (
            `${minutesToTimeInput(segment.startMinute)}–${minutesToTimeInput(segment.endMinute)} (${segment.role})`
          )).join(', ')}</p>
          <dl>
            <div><dt>Due back</dt><dd>{formatMoney(conflict.dueBackCents)}</dd></div>
            <div><dt>Cash tips</dt><dd>{formatMoney(conflict.cashCents)}</dd></div>
            {conflict.deductionCents ? <div><dt>Deduction</dt><dd>{formatMoney(conflict.deductionCents)}: {conflict.deductionReason}</dd></div> : null}
            {conflict.note ? <div><dt>Note</dt><dd>{conflict.note}</dd></div> : null}
          </dl>
          {!conflictBlocksSave && conflictingFields.length > 0 ? (
            <ul>
              {conflictingFields.map((field) => (
                <li key={field}>
                  {EDIT_FIELD_LABELS[field]} conflict{' '}
                  <button aria-label={`Keep my edit for ${EDIT_FIELD_LABELS[field]}`} className="quiet-button" disabled={isLocked} onClick={() => resolveConflict(field, false)} type="button">Keep mine</button>
                  <button aria-label={`Use saved value for ${EDIT_FIELD_LABELS[field]}`} className="quiet-button" disabled={isLocked} onClick={() => resolveConflict(field, true)} type="button">Use saved</button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {requestError || retryCommand ? (
        <p className="form-alert" role="alert">{requestError ?? 'Unable to confirm that this shift was saved. Please retry.'}</p>
      ) : null}
      <button aria-describedby={preview.error ? 'calculation-error' : undefined} className="save-shift" disabled={saveDisabled} type="submit">
        {pending ? 'Saving shift…' : retryCommand ? 'Retry shift save' : 'Save shift'}
      </button>
    </form>
  );
}
