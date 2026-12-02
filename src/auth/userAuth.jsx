import { supabase } from '../lib/supabase.js';
import { getCurrentMobileAccount } from '../lib/userAccountService.js';

const LEGACY_MOBILE_AUTH_KEY = 'vinzons_mobile_logged_in';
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
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session) return null;

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cachedAccount = getMobileUser();
    if (cachedAccount?.verified && cachedAccount.id === data.session.user.id) {
      return cachedAccount;
    }
    throw new Error('Connect to the internet and sign in to verify this mobile account.');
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
