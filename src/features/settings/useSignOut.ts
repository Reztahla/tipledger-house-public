import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clearPendingShiftStorage } from '../../auth/pendingShiftStorage';
import { clearShiftEditReviews } from '../../auth/shiftEditReviewStorage';
import { currentAuthGeneration } from '../../auth/sessionGeneration';
import { supabase } from '../../db/client';
import { clearAllDraftRecords } from '../../offline/db';
import { clearPayPeriodAnchor } from '../analytics/range';

export function useSignOut() {
  const queryClient = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string>();

  async function signOut(): Promise<void> {
    const startGeneration = currentAuthGeneration();
    setSigningOut(true);
    setSignOutError(undefined);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        setSignOutError('Unable to sign out. Please try again.');
        return;
      }
      queryClient.clear();
      clearPayPeriodAnchor();
      if (currentAuthGeneration() === startGeneration) {
        clearPendingShiftStorage();
        clearShiftEditReviews();
      }
      // AuthGate runs the same erasure on SIGNED_OUT and holds the sign-in
      // screen for it; this one stops if a newer session has started.
      const signedOutGeneration = currentAuthGeneration();
      await clearAllDraftRecords({ shouldProceed: () => currentAuthGeneration() === signedOutGeneration });
    } catch {
      setSignOutError('Unable to sign out. Please try again.');
    } finally {
      setSigningOut(false);
    }
  }

  return { signingOut, signOutError, signOut };
}
