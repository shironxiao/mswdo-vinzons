import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase, supabaseProjectStorageKey } from './supabase.js';
import { db, isOnline, queuePendingMutation } from './offlineDb.js';

const LOCAL_STORAGE_KEY = supabaseProjectStorageKey('vinzons_cached_monitoring_logs');
const MONITORING_CACHE_TTL_MS = 30_000;
const monitoringLogsCache = new Map();
const MONITORING_LOG_SUMMARY_SELECT = `
  id,
  household_id,
  center_id,
  room_id,
  checked_by,
  household_status,
  total_members,
  present_count,
  absent_count,
  late_count,
  created_at,
  household:households ( id, head_name, household_code ),
  center:evacuation_centers ( id, name, location ),
  room:rooms ( id, room_name )
`;
const MONITORING_LOG_DETAILS_SELECT = `
  id,
  household_id,
  center_id,
  room_id,
  monitoring_interval,
  checked_by,
  checked_by_user_id,
  household_status,
  members_attendance,
  total_members,
  present_count,
  absent_count,
  late_count,
  remarks,
  created_at,
  household:households ( id, head_name, household_code ),
  center:evacuation_centers ( id, name, location ),
  room:rooms ( id, room_name )
`;

export function notifyMonitoringLogsChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('vinzons-monitoring-logs-updated'));
  }
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('vinzons-monitoring-logs');
    channel.postMessage({ type: 'updated' });
    channel.close();
  }
}

function isAuthorizationError(error) {
  return (
    error?.code === '42501' ||
    error?.status === 401 ||
    error?.status === 403 ||
    /row-level security|permission denied|not authorized/i.test(error?.message || '')
  );
}

function isNetworkError(error) {
  if (!isOnline()) return true;
  if (error?.status === 0) return true;
  return (
    error instanceof TypeError &&
    /failed to fetch|network|load failed/i.test(error.message || '')
  );
}

function readMonitoringLogsCache(cacheKey) {
  const cached = monitoringLogsCache.get(cacheKey);
  if (cached) return cached;

  try {
    const stored = localStorage.getItem(cacheKey);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) return { logs: parsed, updatedAt: 0 };
    }
  } catch {
    // Ignore unavailable or malformed browser cache.
  }
  return null;
}

/**
 * Normalizes raw Supabase monitoring_logs row
 */
export function normalizeMonitoringLog(row, centersList = []) {
  if (!row) return null;

  let centerName = row.center?.name || 'Unassigned Center';
  if (row.center_id && Array.isArray(centersList) && centersList.length > 0) {
    const match = centersList.find((c) => c.id === row.center_id);
    if (match) {
      centerName = match.displayName || match.name || centerName;
    }
  }

  const roomName = row.room?.room_name || 'Unassigned';
  const headName = row.household?.head_name || 'Household';

  return {
    id: row.id,
    householdId: row.household_id,
    householdCode: row.household?.household_code || 'HH',
    headName,
    centerId: row.center_id,
    center: centerName,
    roomId: row.room_id,
    room: roomName,
    monitoringInterval: row.monitoring_interval || 'Every 2-3 hours',
    checkedBy: row.checked_by || null,
    checkedByUserId: row.checked_by_user_id || null,
    householdStatus: row.household_status || 'Present',
    membersAttendance: Array.isArray(row.members_attendance) ? row.members_attendance : [],
    totalMembers: Number(row.total_members) || 1,
    presentCount: Number(row.present_count) || 0,
    absentCount: Number(row.absent_count) || 0,
    lateCount: Number(row.late_count) || 0,
    remarks: row.remarks || '',
    createdAt: row.created_at,
  };
}

function normalizeCachedMonitoringLog(record, centersList = []) {
  const row = record?.raw || record;
  return row?.household_id
    ? normalizeMonitoringLog(row, centersList)
    : row;
}

export async function fetchHouseholdMonitoringLogSummaries(
  householdId,
  { startAt = null, endAt = null, centersList = [] } = {}
) {
  if (!householdId) return [];

  if (!isOnline()) {
    const cachedRows = await db.monitoring_logs.where('householdId').equals(householdId).toArray();
    return cachedRows
      .map((item) => normalizeCachedMonitoringLog(item, centersList))
      .filter(Boolean)
      .filter((log) => {
        const time = Date.parse(log.createdAt || '');
        return (!startAt || time >= Date.parse(startAt)) &&
          (!endAt || time <= Date.parse(endAt));
      })
      .sort((left, right) => Date.parse(right.createdAt || '') - Date.parse(left.createdAt || ''));
  }

  const PAGE_SIZE = 100;
  const rows = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let query = supabase
      .from('monitoring_logs')
      .select(MONITORING_LOG_SUMMARY_SELECT)
      .eq('household_id', householdId);
    if (startAt) query = query.gte('created_at', startAt);
    if (endAt) query = query.lte('created_at', endAt);

    const { data, error } = await query
      .order('created_at', { ascending: false })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;

    const batch = data || [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }

  return rows.map((row) => normalizeMonitoringLog(row, centersList));
}

