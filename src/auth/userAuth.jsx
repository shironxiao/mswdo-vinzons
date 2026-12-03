import { supabase } from '../lib/supabase.js';
import { getCurrentMobileAccount } from '../lib/userAccountService.js';

const LEGACY_MOBILE_AUTH_KEY = 'vinzons_mobile_logged_in';
const MOBILE_ACCOUNT_VERIFY_TIMEOUT_MS = 5000;
export const MOBILE_USER_KEY = 'vinzons_mobile_user';
export const MOBILE_ASSIGNED_CENTER_KEY = 'vinzons_mobile_assigned_center';
export const MOBILE_ASSIGNED_CENTER_ID_KEY = 'vinzons_mobile_assigned_center_id';

export function getMobileUser() {
  try {
    const raw = window.localStorage.getItem(MOBILE_USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function loginMobileSession(account) {
  if (!account?.id) {
    throw new Error('A verified user account is required to start a mobile session.');
  }

  try {
    const previousUser = getMobileUser();
    if (previousUser?.id !== account.id) {
      window.localStorage.removeItem(MOBILE_ASSIGNED_CENTER_KEY);
      window.localStorage.removeItem(MOBILE_ASSIGNED_CENTER_ID_KEY);
    }

    window.localStorage.removeItem(LEGACY_MOBILE_AUTH_KEY);
    window.localStorage.setItem(
      MOBILE_USER_KEY,
      JSON.stringify({
        id: account.id,
        name: account.name,
        email: account.email,
        role: account.role,
        assignedCenterId: account.assignedCenterId,
        verified: true,
      })
    );
  } catch (error) {
    console.warn('Could not persist the verified mobile profile:', error);
  }
}

export function clearMobileSession() {
  try {
    window.localStorage.removeItem(LEGACY_MOBILE_AUTH_KEY);
    window.localStorage.removeItem(MOBILE_USER_KEY);
    window.localStorage.removeItem(MOBILE_ASSIGNED_CENTER_KEY);
    window.localStorage.removeItem(MOBILE_ASSIGNED_CENTER_ID_KEY);
  } catch (error) {
    console.warn('Could not clear mobile login session:', error);
  }
}

export async function verifyMobileSession() {
  const cachedAccount = getMobileUser();
  const hasVerifiedCachedAccount = Boolean(cachedAccount?.verified && cachedAccount.id);
  if (typeof navigator !== 'undefined' && !navigator.onLine && hasVerifiedCachedAccount) {
    return cachedAccount;
  }

  let data;
  try {
    const result = await supabase.auth.getSession();
    if (result.error) throw result.error;
    data = result.data;
  } catch (error) {
    if (hasVerifiedCachedAccount && (
      (typeof navigator !== 'undefined' && !navigator.onLine) ||
      error?.status === 0 ||
      error instanceof TypeError ||
      /failed to fetch|network|timeout|load failed/i.test(error?.message || '')
    )) return cachedAccount;
    throw error;
  }
  if (!data.session) return null;

  if (hasVerifiedCachedAccount && cachedAccount.id === data.session.user.id) {
    let timeoutId;
    try {
      const account = await Promise.race([
        getCurrentMobileAccount(),
        new Promise((_, reject) => {
          timeoutId = globalThis.setTimeout(() => {
            const timeoutError = new Error('Account verification timed out.');
            timeoutError.code = 'MOBILE_VERIFY_TIMEOUT';
            reject(timeoutError);
          }, MOBILE_ACCOUNT_VERIFY_TIMEOUT_MS);
        }),
      ]);
      if (account.id !== data.session.user.id) {
        throw new Error('The signed-in user does not match the mobile account profile.');
      }
      loginMobileSession(account);
      return account;
    } catch (verificationError) {
      const networkFailure = (typeof navigator !== 'undefined' && !navigator.onLine) ||
        verificationError?.code === 'MOBILE_VERIFY_TIMEOUT' ||
        verificationError?.status === 0 ||
        verificationError instanceof TypeError ||
        /failed to fetch|network|timeout|load failed/i.test(verificationError?.message || '');
      if (networkFailure) return cachedAccount;
      throw verificationError;
    } finally {
      globalThis.clearTimeout(timeoutId);
    }
  }

  const account = await getCurrentMobileAccount();
  if (account.id !== data.session.user.id) {
    throw new Error('The signed-in user does not match the mobile account profile.');
  }

  loginMobileSession(account);
  return account;
}

export async function logoutMobileSession() {
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  } finally {
    clearMobileSession();
  }
}

export function getMobilePostLoginRoute() {
  try {
    const assignedCenter = window.localStorage.getItem(MOBILE_ASSIGNED_CENTER_KEY);
    return assignedCenter ? '/mobile/dashboard' : '/mobile/select-center';
  } catch {
    return '/mobile/select-center';
  }
}
