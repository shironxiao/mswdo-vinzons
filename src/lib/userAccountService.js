import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabase.js';

export const MSWDO_ROLES = [
  'MSWD Officer',
  'Public Services Officer II',
  'Social Welfare Officer II',
  'Child Development Worker II',
  'Administrative Aide IV',
  'Social Welfare Aide',
  'Social Welfare Assistant',
  'OSCA Head',
  'PDAO Officer',
  'Job Order',
];

export const ADMIN_ACCOUNT_UPDATED_EVENT = 'mswdo-admin-account-updated';
const USER_MANAGEMENT_FUNCTION = 'admin-user-management';

export function getRoleType(role = '') {
  if (role === 'MSWD Officer' || role === 'admin') return 'admin';
  if (
    role === 'Public Services Officer II' ||
    role === 'Social Welfare Officer II' ||
    role === 'OSCA Head' ||
    role === 'PDAO Officer' ||
    role === 'coordinator'
  ) return 'coordinator';
  if (role === 'Job Order' || role === 'personnel') return 'personnel';
  return 'staff';
}

export function normalizeUserAccount(row, centersList = []) {
  if (!row) return null;

  const center = Array.isArray(row.center) ? row.center[0] : row.center;
  const assignedCenter = row.assigned_center_id
    ? centersList.find((item) => item.id === row.assigned_center_id)
    : null;
  const name = row.full_name || 'Staff User';
  const initials = name.trim().split(/\s+/).map((part) => part[0]).join('').toUpperCase().slice(0, 2);

  return {
    id: row.id,
    initials: initials || 'US',
    name,
    email: row.email,
    role: row.role,
    roleType: getRoleType(row.role),
    assignedCenter: assignedCenter?.displayName || assignedCenter?.name || center?.name || 'All Centers (Command)',
    assignedCenterId: row.assigned_center_id || null,
    status: row.status || 'Active',
    createdAt: row.created_at,
  };
}

async function invokeUserManagement(action, payload = {}) {
  const { data, error } = await supabase.functions.invoke(USER_MANAGEMENT_FUNCTION, {
    body: { action, ...payload },
  });

  if (error) {
    let message = error.message || 'The user-management service is unavailable.';
    if (typeof error.context?.json === 'function') {
      try {
        const responseBody = await error.context.json();
        if (responseBody?.error) message = responseBody.error;
      } catch {
        // Keep the Functions client error when the response has no JSON body.
      }
    }
    const serviceError = new Error(message);
    serviceError.status = error.context?.status;
    throw serviceError;
  }
  if (data?.error) throw new Error(data.error);
  if (!data) throw new Error('The user-management service returned no response.');
  return data;
}

function resolveCenterId(userData, centersList) {
  if (userData.assignedCenterId) return userData.assignedCenterId;
  if (!userData.assignedCenter || userData.assignedCenter === 'All Centers (Command)') return null;
  const center = centersList.find((item) =>
    item.id === userData.assignedCenter ||
    item.displayName === userData.assignedCenter ||
    item.name === userData.assignedCenter
  );
  if (!center?.id) {
    throw new Error('The selected evacuation center could not be matched. Refresh the list and select it again.');
  }
  return center.id;
}

function publishAdminAccountUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(ADMIN_ACCOUNT_UPDATED_EVENT));
  }
}

export function useUserAccounts(centersList = []) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { users: rows } = await invokeUserManagement('list');
      setUsers(rows.map((row) => normalizeUserAccount(row, centersList)).filter(Boolean));
    } catch (fetchError) {
      setError(fetchError.message || 'Could not load user accounts.');
      throw fetchError;
    } finally {
      setLoading(false);
    }
  }, [centersList]);

  useEffect(() => {
    Promise.resolve()
      .then(refresh)
      .catch((fetchError) => {
        console.error('Could not load user accounts:', fetchError);
      });
  }, [refresh]);

  return { users, loading, error, refresh };
}

export async function getCurrentAdminAccount(centersList = []) {
  const { account } = await invokeUserManagement('current');
  return normalizeUserAccount(account, centersList);
}

export async function getCurrentMobileAccount() {
  const { account } = await invokeUserManagement('mobile-current');
  const normalizedAccount = normalizeUserAccount(account);
  if (!normalizedAccount) {
    throw new Error('No matching User Management account was found.');
  }
  return normalizedAccount;
}

export async function createUserAccount(userData, centersList = []) {
  const result = await invokeUserManagement('create', {
    user: {
      name: userData.name,
      email: userData.email,
      password: userData.password,
      role: userData.role,
      assignedCenterId: resolveCenterId(userData, centersList),
      status: userData.status || 'Active',
    },
  });
  publishAdminAccountUpdated();
  return normalizeUserAccount(result.user, centersList);
}

export async function updateUserAccount(id, userData, centersList = []) {
  const result = await invokeUserManagement('update', {
    id,
    user: {
      name: userData.name,
      email: userData.email,
      role: userData.role,
      assignedCenterId: resolveCenterId(userData, centersList),
      status: userData.status || 'Active',
    },
  });
  publishAdminAccountUpdated();
  return normalizeUserAccount(result.user, centersList);
}

export async function updateUserPassword(id, password) {
  await invokeUserManagement('set-password', { id, password });
}

export async function deleteUserAccount(id) {
  await invokeUserManagement('delete', { id });
  publishAdminAccountUpdated();
}
