import { describe, expect, it } from 'vitest';
import {
  currentAuthGeneration,
  currentAuthUserId,
  isCurrentAuthSession,
  recordAuthSession,
  registerInFlight,
} from './sessionGeneration';

const USER_A = '00000000-0000-0000-0000-000000000001';
const USER_B = '00000000-0000-0000-0000-000000000002';

function signIn(userId: string) {
  recordAuthSession('SIGNED_OUT', null);
  return recordAuthSession('SIGNED_IN', userId);
}

describe('sessionGeneration', () => {
  it('starts a generation on sign-in and keeps it while the same user is re-confirmed', () => {
    const { generation } = signIn(USER_A);
    expect(currentAuthUserId()).toBe(USER_A);
    expect(isCurrentAuthSession(generation, USER_A)).toBe(true);

    for (const event of ['TOKEN_REFRESHED', 'SIGNED_IN', 'USER_UPDATED', 'INITIAL_SESSION']) {
      expect(recordAuthSession(event, USER_A)).toMatchObject({ changed: false, generation });
    }
    expect(currentAuthGeneration()).toBe(generation);
    expect(isCurrentAuthSession(generation, USER_A)).toBe(true);
    expect(isCurrentAuthSession(generation, USER_B)).toBe(false);
    expect(isCurrentAuthSession(generation - 1, USER_A)).toBe(false);
  });

  it('ends the generation on sign-out, even when the same user signs back in', () => {
    const { generation } = signIn(USER_A);
    expect(recordAuthSession('SIGNED_OUT', null)).toMatchObject({ changed: true, previousUserId: USER_A, userId: null });
    expect(currentAuthUserId()).toBeNull();
    expect(isCurrentAuthSession(generation, USER_A)).toBe(false);
    expect(isCurrentAuthSession(currentAuthGeneration(), null)).toBe(false);

    recordAuthSession('SIGNED_IN', USER_A);
    expect(isCurrentAuthSession(generation, USER_A)).toBe(false);
    expect(isCurrentAuthSession(currentAuthGeneration(), USER_A)).toBe(true);
  });

  it('ends the generation when the user changes or the session expires without a sign-out event', () => {
    const first = signIn(USER_A);
    const switched = recordAuthSession('SIGNED_IN', USER_B);
    expect(switched).toMatchObject({ changed: true, previousUserId: USER_A, userId: USER_B });
    expect(switched.generation).toBeGreaterThan(first.generation);
    expect(isCurrentAuthSession(first.generation, USER_A)).toBe(false);

    const expired = recordAuthSession('TOKEN_REFRESHED', null);
    expect(expired).toMatchObject({ changed: true, previousUserId: USER_B, userId: null });
    expect(isCurrentAuthSession(switched.generation, USER_B)).toBe(false);
  });

  it('counts every sign-out, including a repeated one', () => {
    signIn(USER_A);
    const first = recordAuthSession('SIGNED_OUT', null).generation;
    expect(recordAuthSession('SIGNED_OUT', null).generation).toBe(first + 1);
  });

  it.each([
    ['sign-out', () => recordAuthSession('SIGNED_OUT', null)],
    ['user switch', () => recordAuthSession('SIGNED_IN', USER_B)],
    ['cross-tab expiry', () => recordAuthSession('TOKEN_REFRESHED', null)],
  ])('aborts every registered controller on %s', (_name, transition) => {
    signIn(USER_A);
    const controllers = [new AbortController(), new AbortController()];
    controllers.forEach((controller) => registerInFlight(controller));
    recordAuthSession('TOKEN_REFRESHED', USER_A);
    expect(controllers.map((controller) => controller.signal.aborted)).toEqual([false, false]);

    transition();
    expect(controllers.map((controller) => controller.signal.aborted)).toEqual([true, true]);
  });

  it('leaves a released controller alone', () => {
    signIn(USER_A);
    const controller = new AbortController();
    const release = registerInFlight(controller);
    release();
    recordAuthSession('SIGNED_OUT', null);
    expect(controller.signal.aborted).toBe(false);
  });
});