export async function fetchMonitoringLogDetails(logId, centersList = []) {
  if (!logId) return null;

  if (!isOnline()) {
    const cached = await db.monitoring_logs.get(logId);
    if (cached) return normalizeCachedMonitoringLog(cached, centersList);
    throw new Error('This monitoring log detail is not available offline on this device.');
  }

  const { data, error } = await supabase
    .from('monitoring_logs')
    .select(MONITORING_LOG_DETAILS_SELECT)
    .eq('id', logId)
    .single();

  if (error) {
    if (isNetworkError(error)) {
      const cached = await db.monitoring_logs.get(logId);
      if (cached) return normalizeCachedMonitoringLog(cached, centersList);
    }
    throw error;
  }

  const normalized = normalizeMonitoringLog(data, centersList);
  try {
    await db.monitoring_logs.put({
      id: normalized.id,
      householdId: normalized.householdId,
      centerId: normalized.centerId,
      roomId: normalized.roomId,
      createdAt: normalized.createdAt,
      raw: normalized,
    });
  } catch (cacheError) {
    console.warn('Could not cache monitoring log details:', cacheError);
  }
  return normalized;
}

/**
 * Hook to consume live monitoring logs with Supabase realtime updates and offline cache
 */
export function useMonitoringLogs(
  centersList = [],
  centerId = null,
  centerIds = null,
  { pollingIntervalMs = 30000, includeDetails = true } = {}
) {
  const scopedCenterIds = useMemo(
    () => Array.isArray(centerIds) ? [...new Set(centerIds.filter(Boolean))].sort() : null,
    [centerIds]
  );
  const centerIdsKey = scopedCenterIds ? scopedCenterIds.join('|') : null;
  const scopedCacheKey = centerId
    ? `${LOCAL_STORAGE_KEY}:${centerId}`
    : scopedCenterIds
      ? `${LOCAL_STORAGE_KEY}:centers:${centerIdsKey || 'none'}`
      : LOCAL_STORAGE_KEY;
  const cacheKey = includeDetails ? scopedCacheKey : `${scopedCacheKey}:summary`;
  const cachedLogsForKey = useMemo(() => readMonitoringLogsCache(cacheKey), [cacheKey]);
  const [logState, setLogState] = useState(() => ({
    cacheKey,
    logs: cachedLogsForKey?.logs || [],
  }));
  const logs = logState.cacheKey === cacheKey
    ? logState.logs
    : cachedLogsForKey?.logs || [];
  const [loadingState, setLoadingState] = useState(() => ({
    cacheKey,
    loading: !cachedLogsForKey?.logs,
  }));
  const loading = loadingState.cacheKey === cacheKey
    ? loadingState.loading
    : !cachedLogsForKey?.logs;
  const requestId = useRef(0);

  // Instantly load from Dexie for offline & instant render
  useEffect(() => {
    let isMounted = true;
    (async () => {
      try {
        const offlineList = centerId
          ? await db.monitoring_logs.where('centerId').equals(centerId).toArray()
          : await db.monitoring_logs.toArray();
        if (offlineList.length > 0 && isMounted) {
          const formatted = offlineList.map((item) => {
            const log = normalizeCachedMonitoringLog(item, centersList) || item;
            return includeDetails ? log : { ...log, membersAttendance: [], remarks: '' };
          });
          setLogState((prev) => ({ ...prev, logs: formatted }));
          setLoadingState((prev) => ({ ...prev, loading: false }));
        }
      } catch (cacheError) {
        console.warn('Could not load cached monitoring logs from Dexie:', cacheError);
      }
    })();
    return () => { isMounted = false; };
  }, [centerId, includeDetails]);

  const fetchLogs = useCallback(async (force = false) => {
    const currentRequest = ++requestId.current;
    const cached = readMonitoringLogsCache(cacheKey);
    if (
      !force &&
      cached?.updatedAt &&
      Date.now() - cached.updatedAt < MONITORING_CACHE_TTL_MS
    ) {
      setLogState({ cacheKey, logs: cached.logs });
      setLoadingState({ cacheKey, loading: false });
      return;
    }

    try {
      if (scopedCenterIds && scopedCenterIds.length === 0) {
        if (currentRequest === requestId.current) {
          setLogState({ cacheKey, logs: [] });
          monitoringLogsCache.set(cacheKey, { logs: [], updatedAt: Date.now() });
        }
        return;
      }

      const PAGE_SIZE = 300;
      const allRows = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        if (currentRequest !== requestId.current) return;
        let logsQuery = supabase
          .from('monitoring_logs')
          .select(includeDetails ? MONITORING_LOG_DETAILS_SELECT : MONITORING_LOG_SUMMARY_SELECT);
        if (centerId) logsQuery = logsQuery.eq('center_id', centerId);
        else if (scopedCenterIds) logsQuery = logsQuery.in('center_id', scopedCenterIds);
        const { data, error } = await logsQuery
          .order('created_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);

        if (error) throw error;
        const batch = data || [];
        allRows.push(...batch);
        if (!cached?.logs?.length) {
          setLogState({
            cacheKey,
            logs: allRows.map((row) => normalizeMonitoringLog(row, centersList)),
          });
        }
        if (batch.length < PAGE_SIZE) break;
      }

      if (currentRequest !== requestId.current) return;
      const normalized = allRows.map((r) => normalizeMonitoringLog(r, centersList));
      setLogState({ cacheKey, logs: normalized });
      monitoringLogsCache.set(cacheKey, { logs: normalized, updatedAt: Date.now() });
      try {
        localStorage.setItem(cacheKey, JSON.stringify(normalized));
      } catch {
        // ignore
      }

      if (includeDetails) {
        try {
          const dexieRows = normalized.map((log) => ({
            id: log.id,
            householdId: log.householdId,
            centerId: log.centerId,
            roomId: log.roomId,
            createdAt: log.createdAt,
            raw: log,
          }));
          db.monitoring_logs.bulkPut(dexieRows).catch((cacheError) => {
            console.warn('Could not cache monitoring logs for offline use:', cacheError);
          });
        } catch (cacheError) {
          console.warn('Could not cache monitoring logs for offline use:', cacheError);
        }
      }
    } catch (err) {
      if (currentRequest === requestId.current) {
        console.warn('Could not fetch monitoring_logs from Supabase, using cache/fallback:', err);
      }
    } finally {
      if (currentRequest === requestId.current) {
        setLoadingState({ cacheKey, loading: false });
      }
    }
  }, [cacheKey, centerId, centersList, includeDetails, scopedCenterIds]);

  useEffect(() => {
    const initialFetch = window.setTimeout(fetchLogs, 0);
    let refreshTimeout;
    const scheduleRefresh = (force = true) => {
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      refreshTimeout = window.setTimeout(() => fetchLogs(force), 250);
    };

    const logChangeConfig = {
      event: '*',
      schema: 'public',
      table: 'monitoring_logs',
    };
    if (centerId) logChangeConfig.filter = `center_id=eq.${centerId}`;

    const channel = supabase.channel('monitoring-logs-live');
    if (centerId) {
      logChangeConfig.filter = `center_id=eq.${centerId}`;
      channel.on('postgres_changes', logChangeConfig, () => scheduleRefresh(true));
    } else if (scopedCenterIds) {
      const subscriptionCenterIds = centerIdsKey ? centerIdsKey.split('|') : [];
      subscriptionCenterIds.forEach((id) => {
        channel.on('postgres_changes', { ...logChangeConfig, filter: `center_id=eq.${id}` }, () => scheduleRefresh(true));
      });
    } else {
      channel.on('postgres_changes', logChangeConfig, () => scheduleRefresh(true));
    }
    channel.subscribe();
    const crossTabChannel = typeof BroadcastChannel === 'undefined'
      ? null
      : new BroadcastChannel('vinzons-monitoring-logs');
    const refreshFromOtherTab = () => scheduleRefresh(true);
    crossTabChannel?.addEventListener('message', refreshFromOtherTab);

    const refreshWhenOnline = () => scheduleRefresh(true);
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') scheduleRefresh(true);
    };
    const refreshInterval = pollingIntervalMs > 0
      ? window.setInterval(() => {
        if (document.visibilityState === 'visible' && navigator.onLine) scheduleRefresh(true);
      }, pollingIntervalMs)
      : null;

    window.addEventListener('online', refreshWhenOnline);
    window.addEventListener('focus', refreshWhenOnline);
    window.addEventListener('pageshow', refreshWhenOnline);
    window.addEventListener('vinzons-monitoring-logs-updated', refreshFromOtherTab);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      window.clearInterval(refreshInterval);
      window.removeEventListener('online', refreshWhenOnline);
      window.removeEventListener('focus', refreshWhenOnline);
      window.removeEventListener('pageshow', refreshWhenOnline);
      window.removeEventListener('vinzons-monitoring-logs-updated', refreshFromOtherTab);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      crossTabChannel?.removeEventListener('message', refreshFromOtherTab);
      crossTabChannel?.close();
      supabase.removeChannel(channel);
    };
  }, [fetchLogs, cacheKey, centerId, centerIdsKey, scopedCenterIds, pollingIntervalMs]);

  const setLogs = useCallback((nextLogs) => {
    setLogState((previous) => {
      const currentLogs = previous.cacheKey === cacheKey
        ? previous.logs
        : cachedLogsForKey?.logs || [];
      return {
        cacheKey,
        logs: typeof nextLogs === 'function' ? nextLogs(currentLogs) : nextLogs,
      };
    });
  }, [cacheKey, cachedLogsForKey]);
  const refreshLogs = useCallback(() => fetchLogs(true), [fetchLogs]);
  const scopedLogs = centerId
    ? logs.filter((log) => log.centerId === centerId)
    : scopedCenterIds
      ? logs.filter((log) => scopedCenterIds.includes(log.centerId))
      : logs;
  return { logs: scopedLogs, setLogs, loading, refresh: refreshLogs };
}

