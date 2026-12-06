import { SaveShiftCommandSchema, type SaveShiftCommand } from '../db/shifts';
import { currentAuthSessionId, currentAuthUserId } from './sessionGeneration';

const STORAGE_KEY = 'tipledger.pending-shift.v1';

type StoredShifts = { sessionId: string; userId: string; commands: Record<string, unknown> };

function activeShifts(): StoredShifts | undefined {
  const sessionId = currentAuthSessionId();
  const userId = currentAuthUserId();
  if (!sessionId || !userId) return;
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? 'null') as StoredShifts | null;
    if (stored?.sessionId === sessionId && stored.userId === userId && stored.commands) return stored;
  } catch {
    // The current form can retry even if storage is unavailable.
  }
  return { sessionId, userId, commands: {} };
}

export function clearPendingShiftStorage(): void {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // A stored command is readable only by the matching auth session.
  }
}

export function reconcilePendingShiftStorage(): void {
  if (!Object.keys(activeShifts()?.commands ?? {}).length) clearPendingShiftStorage();
}

export function readPendingShift(key: string, householdId: string, shiftId?: string): SaveShiftCommand | undefined {
  const command = SaveShiftCommandSchema.safeParse(activeShifts()?.commands[key]);
  if (command.success && command.data.householdId === householdId && command.data.shiftId === shiftId) {
    return command.data;
  }
}

export function findPendingNewShift(householdId: string): { draftKey: string; command: SaveShiftCommand } | undefined {
  const shifts = activeShifts();
  if (!shifts) return;
  for (const [draftKey, rawCommand] of Object.entries(shifts.commands)) {
    const command = SaveShiftCommandSchema.safeParse(rawCommand);
    if (command.success && command.data.householdId === householdId && command.data.shiftId === undefined) {
      return { draftKey, command: command.data };
    }
  }
}

function store(shifts: StoredShifts): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(shifts));
  } catch {
    // The form retains the same command in memory for this attempt.
  }
}

export function rememberPendingShift(key: string, command: SaveShiftCommand): void {
  const shifts = activeShifts();
  if (shifts) store({ ...shifts, commands: { ...shifts.commands, [key]: command } });
}

export function forgetPendingShift(key: string, command: SaveShiftCommand): void {
  const shifts = activeShifts();
  const stored = readPendingShift(key, command.householdId, command.shiftId);
  if (!shifts || stored?.idempotencyKey !== command.idempotencyKey) return;
  delete shifts.commands[key];
  if (Object.keys(shifts.commands).length) store(shifts);
  else clearPendingShiftStorage();
}
