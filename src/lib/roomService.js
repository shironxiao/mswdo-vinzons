import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase, supabaseProjectStorageKey } from './supabase.js';

const LOCAL_STORAGE_KEY = supabaseProjectStorageKey('vinzons_cached_rooms');
const ROOM_CACHE_TTL_MS = 30_000;
let roomsCache = { rooms: null, updatedAt: 0 };

/**
 * Normalizes a raw Supabase room row with center display name
 */
export function normalizeRoom(row, centersList = []) {
  if (!row) return null;

  let centerName = row.center?.name || 'Unassigned Center';
  if (row.center_id && Array.isArray(centersList) && centersList.length > 0) {
    const match = centersList.find((c) => c.id === row.center_id);
    if (match) {
      centerName = match.displayName || match.name || centerName;
    }
  } else if (row.center?.location) {
    const snippet = row.center.location
      .split(',')[0]
      .replace(/^Purok\s*\d+/i, '')
      .replace(/^Brgy\.?\s*/i, '')
      .trim();
    if (snippet) {
      centerName = `${row.center.name} (${snippet})`;
    }
  }

  const centerCode = (row.center?.name || 'ROOM')
    .replace(/[^a-zA-Z]/g, '')
    .slice(0, 4)
    .toUpperCase();

  const roomClean = (row.room_name || 'Room 1').replace(/\s+/g, '');

  return {
    id: row.id,
    code: `${centerCode}-${roomClean}`,
    centerId: row.center_id,
    center: centerName,
    roomName: row.room_name,
    capacity: row.capacity_individuals || 30,
    createdAt: row.created_at,
  };
}

/**
 * Hook to consume live rooms with Supabase realtime updates and offline cache
 */
export function useRooms(centersList = [], { pollingIntervalMs = 30000 } = {}) {
  const [rooms, setRooms] = useState(() => {
    if (roomsCache.rooms) return roomsCache.rooms;
    try {
      const cached = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });

  const [loading, setLoading] = useState(true);
  const requestId = useRef(0);

  const fetchRooms = useCallback(async (force = false) => {
    const currentRequest = ++requestId.current;
    if (
      !force &&
      roomsCache.rooms &&
      Date.now() - roomsCache.updatedAt < ROOM_CACHE_TTL_MS
    ) {
      setRooms(roomsCache.rooms);
      setLoading(false);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('rooms')
        .select(`
          id,
          center_id,
          room_name,
          capacity_individuals,
          created_at,
          center:evacuation_centers ( id, name, location )
        `)
        .order('room_name', { ascending: true });

      if (error) throw error;

      if (currentRequest !== requestId.current) return;
      const normalized = (data || []).map((r) => normalizeRoom(r, centersList));
      roomsCache = { rooms: normalized, updatedAt: Date.now() };
      setRooms(normalized);
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(normalized));
      } catch {
        // ignore
      }
    } catch (err) {
      if (currentRequest === requestId.current) {
        console.warn('Could not fetch rooms from Supabase, using cache/fallback:', err);
      }
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [centersList]);

  useEffect(() => {
    const initialFetch = window.setTimeout(fetchRooms, 0);
    let refreshTimeout;
    const scheduleRefresh = () => {
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      refreshTimeout = window.setTimeout(() => fetchRooms(true), 250);
    };

    const channel = supabase
      .channel('rooms-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms' }, scheduleRefresh)
      .subscribe();

    const refreshWhenOnline = () => scheduleRefresh();
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') scheduleRefresh();
    };
    const refreshInterval = pollingIntervalMs > 0
      ? window.setInterval(() => {
        if (document.visibilityState === 'visible' && navigator.onLine) scheduleRefresh();
      }, pollingIntervalMs)
      : null;

    window.addEventListener('online', refreshWhenOnline);
    window.addEventListener('focus', refreshWhenOnline);
    window.addEventListener('pageshow', refreshWhenOnline);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      window.clearInterval(refreshInterval);
      window.removeEventListener('online', refreshWhenOnline);
      window.removeEventListener('focus', refreshWhenOnline);
      window.removeEventListener('pageshow', refreshWhenOnline);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      supabase.removeChannel(channel);
    };
  }, [fetchRooms, pollingIntervalMs]);

  const refreshRooms = useCallback(() => fetchRooms(true), [fetchRooms]);
  return { rooms, setRooms, loading, refresh: refreshRooms };
}

/**
 * Add a new room in Supabase
 */
export async function createRoom(roomData, centersList = []) {
  let centerId = roomData.centerId;
  if (!centerId && roomData.center) {
    const found = centersList.find(
      (c) =>
        c.id === roomData.center ||
        c.displayName === roomData.center ||
        c.name === roomData.center
    );
    if (found) centerId = found.id;
  }

  if (!centerId && centersList.length > 0) {
    centerId = centersList[0].id;
  }

  const { data, error } = await supabase
    .from('rooms')
    .insert({
      center_id: centerId,
      room_name: roomData.roomName || roomData.name || 'Room 1',
      capacity_individuals: Number(roomData.capacity) || 30,
    })
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function updateRoomCapacity(roomId, capacity) {
  const { error } = await supabase
    .from('rooms')
    .update({ capacity_individuals: Number(capacity) })
    .eq('id', roomId);

  if (error) throw error;
}

/**
 * Delete a room from Supabase by its database row ID.
 * Also updates the parent center's total_rooms and capacity.
 */
export async function deleteRoom(roomId, { centerId, roomCapacity } = {}) {
  const { error } = await supabase.from('rooms').delete().eq('id', roomId);
  if (error) throw error;

  // Best-effort: decrement center totals
  if (centerId) {
    try {
      const { data: center } = await supabase
        .from('evacuation_centers')
        .select('total_rooms, capacity')
        .eq('id', centerId)
        .single();
      if (center) {
        await supabase
          .from('evacuation_centers')
          .update({
            total_rooms: Math.max(0, (center.total_rooms || 1) - 1),
            capacity: Math.max(0, (center.capacity || 0) - (Number(roomCapacity) || 0)),
          })
          .eq('id', centerId);
      }
    } catch (updateErr) {
      console.warn('Could not update center totals after room deletion:', updateErr);
    }
  }
}