/**
 * Insert a new 2-3 hour monitoring verification round into Supabase or local offline queue
 */
export async function recordMonitoringLog(logData) {
  const tempId = `temp-mon-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const localLog = {
    id: tempId,
    householdId: logData.householdId,
    centerId: logData.centerId,
    roomId: logData.roomId || null,
    monitoringInterval: logData.monitoringInterval || 'Every 2-3 hours',
    checkedBy: logData.checkedBy || 'MSWDO Personnel',
    checkedByUserId: logData.checkedByUserId || null,
    householdStatus: logData.householdStatus || 'Present',
    membersAttendance: logData.membersAttendance || [],
    totalMembers: Number(logData.totalMembers) || 1,
    presentCount: Number(logData.presentCount) || 0,
    absentCount: Number(logData.absentCount) || 0,
    lateCount: Number(logData.lateCount) || 0,
    remarks: logData.remarks || null,
    createdAt: new Date().toISOString(),
    isOffline: true,
  };

  // 1. Immediately store in Dexie for zero latency UI update
  try {
    await db.monitoring_logs.put({
      id: tempId,
      householdId: localLog.householdId,
      centerId: localLog.centerId,
      roomId: localLog.roomId,
      createdAt: localLog.createdAt,
      raw: localLog,
    });
  } catch (e) {
    console.warn('Could not save local monitoring log to Dexie:', e);
  }

  // 2. If offline, queue mutation
  if (!isOnline()) {
    await queuePendingMutation('LOG_MONITORING', 'monitoring_logs', { logData, tempId });
    notifyMonitoringLogsChanged();
    return localLog;
  }

  // 3. Online with fallback
  try {
    const { data, error } = await supabase
      .from('monitoring_logs')
      .insert({
        household_id: logData.householdId,
        center_id: logData.centerId,
        room_id: logData.roomId || null,
        monitoring_interval: logData.monitoringInterval || 'Every 2-3 hours',
        checked_by: logData.checkedBy || 'MSWDO Personnel',
        checked_by_user_id: logData.checkedByUserId || null,
        household_status: logData.householdStatus || 'Present',
        members_attendance: logData.membersAttendance || [],
        total_members: Number(logData.totalMembers) || 1,
        present_count: Number(logData.presentCount) || 0,
        absent_count: Number(logData.absentCount) || 0,
        late_count: Number(logData.lateCount) || 0,
        remarks: logData.remarks || null,
      })
      .select()
      .single();

    if (error) throw error;

    // Replace temp record in Dexie with confirmed cloud record
    try {
      await db.monitoring_logs.delete(tempId);
      await db.monitoring_logs.put({
        id: data.id,
        householdId: data.household_id,
        centerId: data.center_id,
        roomId: data.room_id,
        createdAt: data.created_at,
        raw: data,
      });
    } catch (cacheError) {
      console.warn('Could not update local cache after recording monitoring log:', cacheError);
    }

    notifyMonitoringLogsChanged();
    return data;
  } catch (err) {
    if (!isAuthorizationError(err) && isNetworkError(err)) {
      console.warn('Network error while saving monitoring log; queueing for offline sync:', err);
      await queuePendingMutation('LOG_MONITORING', 'monitoring_logs', { logData, tempId });
      notifyMonitoringLogsChanged();
      return localLog;
    }

    try {
      await db.monitoring_logs.delete(tempId);
    } catch (cleanupError) {
      console.error('Could not remove the failed local monitoring log:', cleanupError);
    }
    notifyMonitoringLogsChanged();
    throw err;
  }
}
