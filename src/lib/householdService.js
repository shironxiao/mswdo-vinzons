import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from './supabase.js';
import { db, getPendingMutations, isOnline, queuePendingMutation } from './offlineDb.js';


const HOUSEHOLDS_CHANGED_EVENT = 'vinzons-households-changed';
export const HOUSEHOLD_MEMBER_ROOMS_CHANGED_EVENT = 'vinzons-household-member-rooms-changed';
export const RELIEF_HISTORY_CHANGED_EVENT = 'vinzons-relief-history-updated';
const ADMIN_DATA_CACHE_TTL_MS = 30_000;
const householdRowsCache = new Map();
const roomPlacementsCache = new Map();
const householdSyncChannel = typeof BroadcastChannel === 'undefined'
  ? null
  : new BroadcastChannel('vinzons-households');

function isAssignedToRoom(centerId, roomId) {
  return Boolean(centerId && roomId);
}

function isNetworkFailure(error) {
  const message = String(error?.message || '').toLowerCase();
  return !isOnline() ||
    error?.status === 0 ||
    error?.name === 'TypeError' ||
    /failed to fetch|network|timeout|connection lost/.test(message);
}

function notifyHouseholdChanges({ refreshCurrentTab = true } = {}) {
  householdRowsCache.clear();
  roomPlacementsCache.clear();
  if (refreshCurrentTab && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(HOUSEHOLDS_CHANGED_EVENT));
  }
  try {
    householdSyncChannel?.postMessage({ type: 'updated' });
  } catch (error) {
    console.warn('Could not notify other tabs that households changed:', error);
  }
}

function notifyHouseholdMemberRoomsChanged(householdId, assignments) {
  notifyHouseholdChanges({ refreshCurrentTab: false });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(HOUSEHOLD_MEMBER_ROOMS_CHANGED_EVENT, {
      detail: { householdId, assignments },
    }));
  }
}

function notifyReliefHistoryChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(RELIEF_HISTORY_CHANGED_EVENT));
  }
}

function getMemberName(member) {
  return String(member?.name || member?.full_name || '').trim();
}

function getMemberNameKey(member) {
  return getMemberName(member).toLowerCase();
}

function householdHasHeadMember(household, members) {
  const headName = String(household?.name || household?.headName || household?.head_name || '').trim().toLowerCase();
  return members.some((member) =>
    member?.isHead ||
    member?.is_household_head ||
    String(member?.relationship || '').trim().toLowerCase() === 'head' ||
    String(member?.relationship_to_head || '').trim().toLowerCase() === 'head' ||
    (headName && getMemberName(member).toLowerCase() === headName)
  );
}

function mapMembersToRoom(members, roomId, roomName) {
  return Array.isArray(members)
    ? members.map((member) => ({ ...member, roomId: roomId || null, roomName: roomId ? roomName || null : null }))
    : members;
}

function updateCachedHouseholdMembers(household, assignments) {
  if (!household || !Array.isArray(household.members)) return household;
  const assignmentById = new Map(assignments.map((item) => [String(item.memberId), item]));
  return {
    ...household,
    members: household.members.map((member) => {
      const assignment = assignmentById.get(String(member.id));
      return assignment
        ? { ...member, roomId: assignment.roomId || null, roomName: assignment.roomName || null }
        : member;
    }),
  };
}

async function updateCachedMemberRooms(householdId, assignments) {
  const cachedHousehold = await db.households.get(householdId);
  if (cachedHousehold) {
    await db.households.put(updateCachedHouseholdMembers(cachedHousehold, assignments));
  }

  const detailEntry = await db.household_details.get(householdId);
  if (detailEntry?.data) {
    await db.household_details.put({
      ...detailEntry,
      data: updateCachedHouseholdMembers(detailEntry.data, assignments),
      updatedAt: Date.now(),
    });
  }
}

async function updateCachedAllMemberRooms(householdId, roomId, roomName) {
  const updateHousehold = (household) => ({
    ...household,
    members: mapMembersToRoom(household.members, roomId, roomName),
  });
  const cachedHousehold = await db.households.get(householdId);
  if (cachedHousehold) await db.households.put(updateHousehold(cachedHousehold));

  const detailEntry = await db.household_details.get(householdId);
  if (detailEntry?.data) {
    await db.household_details.put({
      ...detailEntry,
      data: updateHousehold(detailEntry.data),
      updatedAt: Date.now(),
    });
  }
}

async function writeMemberRoomAssignments(householdId, assignments) {
  const groupedAssignments = new Map();
  assignments.forEach((assignment) => {
    const key = assignment.roomId || '';
    const group = groupedAssignments.get(key) || { roomId: assignment.roomId || null, memberIds: [] };
    group.memberIds.push(assignment.memberId);
    groupedAssignments.set(key, group);
  });

  for (const { roomId, memberIds } of groupedAssignments.values()) {
    const { data, error } = await supabase
      .from('household_members')
      .update({ room_id: roomId })
      .eq('household_id', householdId)
      .in('id', memberIds)
      .select('id');
    if (error) {
      throw new Error(`Member room assignment update failed: ${error.message || 'Database update was denied.'}`);
    }
    if ((data || []).length !== memberIds.length) {
      throw new Error('One or more household members could not be updated. Refresh the household and try again.');
    }
  }
}

function normalizeMemberRoomAssignments(assignments) {
  if (!Array.isArray(assignments) || assignments.length === 0) {
    throw new Error('No household member room assignments were provided.');
  }
  if (assignments.some((item) => !item?.memberId)) {
    throw new Error('A household member is missing an ID. Apply the live member-room migration and refresh the household before saving.');
  }
  const uniqueIds = new Set(assignments.map((item) => String(item.memberId)));
  if (uniqueIds.size !== assignments.length) {
    throw new Error('Duplicate household member IDs were found. Refresh the household and try again.');
  }
  return assignments.map((item) => ({
    memberId: item.memberId,
    roomId: item.roomId || null,
    roomName: item.roomId ? item.roomName || null : null,
  }));
}

function getHouseholdMemberSources(formData) {
  const headName = String(formData.head || '').trim();
  const members = (Array.isArray(formData.members) ? formData.members : [])
    .filter((member) => member && getMemberName(member));
  const headSource = members.find((member) =>
    member.isHead ||
    String(member.relationship || member.relationship_to_head || '').trim().toLowerCase() === 'head' ||
    getMemberNameKey(member) === headName.toLowerCase()
  ) || {
    name: headName,
    age: formData.age,
    ageValue: formData.age,
    ageUnit: 'Years',
    sex: formData.sex,
    relationship: 'HEAD',
    occupation: formData.headOccupation,
    vulnerabilities: formData.vulnerabilities,
    isHead: true,
  };
  const otherMembers = members.filter((member) =>
    member !== headSource &&
    !member.isHead &&
    String(member.relationship || member.relationship_to_head || '').trim().toLowerCase() !== 'head' &&
    getMemberNameKey(member) !== headName.toLowerCase()
  );
  return { headSource: { ...headSource, name: headName || getMemberName(headSource), isHead: true }, otherMembers };
}

function householdMemberRow(householdId, member, { isHead = false, roomId } = {}) {
  const ageValue = Number(member.ageValue ?? member.age) || 0;
  const ageUnit = member.ageUnit || 'Years';
  return {
    household_id: householdId,
    full_name: getMemberName(member),
    age: ['month', 'day'].some((unit) => String(ageUnit).toLowerCase().startsWith(unit))
      ? 0
      : ageValue,
    age_value: ageValue,
    age_unit: ageUnit,
    sex: member.sex || (isHead ? 'Male' : 'Female'),
    relationship_to_head: isHead ? 'HEAD' : member.relationship || 'MEMBER',
    occupation: member.occupation || null,
    is_household_head: isHead,
    room_id: roomId === undefined ? member.roomId || null : roomId,
    vulnerabilities: Array.isArray(member.vulnerabilities) ? member.vulnerabilities : [],
  };
}

export function getHouseholdRoomMembers(
  household,
  roomId,
  roomName = null,
  fallbackRoomId = household?.roomId || null,
  fallbackRoomName = household?.room || null
) {
  if (!household) return [];
  const members = (Array.isArray(household.members) ? household.members : [])
    .map((member) => typeof member === 'string' ? { name: member } : ({
      ...member,
      roomId: member.roomId || member.room_id || member.room?.id || null,
      roomName: member.roomName ||
        member.room_name ||
        member.room?.room_name ||
        (typeof member.room === 'string' ? member.room : null),
      relationship: member.relationship || member.relationship_to_head,
      isHead: member.isHead || member.is_household_head,
    }))
    .filter((member) => getMemberName(member));
  const hasHead = householdHasHeadMember(household, members);
  if (!hasHead) {
    members.unshift({
      id: `${household.id || household.householdId || 'household'}-head`,
      name: household.name || household.headName || household.head_name || '',
      relationship: 'HEAD',
      isHead: true,
    });
  }

  const normalizeRoomName = (value) => String(value || '').trim().toLowerCase();
  return members.filter((member) => {
    const memberRoomId = member.roomId || fallbackRoomId;
    const memberRoomName = member.roomId ? member.roomName : fallbackRoomName;
    return Boolean(
      (roomId && memberRoomId === roomId) ||
      (roomName && normalizeRoomName(memberRoomName) === normalizeRoomName(roomName))
    );
  });
}

export function getHouseholdRoomOccupancy(
  household,
  roomId,
  roomName = null,
  fallbackRoomId = household?.roomId || null,
  fallbackRoomName = household?.room || null
) {
  return getHouseholdRoomMembers(
    household,
    roomId,
    roomName,
    fallbackRoomId,
    fallbackRoomName
  ).length;
}

export function getEventRoomPlacementsWithHouseholdFallback(
  placements = [],
  households = [],
  selectedEvent = null
) {
  const eventPlacements = placements.filter(
    (placement) => placement.event_id === selectedEvent?.id
  );
  if (selectedEvent?.status !== 'Active') return eventPlacements;

  const placedHouseholdIds = new Set(
    eventPlacements
      .filter((placement) => placement.status === 'Evacuated')
      .map((placement) => placement.household_id)
  );
  const directPlacements = households
    .filter((household) => {
      const householdStatus = String(household.evacueeStatus || '').trim().toLowerCase();
      const hasActiveHouseholdStatus = [
        'active',
        'present',
        'for follow-up',
        'transferred',
      ].includes(householdStatus);
      return (
        hasActiveHouseholdStatus &&
        household.centerId &&
        (
          (household.roomId && household.room && household.room.trim().toLowerCase() !== 'unassigned') ||
          household.hasAssignedMemberRoom ||
          household.members?.some((member) => member.roomId || member.room_id)
        ) &&
        !placedHouseholdIds.has(household.id)
      );
    })
    .map((household) => ({
      household_id: household.id,
      center_id: household.centerId,
      room_id: household.roomId || null,
      event_id: selectedEvent.id,
      status: 'Evacuated',
      check_in_at: household.createdAt,
      check_out_at: null,
    }));

  return [...eventPlacements, ...directPlacements];
}

export function getHouseholdRoomSummary(
  household,
  fallbackRoomId = household?.roomId || null,
  fallbackRoomName = household?.room || null
) {
  if (!household) {
    return { roomId: null, roomName: 'Unassigned', rooms: [], isMultiple: false };
  }

  const members = (Array.isArray(household.members) ? household.members : [])
    .map((member) => typeof member === 'string'
      ? { name: member }
      : {
          ...member,
          roomId: member.roomId || member.room_id || member.room?.id || null,
          roomName: member.roomName ||
            member.room_name ||
            member.room?.room_name ||
            (typeof member.room === 'string' ? member.room : null),
          relationship: member.relationship || member.relationship_to_head,
          isHead: member.isHead || member.is_household_head,
        })
    .filter((member) => getMemberName(member));

  if (!members.length) {
    members.push({
      name: household.name || household.headName || household.head_name || '',
      isHead: true,
    });
  } else if (!householdHasHeadMember(household, members)) {
    members.unshift({
      name: household.name || household.headName || household.head_name || '',
      relationship: 'HEAD',
      isHead: true,
    });
  }

  const resolveMemberRoom = (member) => {
    const roomId = member.roomId || fallbackRoomId || null;
    const roomName = member.roomId ? member.roomName : fallbackRoomName;
    return { roomId, roomName: roomName || null };
  };

  const headName = String(household.name || household.headName || household.head_name || '')
    .trim()
    .toLowerCase();
  const headMember = members.find((member) =>
    member.isHead ||
    member.is_household_head ||
    String(member.relationship || '').trim().toLowerCase() === 'head' ||
    String(member.relationship_to_head || '').trim().toLowerCase() === 'head'
  ) || members.find((member) =>
    headName && getMemberName(member).toLowerCase() === headName
  ) || members[0];

  const roomsByKey = new Map();
  members.forEach((member) => {
    const { roomId, roomName } = resolveMemberRoom(member);
    const key = roomId
      ? `id:${roomId}`
      : roomName
        ? `name:${String(roomName).trim().toLowerCase()}`
        : 'unassigned';
    const current = roomsByKey.get(key);
    if (!current || (!current.roomName && roomName)) {
      roomsByKey.set(key, { roomId, roomName: roomName || null });
    }
  });

  const rooms = [...roomsByKey.values()];
  const room = resolveMemberRoom(headMember) ||
    rooms[0] ||
    { roomId: fallbackRoomId || null, roomName: fallbackRoomName || null };
  return {
    roomId: room.roomId,
    roomName: room.roomName || 'Unassigned',
    rooms,
    isMultiple: rooms.length > 1,
  };
}

function getHouseholdStubCode(stubCode, householdCode, householdId) {
  if (stubCode) return stubCode;
  const codeSuffix = householdCode ? String(householdCode).replace(/^HH-/i, '') : '';
  if (codeSuffix) return `STB-${codeSuffix}`;
  if (!householdId) return '';
  return `STB-${String(householdId).replace(/-/g, '').toUpperCase()}`;
}

function generateReliefIssueCode() {
  const token = globalThis.crypto?.randomUUID?.().replace(/-/g, '') ||
    Math.random().toString(36).slice(2);
  return `RLF-${Date.now().toString(36).toUpperCase()}-${token.slice(0, 8).toUpperCase()}`;
}

function normalizeHouseholdMember(member) {
  const memberProfile = Array.isArray(member.profile) ? member.profile[0] : member.profile;
  return {
    id: member.id,
    name: member.full_name,
    age: member.age,
    ageValue: member.age_value !== null && member.age_value !== undefined ? member.age_value : member.age,
    ageUnit: member.age_unit || 'Years',
    sex: member.sex,
    relationship: member.relationship_to_head || 'MEMBER',
    category: member.category || null,
    occupation: member.occupation || '',
    isHead: Boolean(member.is_household_head),
    roomId: member.room_id || member.room?.id || null,
    roomName: member.room?.room_name || null,
    vulnerabilities: Array.isArray(member.vulnerabilities) ? member.vulnerabilities : [],
    monthlyIncome: memberProfile?.monthly_income ?? '',
    hasWorkedDole: memberProfile?.has_worked_dole ?? null,
    doleEmploymentYear: memberProfile?.dole_employment_year ?? '',
    hasReceivedGovernmentAssistance: memberProfile?.has_received_government_assistance ?? null,
    govAssistanceAvailed: Array.isArray(memberProfile?.gov_assistance_availed)
      ? memberProfile.gov_assistance_availed
      : [],
    governmentAssistanceYear: memberProfile?.government_assistance_year ?? '',
    hasReceivedReliefAssistance: memberProfile?.has_received_relief_assistance ?? null,
    otherIncomeSource: memberProfile?.other_income_source || '',
    floodDepthLevel: memberProfile?.flood_depth_level || '',
    characteristicsRemarks: memberProfile?.characteristics_remarks || '',
  };
}

/**
 * Normalizes raw Supabase joined records into the shape used across Mobile and Admin components
 */
export function normalizeHousehold(row, centersList = [], includeMemberDetails = true) {
  if (!row) return null;
  const profile = Array.isArray(row.profile) ? row.profile[0] : row.profile;

  // Resolve center display name
  let centerName = row.center?.name || 'Unassigned Center';
  if (row.center_id && Array.isArray(centersList) && centersList.length > 0) {
    const match = centersList.find((c) => c.id === row.center_id);
    if (match) {
      centerName = match.displayName || match.name || centerName;
    }
  } else if (row.center?.location) {
    const snippet = row.center.location.split(',')[0].replace(/^Purok\s*\d+/i, '').replace(/^Brgy\.?\s*/i, '').trim();
    if (snippet) {
      centerName = `${row.center.name} (${snippet})`;
    }
  }

  const roomName = row.room?.room_name || 'Unassigned';
  const centerId = row.center_id || row.center?.id || null;
  const roomId = row.room_id || row.room?.id || null;
  const memberRows = Array.isArray(row.members) ? row.members : [];
  const headNameClean = (row.head_name || '').trim().toLowerCase();
  const headIncludedInMembers = memberRows.some((member) =>
    member.is_household_head ||
    member.isHead ||
    (member.relationship_to_head && String(member.relationship_to_head).trim().toLowerCase() === 'head') ||
    (member.relationship && String(member.relationship).trim().toLowerCase() === 'head') ||
    ((member.full_name || member.name) && headNameClean &&
      String(member.full_name || member.name).trim().toLowerCase() === headNameClean)
  );
  const hasAssignedMemberRoom = memberRows.some((member) => member.room_id || member.roomId);
  const members = includeMemberDetails
    ? memberRows.map(normalizeHouseholdMember)
    : [];
  const storedStatus = String(row.evacuee_status || '').trim().toLowerCase();
  const evacueeStatus = storedStatus === 'returned home'
    ? 'Returned Home'
    : storedStatus === 'decamped'
      ? 'Decamped'
      : isAssignedToRoom(centerId, roomId) || (centerId && hasAssignedMemberRoom)
        ? 'Active'
        : 'Not Active';

  const familyCount = headIncludedInMembers
    ? Math.max(1, memberRows.length)
    : (memberRows.length > 0 ? 1 + memberRows.length : 1);

  return {
    id: row.id,
    householdCode: row.household_code || `HH-${String(row.id).slice(-4)}`,
    name: row.head_name,
    age: row.head_age,
    sex: row.head_sex,
    headOccupation: row.head_occupation || '',
    barangay: row.barangay || 'Unassigned',
    purok: row.purok || 'Unassigned',
    evacueeStatus,
    evacueeStatusRaw: row.evacuee_status || '',
    hasAssignedMemberRoom,
    vulnerabilities: Array.isArray(row.vulnerabilities) ? row.vulnerabilities : [],
    center: centerName,
    centerId,
    room: roomName,
    roomId,
    familyCount,
    members,
    monthlyIncome: profile?.monthly_income ?? 0,
    hasWorkedDole: profile?.has_worked_dole ?? null,
    doleEmploymentYear: profile?.dole_employment_year ?? '',
    hasReceivedGovernmentAssistance: profile?.has_received_government_assistance ?? null,
    govAssistanceAvailed: Array.isArray(profile?.gov_assistance_availed)
      ? profile.gov_assistance_availed
      : [],
    governmentAssistanceYear: profile?.government_assistance_year ?? '',
    hasReceivedReliefAssistance: profile?.has_received_relief_assistance ?? null,
    otherIncomeSource: profile?.other_income_source || '',
    floodDepthLevel: profile?.flood_depth_level || '',
    characteristicsRemarks: profile?.characteristics_remarks || '',
    stubCode: getHouseholdStubCode(row.stub_code, row.household_code, row.id),
    stubIssued: Boolean(row.stub_issued),
    stubIssuedAt: row.stub_issued_at || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

export const HOUSEHOLD_DETAIL_SELECT = `
  id,
  household_code,
  head_name,
  head_age,
  head_sex,
  head_occupation,
  barangay,
  purok,
  evacuee_status,
  vulnerabilities,
  center_id,
  room_id,
  stub_code,
  stub_issued,
  stub_issued_at,
  created_at,
  updated_at,
  center:evacuation_centers!households_center_id_fkey ( id, name, location ),
  room:rooms ( id, room_name ),
  profile:household_profiles ( monthly_income, has_worked_dole, dole_employment_year, has_received_government_assistance, gov_assistance_availed, government_assistance_year, has_received_relief_assistance, other_income_source, flood_depth_level, characteristics_remarks ),
  members:household_members ( id, full_name, age, age_value, age_unit, sex, category, relationship_to_head, occupation, is_household_head, room_id, room:rooms ( id, room_name ), vulnerabilities, profile:household_member_profiles ( monthly_income, has_worked_dole, dole_employment_year, has_received_government_assistance, gov_assistance_availed, government_assistance_year, has_received_relief_assistance, other_income_source, flood_depth_level, characteristics_remarks ) )
`;

export const HOUSEHOLD_SUMMARY_SELECT = `
  id,
  household_code,
  head_name,
  head_age,
  head_sex,
  head_occupation,
  barangay,
  purok,
  evacuee_status,
  vulnerabilities,
  center_id,
  room_id,
  stub_code,
  stub_issued,
  stub_issued_at,
  created_at,
  updated_at,
  center:evacuation_centers!households_center_id_fkey ( id, name, location ),
  room:rooms ( id, room_name ),
  profile:household_profiles ( gov_assistance_availed ),
  members:household_members ( id, full_name, age, age_value, age_unit, sex, category, relationship_to_head, is_household_head, room_id, room:rooms ( id, room_name ), vulnerabilities, profile:household_member_profiles ( gov_assistance_availed ) )
`;

export const HOUSEHOLD_LIST_SELECT = `
  id,
  household_code,
  head_name,
  head_age,
  head_sex,
  head_occupation,
  barangay,
  purok,
  evacuee_status,
  vulnerabilities,
  center_id,
  room_id,
  stub_code,
  stub_issued,
  stub_issued_at,
  created_at,
  updated_at,
  center:evacuation_centers!households_center_id_fkey ( id, name, location ),
  room:rooms ( id, room_name ),
  members:household_members ( id, is_household_head, room_id )
`;

export const HOUSEHOLD_ROOM_SELECT = `
  id,
  household_code,
  head_name,
  head_age,
  head_sex,
  head_occupation,
  barangay,
  purok,
  evacuee_status,
  vulnerabilities,
  center_id,
  room_id,
  stub_code,
  stub_issued,
  stub_issued_at,
  created_at,
  center:evacuation_centers!households_center_id_fkey ( id, name, location ),
  room:rooms ( id, room_name ),
  members:household_members ( id, full_name, relationship_to_head, is_household_head, room_id, room:rooms ( room_name ) )
`;

export const HOUSEHOLD_PLACEMENT_SELECT = `
  id,
  household_code,
  head_name,
  head_age,
  head_sex,
  head_occupation,
  barangay,
  purok,
  evacuee_status,
  vulnerabilities,
  center_id,
  room_id,
  stub_code,
  stub_issued,
  stub_issued_at,
  created_at,
  center:evacuation_centers!households_center_id_fkey ( id, name, location ),
  room:rooms ( id, room_name )
`;

export const HOUSEHOLD_REPORT_SELECT = `
  id,
  household_code,
  head_name,
  head_age,
  head_sex,
  head_occupation,
  barangay,
  purok,
  evacuee_status,
  vulnerabilities,
  center_id,
  room_id,
  stub_code,
  stub_issued,
  stub_issued_at,
  created_at,
  center:evacuation_centers!households_center_id_fkey ( id, name, location ),
  room:rooms ( id, room_name ),
  profile:household_profiles ( gov_assistance_availed ),
  members:household_members ( id, full_name, age, age_value, age_unit, sex, category, relationship_to_head, occupation, is_household_head, room_id, room:rooms ( id, room_name ), vulnerabilities, profile:household_member_profiles ( gov_assistance_availed ) )
`;

export const HOUSEHOLD_JOIN_SELECT = HOUSEHOLD_SUMMARY_SELECT;

/**
 * Fetches the complete profile and member tree for a single household on demand
 */
export async function fetchHouseholdDetails(id, centersList = []) {
  if (!id) return null;

  // 1. Check local offline cache first
  try {
    const cachedEntry = await db.household_details.get(id);
    if (cachedEntry?.data) {
      if (!isOnline() || Date.now() - (cachedEntry.updatedAt || 0) < 60_000) {
        return cachedEntry.data;
      }
    }
  } catch (err) {
    console.warn('Could not read cached household details from Dexie:', err);
  }

  // 2. Fetch from Supabase cloud
  try {
    const { data, error } = await supabase
      .from('households')
      .select(HOUSEHOLD_DETAIL_SELECT)
      .eq('id', id)
      .single();

    if (error || !data) throw error || new Error('Household details not found');
    const normalized = normalizeHousehold(data, centersList);

    // Save to local cache
    try {
      await db.household_details.put({ id, data: normalized, updatedAt: Date.now() });
    } catch {}

    return normalized;
  } catch (cloudErr) {
    // If network fails or offline, fall back to basic household from Dexie
    try {
      const basic = await db.households.get(id);
      if (basic) return basic;
    } catch {}
    throw cloudErr;
  }
}

export async function fetchHouseholdMembers(id) {
  if (!id) return [];

  const { data, error } = await supabase
    .from('household_members')
    .select(`
      id,
      full_name,
      age,
      age_value,
      age_unit,
      sex,
      relationship_to_head,
      occupation,
      is_household_head,
      room_id,
      room:rooms ( id, room_name ),
      vulnerabilities,
      profile:household_member_profiles (
        monthly_income,
        has_worked_dole,
        dole_employment_year,
        has_received_government_assistance,
        gov_assistance_availed,
        government_assistance_year,
        has_received_relief_assistance,
        other_income_source,
        flood_depth_level,
        characteristics_remarks
      )
    `)
    .eq('household_id', id);

  if (error) throw error;
  return (data || []).map(normalizeHouseholdMember);
}

export async function updateHouseholdMemberRoomAssignments(householdId, assignments) {
  if (!householdId) throw new Error('Household ID is required to save member room assignments.');
  const normalizedAssignments = normalizeMemberRoomAssignments(assignments);

  if (!isOnline()) {
    await updateCachedMemberRooms(householdId, normalizedAssignments);
    await queuePendingMutation('UPDATE_MEMBER_ROOMS', 'household_members', {
      householdId,
      assignments: normalizedAssignments,
    });
    notifyHouseholdMemberRoomsChanged(householdId, normalizedAssignments);
    return { success: true, isOffline: true };
  }

  try {
    await writeMemberRoomAssignments(householdId, normalizedAssignments);
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;

    await updateCachedMemberRooms(householdId, normalizedAssignments);
    await queuePendingMutation('UPDATE_MEMBER_ROOMS', 'household_members', {
      householdId,
      assignments: normalizedAssignments,
    });
    notifyHouseholdMemberRoomsChanged(householdId, normalizedAssignments);
    return { success: true, isOffline: true };
  }
  await updateCachedMemberRooms(householdId, normalizedAssignments);
  notifyHouseholdMemberRoomsChanged(householdId, normalizedAssignments);
  return { success: true };
}

export async function syncHouseholdMemberRoomAssignments(householdId, assignments) {
  if (!householdId) throw new Error('Household ID is required to sync member room assignments.');
  const normalizedAssignments = normalizeMemberRoomAssignments(assignments);
  await writeMemberRoomAssignments(householdId, normalizedAssignments);
  await updateCachedMemberRooms(householdId, normalizedAssignments);
  notifyHouseholdMemberRoomsChanged(householdId, normalizedAssignments);
}

export async function setAllHouseholdMemberRoomAssignments(
  householdId,
  roomId,
  roomName = null,
  { notify = true } = {}
) {
  if (!householdId) throw new Error('Household ID is required to update member room assignments.');
  const { data, error } = await supabase
    .from('household_members')
    .update({ room_id: roomId || null })
    .eq('household_id', householdId)
    .select('id');
  if (error) throw error;
  if (!data?.length) {
    throw new Error('No household member records were found. Apply the live member-room migration and refresh the household.');
  }
  await updateCachedAllMemberRooms(householdId, roomId || null, roomName);
  if (notify) notifyHouseholdChanges();
}

export const VINZONS_BARANGAYS = [
  'Aguit-it',
  'Banocboc',
  'Barangay I (Poblacion)',
  'Barangay II (Poblacion)',
  'Barangay III (Poblacion)',
  'Cagbalogo',
  'Calangcawan Norte',
  'Calangcawan Sur',
  'Guinacutan',
  'Mangcawayan',
  'Mangcayo',
  'Manlucugan',
  'Matango',
  'Napilihan',
  'Pinagtigasan',
  'Sabang',
  'Santo Domingo',
  'Singi',
  'Sula',
];

export async function fetchHouseholdBarangays() {
  const barangays = new Map();
  const batchSize = 1000;
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from('households')
      .select('barangay')
      .not('barangay', 'is', null)
      .order('barangay', { ascending: true })
      .range(from, from + batchSize - 1);

    if (error) throw error;

    (data || []).forEach((row) => {
      const barangay = String(row.barangay || '').trim();
      if (barangay && !barangays.has(barangay.toLowerCase())) {
        barangays.set(barangay.toLowerCase(), barangay);
      }
    });

    if (!data || data.length < batchSize) break;
    from += batchSize;
  }

  return Array.from(barangays.values()).sort((a, b) => a.localeCompare(b));
}

export async function fetchHouseholdPuroks(barangay) {
  const cleanBarangay = String(barangay || '').trim();
  if (!cleanBarangay) return [];

  const puroks = new Map();
  const batchSize = 1000;
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from('households')
      .select('purok')
      .eq('barangay', cleanBarangay)
      .not('purok', 'is', null)
      .order('purok', { ascending: true })
      .range(from, from + batchSize - 1);

    if (error) throw error;

    (data || []).forEach((row) => {
      const purok = String(row.purok || '').trim();
      if (purok && !puroks.has(purok.toLowerCase())) {
        puroks.set(purok.toLowerCase(), purok);
      }
    });

    if (!data || data.length < batchSize) break;
    from += batchSize;
  }

  return Array.from(puroks.values()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function getAssignedLocationsFilter(assignedLocations) {
  const locations = assignedLocations
    .filter((location) => location?.barangay && location?.purok)
    .map((location) => ({
      barangay: String(location.barangay).trim(),
      purok: String(location.purok).trim(),
    }));
  const quoteFilterValue = (value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return locations.map(({ barangay, purok }) => (
    purok.toLowerCase() === 'all'
      ? `barangay.eq.${quoteFilterValue(barangay)}`
      : `and(barangay.eq.${quoteFilterValue(barangay)},purok.eq.${quoteFilterValue(purok)})`
  )).join(',');
}

/**
 * Server-side paginated & filtered households query
 */
export async function fetchPaginatedHouseholds({
  page = 1,
  pageSize = 25,
  search = '',
  barangay = '',
  purok = '',
  centerId = '',
  assignedLocations = null,
  stationCenterId = '',
  roomId = '',
  evacueeStatus = '',
  stubStatus = 'All',
  centersList = [],
}) {
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let query = supabase
    .from('households')
    .select(HOUSEHOLD_SUMMARY_SELECT, { count: 'exact' });

  if (Array.isArray(assignedLocations)) {
    const assignedLocationsFilter = getAssignedLocationsFilter(assignedLocations);
    if (!assignedLocationsFilter && !stationCenterId) {
      return { data: [], totalCount: 0, page, pageSize, totalPages: 1 };
    }
    if (assignedLocationsFilter && stationCenterId) {
      query = query.or(`center_id.eq.${stationCenterId},${assignedLocationsFilter}`);
    } else if (assignedLocationsFilter) {
      query = query.or(assignedLocationsFilter);
    } else if (stationCenterId) {
      query = query.eq('center_id', stationCenterId);
    }
  }

  const trimmed = search?.trim();
  if (trimmed) {
    const clean = trimmed.replace(/[,()]/g, ' ').trim();
    query = query.or(`head_name.ilike.%${clean}%,household_code.ilike.%${clean}%,barangay.ilike.%${clean}%,purok.ilike.%${clean}%,stub_code.ilike.%${clean}%`);
  }

  if (barangay && barangay !== 'All' && barangay !== 'All Barangays') {
    query = query.eq('barangay', barangay);
  }
  if (purok && purok !== 'All' && purok !== 'All Puroks') {
    query = query.eq('purok', purok);
  }
  if (centerId && centerId !== 'All Centers' && centerId !== 'All') {
    query = query.eq('center_id', centerId);
  }
  if (roomId && roomId !== 'All Rooms' && roomId !== 'All') {
    query = query.eq('room_id', roomId);
  }
  if (evacueeStatus === 'Active') {
    query = query
      .eq('evacuee_status', 'Active')
      .not('center_id', 'is', null)
      .not('room_id', 'is', null);
  } else if (evacueeStatus === 'Needs Room') {
    if (stationCenterId) {
      query = query
        .eq('center_id', stationCenterId)
        .is('room_id', null)
        .not('evacuee_status', 'in', '("Decamped","Returned Home")');
    } else {
      query = query
        .not('center_id', 'is', null)
        .is('room_id', null)
        .not('evacuee_status', 'in', '("Decamped","Returned Home")');
    }
  } else if (evacueeStatus === 'Not Active') {
    query = query.or('evacuee_status.neq.Active,room_id.is.null,center_id.is.null');
  }
  if (stubStatus === 'Issued') {
    query = query.eq('stub_issued', true);
  } else if (stubStatus === 'Not Issued') {
    query = query.eq('stub_issued', false);
  }

  query = query
    .order('head_name', { ascending: true })
    .order('id', { ascending: true })
    .range(from, to);

  const { data, count, error } = await query;
  if (error) throw error;

  const normalized = (data || [])
    .map((row) => normalizeHousehold(row, centersList))
    .filter(Boolean);

  return {
    data: normalized,
    totalCount: count ?? 0,
    page,
    pageSize,
    totalPages: Math.ceil((count ?? 0) / pageSize) || 1,
  };
}

function isAllFilterValue(val) {
  if (!val) return true;
  const s = String(val).trim().toLowerCase();
  return (
    s === 'all' ||
    s === 'all barangays' ||
    s === 'all barangay' ||
    s === 'all puroks' ||
    s === 'all purok' ||
    s === 'all assigned puroks' ||
    s === 'all centers' ||
    s === 'all center'
  );
}

/**
 * Fetches households for batch printing with range/batching
 */
export async function fetchHouseholdsForPrint({
  barangay = '',
  purok = '',
  centerId = '',
  offset = 0,
  limit = 450,
  centersList = [],
}) {
  let query = supabase
    .from('households')
    .select(HOUSEHOLD_SUMMARY_SELECT);

  if (barangay && !isAllFilterValue(barangay)) {
    query = query.eq('barangay', barangay);
  }
  if (purok && !isAllFilterValue(purok)) {
    query = query.eq('purok', purok);
  }
  if (centerId && !isAllFilterValue(centerId)) {
    query = query.eq('center_id', centerId);
  }

  query = query
    .order('barangay', { ascending: true })
    .order('purok', { ascending: true })
    .order('head_name', { ascending: true })
    .range(offset, offset + limit - 1);

  const { data, error } = await query;
  if (error) throw error;

  return (data || []).map((row) => normalizeHousehold(row, centersList)).filter(Boolean);
}

/**
 * Gets exact count of households for print filters
 */
export async function countHouseholdsForPrint({
  barangay = '',
  purok = '',
  centerId = '',
}) {
  let query = supabase
    .from('households')
    .select('*', { count: 'exact', head: true });

  if (barangay && !isAllFilterValue(barangay)) {
    query = query.eq('barangay', barangay);
  }
  if (purok && !isAllFilterValue(purok)) {
    query = query.eq('purok', purok);
  }
  if (centerId && !isAllFilterValue(centerId)) {
    query = query.eq('center_id', centerId);
  }

  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

export function isHouseholdNeedsRoom(household, stationCenterId = '') {
  if (!household || ['Decamped', 'Returned Home'].includes(household.evacueeStatus)) return false;
  const matchesCenter = stationCenterId
    ? household.centerId === stationCenterId
    : Boolean(household.centerId);
  const hasRoom = Boolean(household.roomId) || (
    Boolean(household.room) && String(household.room).trim().toLowerCase() !== 'unassigned'
  );
  return matchesCenter && !hasRoom;
}

/**
 * Counts households currently at an evacuation center without an assigned room.
 */
export async function countNeedsRoomHouseholds(stationCenterId = '') {
  if (!isOnline()) {
    try {
      const list = await db.households.toArray();
      return list.filter((h) => isHouseholdNeedsRoom(h, stationCenterId)).length;
    } catch {
      return 0;
    }
  }

  try {
    let query = supabase
      .from('households')
      .select('*', { count: 'exact', head: true })
      .is('room_id', null)
      .not('evacuee_status', 'in', '("Decamped","Returned Home")');

    if (stationCenterId) {
      query = query.eq('center_id', stationCenterId);
    } else {
      query = query.not('center_id', 'is', null);
    }

    const { count, error } = await query;
    if (error) throw error;
    return count ?? 0;
  } catch (err) {
    try {
      const list = await db.households.toArray();
      return list.filter((h) => isHouseholdNeedsRoom(h, stationCenterId)).length;
    } catch {
      console.warn('Could not count needs-room households:', err);
      return 0;
    }
  }
}

/**
 * Search and filter households directly from local IndexedDB (Dexie)
 */
export async function searchOfflineHouseholds(query = '', { centerId = '', assignedLocations = null, stationCenterId = '', roomId = '', purok = '', evacueeStatus = '', stubStatus = 'All' } = {}) {
  try {
    let list = (centerId && centerId !== 'All' && centerId !== 'All Centers')
      ? await db.households.where('centerId').equals(centerId).toArray()
      : await db.households.toArray();
    if (Array.isArray(assignedLocations)) {
      if (assignedLocations.length === 0 && !stationCenterId) return [];
      list = list.filter((h) => {
        if (stationCenterId && h.centerId === stationCenterId) return true;
        return assignedLocations.some((loc) => {
          const bMatch = String(loc.barangay || '').trim().toLowerCase() === String(h.barangay || '').trim().toLowerCase();
          const pLoc = String(loc.purok || '').trim().toLowerCase();
          const pH = String(h.purok || '').trim().toLowerCase();
          return bMatch && (pLoc === 'all' || pLoc === pH);
        });
      });
    }
    if (roomId && roomId !== 'All Rooms' && roomId !== 'All') {
      list = list.filter((h) => h.roomId === roomId || h.room === roomId);
    }
    if (purok && purok !== 'All Puroks' && purok !== 'All') {
      list = list.filter((h) => String(h.purok || '').trim().toLowerCase() === String(purok).trim().toLowerCase());
    }
    if (evacueeStatus === 'Active') {
      list = list.filter((h) => h.evacueeStatus === 'Active' && h.centerId && h.roomId);
    } else if (evacueeStatus === 'Needs Room') {
      list = list.filter((h) => isHouseholdNeedsRoom(h, stationCenterId));
    } else if (evacueeStatus === 'Not Active') {
      list = list.filter((h) => h.evacueeStatus !== 'Active' || !h.centerId || !h.roomId);
    }
    if (stubStatus === 'Issued') {
      list = list.filter((h) => h.stubIssued);
    } else if (stubStatus === 'Not Issued') {
      list = list.filter((h) => !h.stubIssued);
    }

    const clean = (query || '').trim().toLowerCase();
    if (clean) {
      list = list.filter((h) =>
        (h.headName && h.headName.toLowerCase().includes(clean)) ||
        (h.name && h.name.toLowerCase().includes(clean)) ||
        (h.householdCode && h.householdCode.toLowerCase().includes(clean)) ||
        (h.barangay && h.barangay.toLowerCase().includes(clean)) ||
        (h.purok && h.purok.toLowerCase().includes(clean)) ||
        (h.stubCode && h.stubCode.toLowerCase().includes(clean))
      );
    }

    return list.sort((a, b) => (a.headName || a.name || '').localeCompare(b.headName || b.name || ''));
  } catch (err) {
    console.warn('Could not query offline households:', err);
    return [];
  }
}

/**
 * Fast paginated hook for the Masterlist
 */
export function usePaginatedMasterlist({
  page = 1,
  pageSize = 25,
  search = '',
  barangay = '',
  purok = '',
  centerId = '',
  assignedLocations = null,
  stationCenterId = '',
  roomId = '',
  evacueeStatus = '',
  stubStatus = 'All',
  centersList = [],
  enabled = true,
}) {
  const [data, setData] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const reqSequence = useRef(0);

  const loadPage = useCallback(async () => {
    const reqId = ++reqSequence.current;
    if (!enabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);

    // If offline, instantly query local Dexie database
    if (!isOnline()) {
      try {
        const offlineMatches = await searchOfflineHouseholds(search, {
          centerId,
          assignedLocations,
          stationCenterId,
          roomId,
          purok,
          evacueeStatus,
          stubStatus,
        });
        if (reqId === reqSequence.current) {
          const from = (page - 1) * pageSize;
          setData(offlineMatches.slice(from, from + pageSize));
          setTotalCount(offlineMatches.length);
          setLoading(false);
        }
        return;
      } catch (e) {
        console.warn('Offline search error:', e);
      }
    }

    try {
      if (search?.trim()) {
        const searchResults = await searchHouseholdsFromDatabase(
          search,
          centersList,
          1000,
          centerId || null,
          assignedLocations,
          stationCenterId || null
        );
        const matches = searchResults.filter((household) => {
          if (Array.isArray(assignedLocations)) {
            const matchesStation = Boolean(stationCenterId && household.centerId === stationCenterId);
            const matchesLocation = assignedLocations.some((location) => {
              const matchesBarangay = String(location.barangay || '').trim().toLowerCase() ===
                String(household.barangay || '').trim().toLowerCase();
              const assignedPurok = String(location.purok || '').trim().toLowerCase();
              const matchesPurok = assignedPurok === 'all' ||
                assignedPurok === String(household.purok || '').trim().toLowerCase();
              return matchesBarangay && matchesPurok;
            });
            if (!matchesStation && !matchesLocation) return false;
          }
          if (purok && purok !== 'All Puroks' && purok !== 'All' &&
            String(household.purok || '').trim().toLowerCase() !== String(purok).trim().toLowerCase()) {
            return false;
          }
          if (evacueeStatus === 'Active' &&
            (household.evacueeStatus !== 'Active' || !household.centerId || !household.roomId)) {
            return false;
          }
          if (evacueeStatus === 'Needs Room' && !isHouseholdNeedsRoom(household, stationCenterId)) {
            return false;
          }
          if (evacueeStatus === 'Not Active' &&
            household.evacueeStatus === 'Active' && household.centerId && household.roomId) {
            return false;
          }
          if (stubStatus === 'Issued' && !household.stubIssued) return false;
          if (stubStatus === 'Not Issued' && household.stubIssued) return false;
          return true;
        });
        if (reqId === reqSequence.current) {
          const from = (page - 1) * pageSize;
          setData(matches.slice(from, from + pageSize));
          setTotalCount(matches.length);
          setLoading(false);
        }
        return;
      }

      const res = await fetchPaginatedHouseholds({
        page,
        pageSize,
        search,
        barangay,
        purok,
        centerId,
        assignedLocations,
        stationCenterId,
        roomId,
        evacueeStatus,
        stubStatus,
        centersList,
      });

      if (reqId === reqSequence.current) {
        setData(res.data);
        setTotalCount(res.totalCount);
        setLoading(false);

        // Populate local Dexie in background with newly fetched records
        if (Array.isArray(res.data) && res.data.length > 0) {
          try {
            await db.households.bulkPut(res.data);
          } catch {}
        }
      }
    } catch (err) {
      if (reqId === reqSequence.current) {
        console.warn('Network error in usePaginatedMasterlist, attempting Dexie fallback:', err);
        try {
          const offlineMatches = await searchOfflineHouseholds(search, {
            centerId,
            assignedLocations,
            stationCenterId,
            roomId,
            purok,
            evacueeStatus,
            stubStatus,
          });
          if (offlineMatches.length > 0) {
            const from = (page - 1) * pageSize;
            setData(offlineMatches.slice(from, from + pageSize));
            setTotalCount(offlineMatches.length);
            setLoading(false);
            return;
          }
        } catch {}

        setError(err.message || 'Error loading page');
        setLoading(false);
      }
    }
  }, [page, pageSize, search, barangay, purok, centerId, assignedLocations, stationCenterId, roomId, evacueeStatus, stubStatus, centersList, enabled]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadPage();
    });
    return () => {
      active = false;
    };
  }, [loadPage]);

  // Realtime subscription for updates
  useEffect(() => {
    if (!enabled) return undefined;
    const schedule = () => {
      loadPage();
    };

    const channel = supabase
      .channel('masterlist-page-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'households' }, schedule)
      .subscribe();

    window.addEventListener(HOUSEHOLDS_CHANGED_EVENT, schedule);

    return () => {
      supabase.removeChannel(channel);
      window.removeEventListener(HOUSEHOLDS_CHANGED_EVENT, schedule);
    };
  }, [enabled, loadPage]);

  return { data, totalCount, loading, error, refresh: loadPage };
}

/**
 * Dynamically queries Supabase across all households (head name, code, barangay, purok, stub code, member name)
 * Used for dynamic search that finds any record across the entire database in real-time.
 */
export async function searchHouseholdsFromDatabase(query, centersList = [], limit = 1000, centerId = null, assignedLocations = null, stationCenterId = null) {
  const rawTerm = query?.trim();
  if (!rawTerm) return [];

  // Clean characters that interfere with PostgREST URL syntax
  const clean = rawTerm.replace(/[,()]/g, ' ').trim();
  if (!clean) return [];
  const assignedLocationsFilter = Array.isArray(assignedLocations)
    ? getAssignedLocationsFilter(assignedLocations)
    : '';
  const combinedLocationFilter = Array.isArray(assignedLocations)
    ? [assignedLocationsFilter, stationCenterId ? `center_id.eq.${stationCenterId}` : '']
        .filter(Boolean)
        .join(',')
    : '';
  if (Array.isArray(assignedLocations) && !combinedLocationFilter) return [];

  const textFilter = `head_name.ilike.%${clean}%,household_code.ilike.%${clean}%,barangay.ilike.%${clean}%,purok.ilike.%${clean}%,stub_code.ilike.%${clean}%`;
  const orFilter = combinedLocationFilter
    ? `and(or(${textFilter}),or(${combinedLocationFilter}))`
    : textFilter;
  let householdQuery = supabase
    .from('households')
    .select(HOUSEHOLD_JOIN_SELECT)
    .or(orFilter)
    .limit(limit);
  if (centerId) householdQuery = householdQuery.eq('center_id', centerId);
  const { data: hhData, error: hhErr } = await householdQuery;
  if (hhErr) throw hhErr;

  let memberRows = [];
  if (centerId) {
    const { data: centerHouseholds, error: centerHouseholdsError } = await supabase
      .from('households')
      .select('id')
      .eq('center_id', centerId);
    if (centerHouseholdsError) throw centerHouseholdsError;

    const centerHouseholdIds = (centerHouseholds || []).map((household) => household.id);
    for (let index = 0; index < centerHouseholdIds.length && memberRows.length < limit; index += 100) {
      const { data, error } = await supabase
        .from('household_members')
        .select('household_id')
        .ilike('full_name', `%${clean}%`)
        .in('household_id', centerHouseholdIds.slice(index, index + 100))
        .limit(limit - memberRows.length);
      if (error) throw error;
      memberRows.push(...(data || []));
    }
  } else {
    const { data, error } = await supabase
      .from('household_members')
      .select('household_id')
      .ilike('full_name', `%${clean}%`)
      .limit(limit);
    if (error) throw error;
    memberRows = data || [];
  }

  const existingIds = new Set((hhData || []).map((household) => household.id));
  const neededIds = [...new Set((memberRows || []).map((member) => member.household_id))]
    .filter((id) => Boolean(id) && !existingIds.has(id));
  const memberHouseholds = [];

  for (let index = 0; index < neededIds.length; index += 100) {
    let memberHouseholdsQuery = supabase
      .from('households')
      .select(HOUSEHOLD_JOIN_SELECT)
      .in('id', neededIds.slice(index, index + 100));
    if (combinedLocationFilter) {
      memberHouseholdsQuery = memberHouseholdsQuery.or(combinedLocationFilter);
    }
    if (centerId) {
      memberHouseholdsQuery = memberHouseholdsQuery.eq('center_id', centerId);
    }
    const { data, error } = await memberHouseholdsQuery;
    if (error) throw error;
    memberHouseholds.push(...(data || []));
  }

  const unique = new Map();
  [...(hhData || []), ...memberHouseholds].forEach((row) => unique.set(row.id, row));
  return [...unique.values()].map((row) => normalizeHousehold(row, centersList)).filter(Boolean);
}

/**
 * Hook to consume households returned by Supabase with realtime updates.
 * Progressively streams all households in batches and accurately tracks the total count.
 */
export function useHouseholds(centersList = [], {
  centerId = null,
  fetchAll = false,
  memberDataMode = 'full',
  pollingIntervalMs = 30000,
  evacueeStatus = null,
  progressiveLoading = true,
  forceInitialFetch = false,
} = {}) {
  if (!['full', 'room', 'count'].includes(memberDataMode)) {
    throw new Error(`Unsupported household member data mode: ${memberDataMode}`);
  }
  const cacheScope = `${centerId || (fetchAll ? 'all' : 'first-page')}:${memberDataMode}`;
  const cacheKey = evacueeStatus ? `${cacheScope}:status:${evacueeStatus}` : cacheScope;
  const householdSelect = memberDataMode === 'full'
    ? HOUSEHOLD_SUMMARY_SELECT
    : memberDataMode === 'room'
      ? HOUSEHOLD_ROOM_SELECT
      : HOUSEHOLD_LIST_SELECT;
  const includeMemberDetails = memberDataMode !== 'count';
  const cachedHouseholds = householdRowsCache.get(cacheKey);
  const [households, setHouseholds] = useState(() => (
    cachedHouseholds
      ? cachedHouseholds.rows.map((row) => normalizeHousehold(row, centersList, includeMemberDetails)).filter(Boolean)
      : []
  ));
  const [totalCount, setTotalCount] = useState(cachedHouseholds?.totalCount || 0);
  const [loading, setLoading] = useState(forceInitialFetch || !cachedHouseholds?.rows?.length);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  const fetchSequence = useRef(0);
  const hasLoadedHouseholdsRef = useRef(Boolean(cachedHouseholds?.rows?.length));

  const fetchOfflineRows = useCallback(async () => {
    const rows = centerId
      ? await db.households.where('centerId').equals(centerId).toArray()
      : await db.households.toArray();
    return evacueeStatus
      ? rows.filter((row) => row.evacueeStatus === evacueeStatus)
      : rows;
  }, [centerId, evacueeStatus]);

  // Instant render from local Dexie database for offline / low-data usage
  useEffect(() => {
    let isMounted = true;
    (async () => {
      try {
        const offlineRows = await fetchOfflineRows();
        if (offlineRows.length > 0 && isMounted) {
          hasLoadedHouseholdsRef.current = true;
          setHouseholds((curr) => (curr.length === 0 ? offlineRows : curr));
          setTotalCount((curr) => (curr === 0 ? offlineRows.length : curr));
          if (!(forceInitialFetch && isOnline())) setLoading(false);
        }
      } catch (err) {
        // ignore
      }
    })();
    return () => { isMounted = false; };
  }, [fetchOfflineRows]);

  const fetchHouseholds = useCallback(async (force = false) => {
    const requestId = ++fetchSequence.current;
    const isInitialLoad = !hasLoadedHouseholdsRef.current;
    if (!isOnline()) {
      try {
        const offlineRows = await fetchOfflineRows();
        if (requestId === fetchSequence.current) {
          if (offlineRows.length > 0) hasLoadedHouseholdsRef.current = true;
          setHouseholds((current) => (
            offlineRows.length > 0 || current.length === 0 ? offlineRows : current
          ));
          setTotalCount((current) => (
            offlineRows.length > 0 || current === 0 ? offlineRows.length : current
          ));
          setLoading(false);
          setIsLoadingMore(false);
          setError(null);
        }
      } catch {
        if (requestId === fetchSequence.current) {
          setLoading(false);
          setIsLoadingMore(false);
        }
      }
      return;
    }

    const cached = householdRowsCache.get(cacheKey);
    if (
      !force &&
      cached?.complete &&
      Date.now() - cached.updatedAt < ADMIN_DATA_CACHE_TTL_MS
    ) {
      setHouseholds(cached.rows.map((row) => normalizeHousehold(row, centersList, includeMemberDetails)).filter(Boolean));
      hasLoadedHouseholdsRef.current = true;
      setTotalCount(cached.totalCount);
      setLoading(false);
      setIsLoadingMore(false);
      setError(null);
      return;
    }

    setLoading(forceInitialFetch
      ? force
      : !hasLoadedHouseholdsRef.current && !cached?.rows?.length);
    setIsLoadingMore(Boolean(centerId || fetchAll) && isInitialLoad);
    try {
      // 1. Fetch exact total count first (super fast HEAD count query)
      let countQuery = supabase
        .from('households')
        .select('*', { count: 'exact', head: true });
      if (centerId) countQuery = countQuery.eq('center_id', centerId);
      if (evacueeStatus) countQuery = countQuery.eq('evacuee_status', evacueeStatus);
      const { count, error: countErr } = await countQuery;

      if (!countErr && typeof count === 'number') {
        if (requestId === fetchSequence.current) {
          setTotalCount(count);
        }
      }

      // 2. Fetch first chunk (up to 300) for instant render without UI freezing
      const BATCH_SIZE = 300;
      const fetchHouseholdBatch = async (from) => {
        let householdsQuery = supabase
          .from('households')
          .select(householdSelect)
          .order('created_at', { ascending: false });
        if (centerId) householdsQuery = householdsQuery.eq('center_id', centerId);
        if (evacueeStatus) householdsQuery = householdsQuery.eq('evacuee_status', evacueeStatus);
        const { data, error } = await householdsQuery.range(from, from + BATCH_SIZE - 1);
        if (error) throw error;
        return data || [];
      };
      const firstChunk = await fetchHouseholdBatch(0);
      const householdRows = [...firstChunk];

      const publishRows = (complete = false) => {
        if (requestId !== fetchSequence.current) return;
        householdRowsCache.set(cacheKey, {
          rows: [...householdRows],
          totalCount: typeof count === 'number' ? count : householdRows.length,
          complete,
          updatedAt: complete ? Date.now() : 0,
        });
        setHouseholds(householdRows.map((row) => normalizeHousehold(row, centersList, includeMemberDetails)).filter(Boolean));
      };

      if (isInitialLoad && !cached?.rows?.length && progressiveLoading) publishRows();

      if (centerId || fetchAll) {
        if (typeof count === 'number') {
          const concurrency = 4;
          for (let offset = BATCH_SIZE; offset < count; offset += BATCH_SIZE * concurrency) {
            const offsets = Array.from(
              { length: Math.min(concurrency, Math.ceil((count - offset) / BATCH_SIZE)) },
              (_, index) => offset + index * BATCH_SIZE
            );
            const batches = await Promise.all(offsets.map(fetchHouseholdBatch));
            if (requestId !== fetchSequence.current) return;
            batches.forEach((batch) => householdRows.push(...batch));
            if (isInitialLoad && !cached?.rows?.length && progressiveLoading) publishRows();
          }
        } else {
          for (let offset = BATCH_SIZE; ; offset += BATCH_SIZE) {
            if (requestId !== fetchSequence.current) return;
            const batch = await fetchHouseholdBatch(offset);
            householdRows.push(...batch);
            if (isInitialLoad && !cached?.rows?.length && progressiveLoading) publishRows();
            if (batch.length < BATCH_SIZE) break;
          }
        }
      }

      if (requestId !== fetchSequence.current) return;

      householdRowsCache.set(cacheKey, {
        rows: householdRows,
        totalCount: typeof count === 'number' ? count : householdRows.length,
        complete: true,
        updatedAt: Date.now(),
      });

      const firstNormalized = householdRows
        .map((row) => normalizeHousehold(row, centersList, includeMemberDetails))
        .filter(Boolean);

      hasLoadedHouseholdsRef.current = true;
      setHouseholds(firstNormalized);
      setTotalCount(typeof count === 'number' ? count : householdRows.length);
      setLoading(false);
      setIsLoadingMore(false);
      setError(null);

      if (memberDataMode === 'full') {
        try {
          db.households.bulkPut(firstNormalized).catch(() => {});
        } catch {}
      }
    } catch (err) {
      if (requestId !== fetchSequence.current) return;
      console.warn('Network issue in fetchHouseholds, checking Dexie cache:', err?.message || err);
      try {
        const offlineRows = await fetchOfflineRows();
        if (offlineRows.length > 0) {
          hasLoadedHouseholdsRef.current = true;
          setHouseholds(offlineRows);
          setTotalCount(offlineRows.length);
          setLoading(false);
          setIsLoadingMore(false);
          return;
        }
        if (forceInitialFetch) {
          setHouseholds([]);
          setTotalCount(0);
        }
      } catch {}
      setError(err?.message || 'Failed to fetch households');
    } finally {
      if (requestId === fetchSequence.current) {
        setLoading(false);
        setIsLoadingMore(false);
      }
    }
  }, [
    centersList,
    centerId,
    fetchAll,
    cacheKey,
    householdSelect,
    memberDataMode,
    includeMemberDetails,
    evacueeStatus,
    fetchOfflineRows,
    progressiveLoading,
    forceInitialFetch,
  ]);

  useEffect(() => {
    let refreshTimeout;
    const initialFetch = window.setTimeout(() => fetchHouseholds(forceInitialFetch), 0);
    const scheduleRefresh = () => {
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      refreshTimeout = window.setTimeout(() => fetchHouseholds(true), 250);
    };

    const householdChangeConfig = {
      event: '*',
      schema: 'public',
      table: 'households',
    };
    if (centerId) householdChangeConfig.filter = `center_id=eq.${centerId}`;

    const channel = supabase
      .channel('households-live')
      .on('postgres_changes', householdChangeConfig, () => {
        scheduleRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'household_members' }, () => {
        scheduleRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'household_profiles' }, () => {
        scheduleRefresh();
      })
      .subscribe();
    householdSyncChannel?.addEventListener('message', scheduleRefresh);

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
    window.addEventListener(HOUSEHOLDS_CHANGED_EVENT, scheduleRefresh);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      fetchSequence.current += 1;
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      window.clearInterval(refreshInterval);
      window.removeEventListener('online', refreshWhenOnline);
      window.removeEventListener('focus', refreshWhenOnline);
      window.removeEventListener('pageshow', refreshWhenOnline);
      window.removeEventListener(HOUSEHOLDS_CHANGED_EVENT, scheduleRefresh);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      householdSyncChannel?.removeEventListener('message', scheduleRefresh);
      supabase.removeChannel(channel);
    };
  }, [fetchHouseholds, centerId, pollingIntervalMs, forceInitialFetch]);

  const refreshHouseholds = useCallback(() => fetchHouseholds(true), [fetchHouseholds]);

  return {
    households,
    totalCount,
    loading,
    isLoadingMore,
    error,
    refresh: refreshHouseholds,
    setHouseholds,
  };
}

export function useEventRoomPlacements(eventId, {
  includeMemberAgeDetails = false,
  centerId = null,
  pollingIntervalMs = 30000,
  forceInitialFetch = false,
} = {}) {
  const householdSelect = includeMemberAgeDetails
    ? HOUSEHOLD_REPORT_SELECT
    : HOUSEHOLD_PLACEMENT_SELECT;
  const cacheKey = `${eventId || 'none'}:${centerId || 'all'}:${includeMemberAgeDetails ? 'details' : 'summary'}`;
  const [placementState, setPlacementState] = useState(() => ({
    cacheKey,
    data: roomPlacementsCache.get(cacheKey)?.data || [],
  }));
  const placements = placementState.cacheKey === cacheKey
    ? placementState.data
    : roomPlacementsCache.get(cacheKey)?.data || [];
  const [placementLoadState, setPlacementLoadState] = useState(() => ({
    cacheKey,
    loading: isOnline(),
    ready: false,
  }));
  const placementsLoading = placementLoadState.cacheKey !== cacheKey || placementLoadState.loading;
  const placementsReady = placementLoadState.cacheKey === cacheKey && placementLoadState.ready;
  const refreshTimeoutRef = useRef(null);
  const fetchSequence = useRef(0);

  const fetchPlacements = useCallback(async (force = false) => {
    const requestId = ++fetchSequence.current;
    if (!eventId || eventId === 'default-active-event') {
      setPlacementState({ cacheKey, data: [] });
      setPlacementLoadState({ cacheKey, loading: false, ready: true });
      return;
    }

    // Placements are fetched from Supabase and are not required to display
    // offline occupancy: cached household room assignments provide that
    // fallback. Avoid waiting for a network timeout whenever Centers mounts
    // without a connection.
    if (!isOnline()) {
      setPlacementLoadState({ cacheKey, loading: false, ready: false });
      return;
    }

    const cached = roomPlacementsCache.get(cacheKey);
    if (
      !force &&
      cached?.complete &&
      Date.now() - cached.updatedAt < ADMIN_DATA_CACHE_TTL_MS
    ) {
      setPlacementState({ cacheKey, data: cached.data });
      setPlacementLoadState({ cacheKey, loading: false, ready: true });
      return;
    }

    setPlacementLoadState({ cacheKey, loading: true, ready: false });

    try {
      const PAGE_SIZE = 300;
      const allPlacements = [];

      for (let offset = 0; ; offset += PAGE_SIZE) {
        if (requestId !== fetchSequence.current) return;
        let placementsQuery = supabase
          .from('room_placements')
          .select(`
            id, household_id, center_id, room_id, event_id, status, check_in_at, check_out_at,
            household:households (
              ${householdSelect}
            )
          `)
          .eq('event_id', eventId);
        if (centerId) placementsQuery = placementsQuery.eq('center_id', centerId);
        const { data, error: placementError } = await placementsQuery
          .order('check_in_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);

        if (placementError) throw placementError;
        const batch = data || [];
        allPlacements.push(...batch);
        if (!cached?.data?.length) {
          roomPlacementsCache.set(cacheKey, { data: [...allPlacements], complete: false, updatedAt: 0 });
          setPlacementState({ cacheKey, data: [...allPlacements] });
        }
        if (batch.length < PAGE_SIZE) break;
      }

      if (requestId === fetchSequence.current) {
        roomPlacementsCache.set(cacheKey, { data: allPlacements, complete: true, updatedAt: Date.now() });
        setPlacementState({ cacheKey, data: allPlacements });
        setPlacementLoadState({ cacheKey, loading: false, ready: true });
      }
    } catch (placementError) {
      if (requestId === fetchSequence.current) {
        setPlacementLoadState({ cacheKey, loading: false, ready: false });
        console.error('Could not load evacuation placements:', placementError);
      }
    }
  }, [eventId, centerId, householdSelect, cacheKey]);

  useEffect(() => {
    const initialFetch = window.setTimeout(() => fetchPlacements(forceInitialFetch), 0);
    if (!eventId || eventId === 'default-active-event') {
      return () => {
        window.clearTimeout(initialFetch);
        fetchSequence.current += 1;
      };
    }

    const scheduleRefresh = () => {
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeoutRef.current);
      refreshTimeoutRef.current = window.setTimeout(() => fetchPlacements(true), 250);
    };

    const placementChangeConfig = {
      event: '*',
      schema: 'public',
      table: 'room_placements',
    };
    if (centerId) placementChangeConfig.filter = `center_id=eq.${centerId}`;

    const channel = supabase
      .channel(`room-placements-${eventId}`)
      .on('postgres_changes', placementChangeConfig, scheduleRefresh)
      .subscribe();
    householdSyncChannel?.addEventListener('message', scheduleRefresh);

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
    window.addEventListener(HOUSEHOLDS_CHANGED_EVENT, scheduleRefresh);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      fetchSequence.current += 1;
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeoutRef.current);
      window.clearInterval(refreshInterval);
      window.removeEventListener('online', refreshWhenOnline);
      window.removeEventListener('focus', refreshWhenOnline);
      window.removeEventListener('pageshow', refreshWhenOnline);
      window.removeEventListener(HOUSEHOLDS_CHANGED_EVENT, scheduleRefresh);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      householdSyncChannel?.removeEventListener('message', scheduleRefresh);
      supabase.removeChannel(channel);
    };
  }, [eventId, centerId, fetchPlacements, cacheKey, pollingIntervalMs, forceInitialFetch]);

  const refreshPlacements = useCallback(() => fetchPlacements(true), [fetchPlacements]);
  return { placements, loading: placementsLoading, ready: placementsReady, refresh: refreshPlacements };
}

/**
 * Register a new household and its members into Supabase
 */
export async function createHousehold(formData, centersList = [], eventId = null) {
  // 1. Resolve center_id
  let centerId = formData.centerId;
  if (!centerId && formData.center) {
    const found = centersList.find(
      (c) =>
        c.id === formData.center ||
        c.displayName === formData.center ||
        c.name === formData.center
    );
    centerId = found ? found.id : null;
  }

  const hasRoomName = Boolean(
    formData.room &&
    String(formData.room).trim().toLowerCase() !== 'unassigned'
  );
  const selectedCenter = centersList.find((center) => center.id === centerId);
  const centerName = selectedCenter?.displayName || selectedCenter?.name || formData.center || 'Unassigned Center';
  let localRoomId = null;
  if (centerId && hasRoomName) {
    try {
      const localRoom = await db.rooms
        .where('centerId')
        .equals(centerId)
        .filter((room) => String(room.name || '').trim().toLowerCase() === String(formData.room).trim().toLowerCase())
        .first();
      localRoomId = localRoom?.id || null;
    } catch {}
  }

  const stubCode = formData.stubCode || `STB-${String(Date.now()).slice(-6)}`;
  const householdCode = formData.householdCode || `HH-${String(Date.now()).slice(-4)}`;
  // Handle Offline Mode directly
  if (!isOnline()) {
    const tempId = `temp-hh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const localHousehold = {
      id: tempId,
      householdCode,
      headName: formData.head,
      name: formData.head,
      age: Number(formData.age) || 35,
      sex: formData.sex || 'Male',
      occupation: formData.headOccupation || null,
      barangay: formData.barangay || 'Unassigned',
      purok: formData.purok || 'Unassigned',
      evacueeStatus: centerId && hasRoomName ? 'Active' : 'Not Active',
      status: centerId && hasRoomName ? 'Evacuated' : 'Not Active',
      vulnerabilities: Array.isArray(formData.vulnerabilities) ? formData.vulnerabilities : [],
      centerId,
      center: centerName,
      roomId: localRoomId,
      room: hasRoomName ? formData.room : 'Unassigned',
      familyCount: 1 + (Array.isArray(formData.members) ? formData.members.length : 0),
      stubCode,
      stubIssued: false,
      stubIssuedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      members: Array.isArray(formData.members) ? formData.members : [],
      isOffline: true,
    };

    try {
      await db.households.put(localHousehold);
      await queuePendingMutation('CREATE_HOUSEHOLD', 'households', {
        ...formData,
        stubIssued: false,
        stubIssuedAt: null,
        tempId,
        householdCode,
        stubCode,
        eventId,
        centerId,
        roomId: localRoomId,
      });
    } catch (e) {
      console.warn('Could not save offline household locally:', e);
    }

    notifyHouseholdChanges();
    return localHousehold;
  }

  try {
    // 2. Resolve room_id
    let roomId = null;
    if (centerId && hasRoomName) {
      const { data: roomData, error: roomLookupError } = await supabase
        .from('rooms')
        .select('id')
        .eq('center_id', centerId)
        .eq('room_name', formData.room)
        .maybeSingle();

      if (roomLookupError) throw roomLookupError;

      if (roomData) {
        roomId = roomData.id;
      } else {
        // Auto-create room if it doesn't exist
        const { data: newRoom, error: roomCreateError } = await supabase
          .from('rooms')
          .insert({ center_id: centerId, room_name: formData.room, capacity_individuals: 30 })
          .select('id')
          .single();
        if (roomCreateError) throw roomCreateError;
        if (newRoom) roomId = newRoom.id;
      }
    }

    // 3. Insert household
    const { data: insertedH, error: hError } = await supabase
      .from('households')
      .insert({
        household_code: householdCode,
        head_name: formData.head,
        head_age: Number(formData.age) || 35,
        head_sex: formData.sex || 'Male',
        head_occupation: formData.headOccupation || null,
        barangay: formData.barangay || 'Unassigned',
        purok: formData.purok || 'Unassigned',
        evacuee_status: isAssignedToRoom(centerId, roomId) ? 'Active' : 'Not Active',
        vulnerabilities: Array.isArray(formData.vulnerabilities) ? formData.vulnerabilities : [],
        center_id: centerId,
        room_id: roomId,
        stub_code: stubCode,
        stub_issued: false,
        stub_issued_at: null,
      })
      .select()
      .single();

    if (hError) throw hError;

    const { error: profileError } = await supabase.from('household_profiles').upsert(
      householdProfilePayload(insertedH.id, formData),
      { onConflict: 'household_id' }
    );
    if (profileError) throw profileError;

    const { otherMembers } = getHouseholdMemberSources(formData);
    if (otherMembers.length > 0) {
      const { data: insertedMembers, error: membersError } = await supabase
        .from('household_members')
        .insert(otherMembers.map((member) => householdMemberRow(insertedH.id, member)))
        .select('id');
      if (membersError) throw membersError;

      const memberProfiles = (insertedMembers || []).map((member, index) =>
        householdMemberProfilePayload(member.id, otherMembers[index])
      );
      if (memberProfiles.length > 0) {
        const { error: memberProfileError } = await supabase
          .from('household_member_profiles')
          .upsert(memberProfiles, { onConflict: 'household_member_id' });
        if (memberProfileError) throw memberProfileError;
      }
    }

    // 5. Record a room placement only when the household has an assigned room.
    if (centerId && roomId) {
      const activeEventId = eventId && eventId !== 'default-active-event' ? eventId : null;
      const { error: placementError } = await supabase.from('room_placements').insert({
        household_id: insertedH.id,
        center_id: centerId,
        room_id: roomId,
        event_id: activeEventId,
        status: 'Evacuated',
        check_in_at: new Date().toISOString(),
      });
      if (placementError) {
        console.error('Household saved, but its evacuation placement could not be recorded:', placementError);
      }
    }

    // Save to Dexie for instant offline availability
    try {
      await db.households.put({
        id: insertedH.id,
        householdCode: insertedH.household_code,
        headName: insertedH.head_name,
        name: insertedH.head_name,
        age: insertedH.head_age,
        sex: insertedH.head_sex,
        occupation: insertedH.head_occupation,
        barangay: insertedH.barangay,
        purok: insertedH.purok,
        centerId: insertedH.center_id,
        roomId: insertedH.room_id,
        evacueeStatus: insertedH.evacuee_status,
        status: insertedH.evacuee_status === 'Active' ? 'Evacuated' : 'Not Active',
        vulnerabilities: insertedH.vulnerabilities || [],
        stubIssued: Boolean(insertedH.stub_issued),
        stubCode: insertedH.stub_code,
        stubIssuedAt: insertedH.stub_issued_at,
        createdAt: insertedH.created_at,
        updatedAt: insertedH.updated_at || insertedH.created_at,
      });
    } catch {}

    notifyHouseholdChanges();
    return insertedH;
  } catch (onlineError) {
    console.warn('Cloud create failed, saving to local Dexie and queueing mutation:', onlineError);
    const tempId = `temp-hh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const localHousehold = {
      id: tempId,
      householdCode,
      headName: formData.head,
      name: formData.head,
      age: Number(formData.age) || 35,
      sex: formData.sex || 'Male',
      occupation: formData.headOccupation || null,
      barangay: formData.barangay || 'Unassigned',
      purok: formData.purok || 'Unassigned',
      evacueeStatus: centerId && hasRoomName ? 'Active' : 'Not Active',
      status: centerId && hasRoomName ? 'Evacuated' : 'Not Active',
      vulnerabilities: Array.isArray(formData.vulnerabilities) ? formData.vulnerabilities : [],
      centerId,
      center: centerName,
      roomId: localRoomId,
      room: hasRoomName ? formData.room : 'Unassigned',
      familyCount: 1 + (Array.isArray(formData.members) ? formData.members.length : 0),
      stubCode,
      stubIssued: false,
      stubIssuedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      members: Array.isArray(formData.members) ? formData.members : [],
      isOffline: true,
    };

    try {
      await db.households.put(localHousehold);
      await queuePendingMutation('CREATE_HOUSEHOLD', 'households', {
        ...formData,
        stubIssued: false,
        stubIssuedAt: null,
        tempId,
        householdCode,
        stubCode,
        eventId,
        centerId,
        roomId: localRoomId,
      });
    } catch {}

    notifyHouseholdChanges();
    return localHousehold;
  }
}

function householdProfilePayload(householdId, formData) {
  return {
    household_id: householdId,
    monthly_income: Number(formData.monthlyIncome) || 0,
    has_worked_dole: formData.hasWorkedDole ?? null,
    dole_employment_year: Number(formData.doleEmploymentYear) || null,
    has_received_government_assistance: formData.hasReceivedGovernmentAssistance ?? null,
    gov_assistance_availed: Array.isArray(formData.govAssistanceAvailed)
      ? formData.govAssistanceAvailed
      : [],
    government_assistance_year: Number(formData.governmentAssistanceYear) || null,
    has_received_relief_assistance: formData.hasReceivedReliefAssistance ?? null,
    other_income_source: formData.otherIncomeSource || null,
    flood_depth_level: formData.floodDepthLevel || null,
    characteristics_remarks: formData.characteristicsRemarks || null,
    updated_at: new Date().toISOString(),
  };
}

function householdMemberProfilePayload(memberId, formData) {
  return {
    household_member_id: memberId,
    monthly_income: Number(formData.monthlyIncome) || 0,
    has_worked_dole: formData.hasWorkedDole ?? null,
    dole_employment_year: Number(formData.doleEmploymentYear) || null,
    has_received_government_assistance: formData.hasReceivedGovernmentAssistance ?? null,
    gov_assistance_availed: Array.isArray(formData.govAssistanceAvailed)
      ? formData.govAssistanceAvailed
      : [],
    government_assistance_year: Number(formData.governmentAssistanceYear) || null,
    has_received_relief_assistance: formData.hasReceivedReliefAssistance ?? null,
    other_income_source: formData.otherIncomeSource || null,
    flood_depth_level: formData.floodDepthLevel || null,
    characteristics_remarks: formData.characteristicsRemarks || null,
    updated_at: new Date().toISOString(),
  };
}

/**
 * Update an existing household profile in Supabase
 */
export async function updateHousehold(id, formData, centersList = [], { preservePlacement = false } = {}) {
  let centerId = formData.centerId;
  if (!preservePlacement && !centerId && formData.center) {
    const found = centersList.find((c) =>
      c.id === formData.center ||
      c.displayName === formData.center ||
      c.name === formData.center
    );
    centerId = found ? found.id : null;
  }

  const hasRoomField = Object.prototype.hasOwnProperty.call(formData, 'room');
  const roomName = String(formData.room || '').trim();
  const hasRoomName = Boolean(roomName && roomName.toLowerCase() !== 'unassigned');
  const explicitlyUnassigned = hasRoomField && !hasRoomName;
  const now = new Date().toISOString();

  // Always update local Dexie cache immediately so UI reflects edits offline & online
  let localUpdated = false;
  try {
    const existing = (await db.households.get(id)) || {};
    const detailEntry = await db.household_details.get(id);
    const base = detailEntry?.data || existing;
    const requestedStatus = String(formData.evacueeStatus || '').trim().toLowerCase();
    const isDeparted = ['decamped', 'returned home'].includes(requestedStatus);
    let localRoomId = formData.roomId || (explicitlyUnassigned ? null : base.roomId) || null;
    if (!localRoomId && !preservePlacement && centerId && hasRoomName) {
      const localRooms = await db.rooms.where('centerId').equals(centerId).toArray();
      localRoomId = localRooms.find((room) => room.name === roomName)?.id || localRoomId;
    }
    const nextEvacueeStatus = isDeparted
      ? (requestedStatus === 'returned home' ? 'Returned Home' : 'Decamped')
      : (isAssignedToRoom(centerId, localRoomId) ? 'Active' : 'Not Active');
    const nextEvacueeStatusRaw = isDeparted
      ? (requestedStatus === 'returned home' ? 'Returned Home' : 'Decamped')
      : nextEvacueeStatus;
    const updatedLocal = {
      ...base,
      id,
      name: formData.head ?? base.name,
      headName: formData.head ?? base.headName,
      age: Number(formData.age) || base.age || 35,
      sex: formData.sex || base.sex || 'Male',
      headOccupation: formData.headOccupation ?? base.headOccupation ?? null,
      barangay: formData.barangay || base.barangay || 'Unassigned',
      purok: formData.purok || base.purok || 'Unassigned',
      familyCount: formData.familyCount ?? base.familyCount ?? 1,
      vulnerabilities: Array.isArray(formData.vulnerabilities) ? formData.vulnerabilities : (base.vulnerabilities || []),
      members: Array.isArray(formData.members) ? formData.members : (base.members || []),
      ...(!preservePlacement ? {
        centerId: centerId || null,
        center: formData.center || base.center || 'Unassigned Center',
        room: explicitlyUnassigned ? 'Unassigned' : (formData.room || base.room || 'Unassigned'),
        roomId: localRoomId,
        evacueeStatus: nextEvacueeStatus,
        evacueeStatusRaw: nextEvacueeStatusRaw,
        status: isDeparted
          ? nextEvacueeStatus
          : (isAssignedToRoom(centerId, localRoomId) ? 'Evacuated' : 'Not Active'),
      } : {}),
      updatedAt: now,
    };
    await db.households.put(updatedLocal);
    localUpdated = true;
    if (detailEntry) {
      await db.household_details.put({ id, data: updatedLocal, updatedAt: Date.now() });
    }
  } catch (e) {
    console.warn('Local Dexie updateHousehold error:', e);
  }
  if (localUpdated) notifyHouseholdChanges();

  if (!isOnline()) {
    await queuePendingMutation('UPDATE_HOUSEHOLD', 'households', {
      id,
      formData,
      preservePlacement,
    });
    return { id, isOffline: true };
  }

  try {
    let roomId = explicitlyUnassigned ? null : formData.roomId || null;
    if (!roomId && !preservePlacement && centerId && hasRoomName) {
      const { data: roomData, error: roomLookupError } = await supabase
        .from('rooms')
        .select('id')
        .eq('center_id', centerId)
        .eq('room_name', roomName)
        .maybeSingle();
      if (roomLookupError) throw roomLookupError;

      if (roomData) {
        roomId = roomData.id;
      } else {
        const { data: newRoom, error: createRoomError } = await supabase
          .from('rooms')
          .insert({ center_id: centerId, room_name: roomName, capacity_individuals: 30 })
          .select('id')
          .single();
        if (createRoomError) throw createRoomError;
        if (!newRoom) throw new Error(`Could not create room "${roomName}".`);
        roomId = newRoom.id;
      }
    }

    const payload = {
      head_name: formData.head,
      head_age: Number(formData.age) || 35,
      head_sex: formData.sex || 'Male',
      head_occupation: formData.headOccupation || null,
      barangay: formData.barangay || 'Unassigned',
      purok: formData.purok || 'Unassigned',
      vulnerabilities: Array.isArray(formData.vulnerabilities) ? formData.vulnerabilities : [],
      updated_at: now,
    };
    if (!preservePlacement) {
      payload.center_id = centerId || null;
      payload.room_id = roomId;
      payload.evacuee_status = ['Decamped', 'Returned Home'].includes(formData.evacueeStatus)
        ? formData.evacueeStatus
        : (isAssignedToRoom(centerId, roomId) ? 'Active' : 'Not Active');
    } else if (['Decamped', 'Returned Home'].includes(formData.evacueeStatus)) {
      payload.evacuee_status = formData.evacueeStatus;
    }

    let memberPlacementChanged = false;
    if (!preservePlacement) {
      const { data: previousPlacement, error: previousPlacementError } = await supabase
        .from('households')
        .select('center_id, room_id')
        .eq('id', id)
        .single();
      if (previousPlacementError) throw previousPlacementError;
      memberPlacementChanged =
        previousPlacement.center_id !== (centerId || null) ||
        previousPlacement.room_id !== roomId;
    }

    const { error: hError } = await supabase.from('households').update(payload).eq('id', id);
    if (hError) throw hError;

    const hasProfileFields = [
      'monthlyIncome',
      'hasWorkedDole',
      'doleEmploymentYear',
      'hasReceivedGovernmentAssistance',
      'govAssistanceAvailed',
      'governmentAssistanceYear',
      'hasReceivedReliefAssistance',
      'otherIncomeSource',
      'floodDepthLevel',
      'characteristicsRemarks',
    ].some((field) => Object.prototype.hasOwnProperty.call(formData, field));
    if (hasProfileFields) {
      const { error: profileError } = await supabase.from('household_profiles').upsert(
        householdProfilePayload(id, formData),
        { onConflict: 'household_id' }
      );
      if (profileError) throw profileError;
    }

    // Replace members
    if (Array.isArray(formData.members)) {
      const { data: previousMembers, error: previousMembersError } = await supabase
        .from('household_members')
        .select('full_name, room_id, is_household_head')
        .eq('household_id', id);
      if (previousMembersError) throw previousMembersError;
      const previousRoomsByName = new Map();
      (previousMembers || []).forEach((member) => {
        const key = String(member.full_name || '').trim().toLowerCase();
        if (!key) return;
        const rows = previousRoomsByName.get(key) || [];
        rows.push(member.room_id || null);
        previousRoomsByName.set(key, rows);
      });
      const previousHead = (previousMembers || []).find((member) =>
        member.is_household_head ||
        String(member.full_name || '').trim().toLowerCase() === String(formData.head || '').trim().toLowerCase()
      );
      const { headSource, otherMembers } = getHouseholdMemberSources(formData);
      const memberRoom = (member, isHead = false) => {
        if (memberPlacementChanged) return roomId;
        const key = getMemberNameKey(member);
        if (isHead && previousHead) return previousHead.room_id || null;
        const previousRoomIds = previousRoomsByName.get(key);
        return member.roomId || previousRoomIds?.shift() || null;
      };

      const { error: deleteMembersError } = await supabase
        .from('household_members')
        .delete()
        .eq('household_id', id);
      if (deleteMembersError) throw deleteMembersError;

      const memberRows = [
        householdMemberRow(id, headSource, {
          isHead: true,
          roomId: memberRoom(headSource, true),
        }),
        ...otherMembers.map((member) => householdMemberRow(id, member, {
          roomId: memberRoom(member),
        })),
      ];
      const { data: insertedMembers, error: membersError } = await supabase
        .from('household_members')
        .insert(memberRows)
        .select('id');
      if (membersError) throw membersError;
      const memberProfiles = (insertedMembers || []).slice(1).map((member, index) =>
        householdMemberProfilePayload(member.id, otherMembers[index])
      );
      if (memberProfiles.length > 0) {
        const { error: memberProfileError } = await supabase
          .from('household_member_profiles')
          .upsert(memberProfiles, { onConflict: 'household_member_id' });
        if (memberProfileError) throw memberProfileError;
      }
    }
    notifyHouseholdChanges();
    return { id, isOffline: false };
  } catch (err) {
    if (!isNetworkFailure(err)) throw err;
    console.warn('Cloud updateHousehold failed, queued offline mutation:', err);
    await queuePendingMutation('UPDATE_HOUSEHOLD', 'households', {
      id,
      formData,
      preservePlacement,
    });
    return { id, isOffline: true };
  }
}

export async function getEventReliefStubRecords(eventId) {
  if (!eventId) return [];

  const PAGE_SIZE = 300;
  const fetchPage = async (offset) => {
    let query = supabase
      .from('relief_goods_stubs')
      .select('household_id, event_id, stub_code, stub_issued, stub_issued_at', { count: 'exact' })
      .eq('event_id', eventId)
      .order('household_id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    const { data, error, count } = await query;
    if (error) throw error;
    return { rows: data || [], count };
  };

  const firstPage = await fetchPage(0);
  const records = [...firstPage.rows];
  if (typeof firstPage.count === 'number') {
    const concurrency = 4;
    for (let offset = PAGE_SIZE; offset < firstPage.count; offset += PAGE_SIZE * concurrency) {
      const offsets = Array.from(
        { length: Math.min(concurrency, Math.ceil((firstPage.count - offset) / PAGE_SIZE)) },
        (_, index) => offset + index * PAGE_SIZE
      );
      const pages = await Promise.all(offsets.map((pageOffset) => fetchPage(pageOffset)));
      pages.forEach(({ rows }) => records.push(...rows));
    }
    return records;
  }

  for (let offset = PAGE_SIZE; ; offset += PAGE_SIZE) {
    const { rows } = await fetchPage(offset);
    records.push(...rows);
    if (rows.length < PAGE_SIZE) return records;
  }
}

/**
 * Fetch all relief stubs across all events to compute total relief counts per household
 */
export async function getAllReliefStubs() {
  try {
    const PAGE_SIZE = 300;
    const fetchPage = async (offset) => {
      const { data, error, count } = await supabase
        .from('relief_goods_stubs')
        .select('household_id, event_id, stub_code, stub_issued, stub_issued_at', { count: 'exact' })
        .order('household_id', { ascending: true })
        .order('event_id', { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw error;
      return { rows: data || [], count };
    };

    const firstPage = await fetchPage(0);
    const records = [...firstPage.rows];
    if (typeof firstPage.count === 'number') {
      const concurrency = 4;
      for (let offset = PAGE_SIZE; offset < firstPage.count; offset += PAGE_SIZE * concurrency) {
        const offsets = Array.from(
          { length: Math.min(concurrency, Math.ceil((firstPage.count - offset) / PAGE_SIZE)) },
          (_, index) => offset + index * PAGE_SIZE
        );
        const pages = await Promise.all(offsets.map((pageOffset) => fetchPage(pageOffset)));
        pages.forEach(({ rows }) => records.push(...rows));
      }
      return records;
    }

    for (let offset = PAGE_SIZE; ; offset += PAGE_SIZE) {
      const { rows } = await fetchPage(offset);
      records.push(...rows);
      if (rows.length < PAGE_SIZE) return records;
    }
  } catch (err) {
    console.warn('getAllReliefStubs error:', err);
    return [];
  }
}

/**
 * Fetch detailed relief assistance history for a specific household across events
 */
export async function getHouseholdReliefHistory(householdId) {
  if (!householdId) return [];
  const pendingIssues = (await getPendingMutations()).filter(
    (mutation) => mutation.type === 'ISSUE_STUB' &&
      String(mutation.payload?.householdId) === String(householdId)
  );
  const cachedStubs = await db.relief_goods_stubs
    .where('household_id')
    .equals(householdId)
    .toArray()
    .catch(() => []);
  if (!isOnline()) {
    const household = await db.households.get(householdId).catch(() => null);
    const cachedItems = cachedStubs.map((stub) => ({
      id: stub.id,
      stubCode: stub.stub_code || '—',
      stubIssued: Boolean(stub.stub_issued),
      stubIssuedAt: stub.stub_issued_at || stub.created_at,
      stubIssuedBy: 'MSWDO Staff',
      eventId: stub.event_id || null,
      eventName: 'Offline Relief Operation',
      eventType: 'Relief Operation',
      centerName: household?.center || 'Assigned Center',
      roomName: household?.room || 'Assigned Room',
    }));
    pendingIssues.forEach((mutation) => {
      const eventId = mutation.payload.eventId || null;
      const issuedAt = mutation.payload.issuedAt || mutation.clientTimestamp;
      if (cachedItems.some((item) => item.eventId === eventId && item.stubIssuedAt === issuedAt)) return;
      cachedItems.push({
        id: `pending-${mutation.id}`,
        stubCode: mutation.payload.stubCode || '—',
        stubIssued: true,
        stubIssuedAt: issuedAt,
        stubIssuedBy: 'MSWDO Staff',
        eventId,
        eventName: 'Offline Relief Operation',
        eventType: 'Relief Operation',
        centerName: household?.center || 'Assigned Center',
        roomName: household?.room || 'Assigned Room',
        isPendingSync: true,
      });
    });
    if (!cachedItems.length && household?.stubIssued && household.stubIssuedAt) {
      cachedItems.push({
        id: `hh-legacy-${householdId}`,
        stubCode: household.stubCode || '—',
        stubIssued: true,
        stubIssuedAt: household.stubIssuedAt,
        stubIssuedBy: 'MSWDO Staff',
        eventId: null,
        eventName: 'Offline Relief Operation',
        eventType: 'Relief Operation',
        centerName: household.center || 'Assigned Center',
        roomName: household.room || 'Assigned Room',
      });
    }
    cachedItems.sort((a, b) => Date.parse(a.stubIssuedAt || 0) - Date.parse(b.stubIssuedAt || 0));
    return cachedItems.map((item, idx) => ({
      ...item,
      wave: idx + 1,
      waveLabel: `Relief Pack Wave ${idx + 1}`,
    })).reverse();
  }

  const [stubsRes, eventsRes, placementsRes, hhRes] = await Promise.allSettled([
    supabase
      .from('relief_goods_stubs')
      .select('id, household_id, event_id, stub_code, stub_issued, stub_issued_at, created_at')
      .eq('household_id', householdId)
      .eq('stub_issued', true)
      .order('stub_issued_at', { ascending: false }),
    supabase
      .from('evacuation_events')
      .select('id, event_name, event_type, status, declared_at, created_at'),
    supabase
      .from('room_placements')
      .select('event_id, center_id, room_id, center:evacuation_centers(id, name, location), room:rooms(id, room_name)')
      .eq('household_id', householdId),
    supabase
      .from('households')
      .select('id, stub_code, stub_issued, stub_issued_at, center_id, room_id, center:evacuation_centers!households_center_id_fkey(id, name), room:rooms(id, room_name)')
      .eq('id', householdId)
      .maybeSingle(),
  ]);

  const historyQueryError = stubsRes.status === 'rejected' ? stubsRes.reason : stubsRes.value.error;
  if (historyQueryError) {
    if (!isNetworkFailure(historyQueryError)) throw historyQueryError;
    const pendingByIssueTime = new Map(pendingIssues.map((item) => [
      `${item.payload?.eventId || ''}:${item.payload?.issuedAt || item.clientTimestamp}`,
      item,
    ]));
    const fallbackItems = cachedStubs.map((stub) => {
      const key = `${stub.event_id || ''}:${stub.stub_issued_at || stub.created_at}`;
      const pending = pendingByIssueTime.get(key);
      if (pending) pendingByIssueTime.delete(key);
      return {
        id: stub.id,
        stubCode: stub.stub_code || '—',
        stubIssued: Boolean(stub.stub_issued),
        stubIssuedAt: stub.stub_issued_at || stub.created_at,
        stubIssuedBy: 'MSWDO Staff',
        eventId: stub.event_id || null,
        eventName: 'Relief Operation',
        eventType: 'Relief Operation',
        centerName: 'Assigned Center',
        roomName: 'Assigned Room',
        isPendingSync: Boolean(pending),
      };
    });
    pendingByIssueTime.forEach((mutation) => fallbackItems.push({
      id: `pending-${mutation.id}`,
      stubCode: mutation.payload.stubCode || '—',
      stubIssued: true,
      stubIssuedAt: mutation.payload.issuedAt || mutation.clientTimestamp,
      stubIssuedBy: 'MSWDO Staff',
      eventId: mutation.payload.eventId || null,
      eventName: 'Pending Sync',
      eventType: 'Relief Operation',
      centerName: 'Assigned Center',
      roomName: 'Assigned Room',
      isPendingSync: true,
    }));
    fallbackItems.sort((a, b) => Date.parse(a.stubIssuedAt || 0) - Date.parse(b.stubIssuedAt || 0));
    return fallbackItems.map((item, idx) => ({
      ...item,
      wave: idx + 1,
      waveLabel: `Relief Pack Wave ${idx + 1}`,
    })).reverse();
  }

  const getOptionalData = (result, label) => {
    if (result.status === 'rejected') {
      console.warn(`Could not load ${label} for relief history:`, result.reason);
      return null;
    }
    if (result.value.error) {
      console.warn(`Could not load ${label} for relief history:`, result.value.error);
      return null;
    }
    return result.value.data;
  };

  const stubs = stubsRes.value.data || [];
  try {
    await db.relief_goods_stubs.bulkPut(stubs);
  } catch (cacheError) {
    console.warn('Could not cache relief distribution history:', cacheError);
  }
  const events = getOptionalData(eventsRes, 'events') || [];
  const placements = getOptionalData(placementsRes, 'room placements') || [];
  const hh = getOptionalData(hhRes, 'household details');

  const eventsMap = new Map(events.map((ev) => [ev.id, ev]));
  const placementsMap = new Map(placements.map((p) => [p.event_id, p]));

  let items = stubs.map((s) => {
    const ev = eventsMap.get(s.event_id);
    const pl = placementsMap.get(s.event_id);
    return {
      id: s.id,
      stubCode: s.stub_code || '—',
      stubIssued: Boolean(s.stub_issued),
      stubIssuedAt: s.stub_issued_at || s.created_at,
      stubIssuedBy: 'MSWDO Staff',
      eventId: s.event_id,
      eventName: ev?.event_name || (s.event_id === 'default-active-event' ? 'Active Operation' : 'Disaster Relief Operation'),
      eventType: ev?.event_type || 'Relief Operation',
      centerName: pl?.center?.name || hh?.center?.name || 'Assigned Center',
      roomName: pl?.room?.room_name || hh?.room?.room_name || 'Assigned Room',
    };
  });
  const pendingHistoryItems = pendingIssues
    .filter((mutation) => !items.some((item) =>
      item.eventId === (mutation.payload.eventId || null) &&
      item.stubIssuedAt === mutation.payload.issuedAt
    ))
    .map((mutation) => {
      const eventId = mutation.payload.eventId || null;
      const ev = eventsMap.get(eventId);
      return {
        id: `pending-${mutation.id}`,
        stubCode: mutation.payload.stubCode || '—',
        stubIssued: true,
        stubIssuedAt: mutation.payload.issuedAt || mutation.clientTimestamp,
        stubIssuedBy: 'MSWDO Staff',
        eventId,
        eventName: ev?.event_name || 'Pending Sync',
        eventType: ev?.event_type || 'Relief Operation',
        centerName: hh?.center?.name || 'Assigned Center',
        roomName: hh?.room?.room_name || 'Assigned Room',
        isPendingSync: true,
      };
    });
  items.push(...pendingHistoryItems);

  // Fallback for households marked stub_issued in households table before relief_goods_stubs row was created
  if (items.length === 0 && hh && hh.stub_issued && hh.stub_issued_at) {
    items.push({
      id: `hh-legacy-${hh.id}`,
      stubCode: hh.stub_code || '—',
      stubIssued: true,
      stubIssuedAt: hh.stub_issued_at,
      stubIssuedBy: 'MSWDO Staff',
      eventId: null,
      eventName: 'Disaster Relief Operation',
      eventType: 'Relief Operation',
      centerName: hh.center?.name || 'Assigned Center',
      roomName: hh.room?.room_name || 'Assigned Room',
    });
  }

  // Sort ascending by time first to calculate wave numbers chronologically
  items.sort((a, b) => new Date(a.stubIssuedAt || 0) - new Date(b.stubIssuedAt || 0));
  items = items.map((item, idx) => ({
    ...item,
    wave: idx + 1,
    waveLabel: `Relief Pack Wave ${idx + 1}`,
  }));

  // Return descending (most recent pack first)
  return items.reverse();
}

export async function persistReliefStubIssue({ householdId, eventId = null, stubCode, issuedAt }) {
  let existingQuery = supabase
    .from('relief_goods_stubs')
    .select('id, stub_code')
    .eq('household_id', householdId)
    .eq('stub_issued', true)
    .eq('stub_issued_at', issuedAt);

  existingQuery = eventId
    ? existingQuery.eq('event_id', eventId)
    : existingQuery.is('event_id', null);

  const { data: existing, error: lookupError } = await existingQuery.limit(1).maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) return existing;

  const insertIssue = (issueCode) => supabase
    .from('relief_goods_stubs')
    .insert({
      household_id: householdId,
      event_id: eventId || null,
      stub_code: issueCode,
      stub_issued: true,
      stub_issued_at: issuedAt,
    })
    .select('id, stub_code')
    .single();

  const { data, error } = await insertIssue(stubCode);
  const errorText = `${error?.message || ''} ${error?.details || ''}`;
  if (
    error?.code === '23505' &&
    errorText.includes('relief_goods_stubs_stub_code_key')
  ) {
    const retry = await insertIssue(generateReliefIssueCode());
    if (retry.error) throw retry.error;
    return retry.data;
  }
  if (error) throw error;
  return data;
}

/**
 * Mark a household stub as issued and persist the event-specific issue record.
 */
export async function issueHouseholdStub(id, eventId = null) {
  const issuedAt = new Date().toISOString();
  const issueCode = generateReliefIssueCode();
  let previousLocalHousehold = null;
  try {
    const localHH = await db.households.get(id);
    if (localHH) {
      previousLocalHousehold = localHH;
      await db.households.update(id, {
        stubIssued: true,
        stubIssuedAt: issuedAt,
        updatedAt: issuedAt,
      });
    }
  } catch (e) {
    console.warn('Local Dexie update error:', e);
  }

  if (!isOnline()) {
    await queuePendingMutation('ISSUE_STUB', 'households', {
      householdId: id,
      stubCode: issueCode,
      issuedAt,
      eventId,
    });
    await db.relief_goods_stubs.put({
      id: `offline-${issueCode}`,
      household_id: id,
      event_id: eventId || null,
      stub_code: issueCode,
      stub_issued: true,
      stub_issued_at: issuedAt,
      created_at: issuedAt,
    }).catch((cacheError) => {
      console.warn('Could not cache offline relief pack issuance:', cacheError);
    });
    notifyHouseholdChanges();
    notifyReliefHistoryChanged();
    return { id, stub_code: issueCode, stub_issued: true, issuedAt, isOffline: true };
  }

  let previousCloudHousehold = null;
  let cloudHouseholdUpdated = false;
  try {
    const { data: currentHH, error: fetchErr } = await supabase
      .from('households')
      .select('id, stub_issued, stub_issued_at')
      .eq('id', id)
      .single();

    if (fetchErr) throw fetchErr;
    previousCloudHousehold = currentHH;

    const { data, error } = await supabase
      .from('households')
      .update({
        stub_issued: true,
        stub_issued_at: issuedAt,
        updated_at: issuedAt,
      })
      .eq('id', id)
      .select('id')
      .single();

    if (error) throw error;
    cloudHouseholdUpdated = true;

    const issueRecord = await persistReliefStubIssue({
      householdId: id,
      eventId,
      stubCode: issueCode,
      issuedAt,
    });
    await db.relief_goods_stubs.put({
      id: issueRecord.id,
      household_id: id,
      event_id: eventId || null,
      stub_code: issueRecord.stub_code || issueCode,
      stub_issued: true,
      stub_issued_at: issuedAt,
      created_at: issuedAt,
    }).catch((cacheError) => {
      console.warn('Could not cache relief pack issuance:', cacheError);
    });

    try {
      await db.households.update(id, {
        stubIssued: true,
        stubIssuedAt: issuedAt,
        updatedAt: issuedAt,
      });
    } catch (localError) {
      console.warn('Cloud stub issue succeeded, but local cache update failed:', localError);
    }

    notifyHouseholdChanges();
    notifyReliefHistoryChanged();
    return { ...data, stub_code: issueRecord.stub_code || issueCode, issuedAt };
  } catch (err) {
    if (isNetworkFailure(err)) {
      await queuePendingMutation('ISSUE_STUB', 'households', {
        householdId: id,
        stubCode: issueCode,
        issuedAt,
        eventId,
      });
      await db.relief_goods_stubs.put({
        id: `offline-${issueCode}`,
        household_id: id,
        event_id: eventId || null,
        stub_code: issueCode,
        stub_issued: true,
        stub_issued_at: issuedAt,
        created_at: issuedAt,
      }).catch((cacheError) => {
        console.warn('Could not cache offline relief pack issuance:', cacheError);
      });
      notifyHouseholdChanges();
      notifyReliefHistoryChanged();
      return { id, stub_code: issueCode, stub_issued: true, issuedAt, isOffline: true };
    }

    if (cloudHouseholdUpdated && previousCloudHousehold) {
      const { error: rollbackError } = await supabase
        .from('households')
        .update({
          stub_issued: previousCloudHousehold.stub_issued,
          stub_issued_at: previousCloudHousehold.stub_issued_at,
        })
        .eq('id', id);
      if (rollbackError) {
        console.error('Could not roll back household stub status after issuance failed:', rollbackError);
      }
    }

    if (previousLocalHousehold) {
      try {
        await db.households.update(id, {
          stubIssued: previousLocalHousehold.stubIssued,
          stubIssuedAt: previousLocalHousehold.stubIssuedAt,
          updatedAt: previousLocalHousehold.updatedAt,
        });
      } catch (localError) {
        console.error('Could not restore local household stub status after issuance failed:', localError);
      }
    }

    notifyHouseholdChanges();
    throw err;
  }
}

/**
 * Check-in an existing household into an evacuation center & room for a disaster event
 */
export async function checkInHousehold({ householdId, centerId, roomId, roomName = null, eventId = null }) {
  const { data: existingPlacement, error: existingPlacementError } = await supabase
    .from('room_placements')
    .select('id')
    .eq('household_id', householdId)
    .eq('event_id', eventId)
    .eq('status', 'Evacuated')
    .maybeSingle();

  if (existingPlacementError) throw existingPlacementError;
  if (existingPlacement) throw new Error('This household is already checked into the selected operation.');

  let resolvedRoomId = roomId;
  if (!resolvedRoomId && roomName) {
    const { data: existingRoom, error: roomLookupError } = await supabase
      .from('rooms')
      .select('id')
      .eq('center_id', centerId)
      .eq('room_name', roomName)
      .maybeSingle();

    if (roomLookupError) throw roomLookupError;
    if (existingRoom) {
      resolvedRoomId = existingRoom.id;
    } else {
      const { data: newRoom, error: createRoomError } = await supabase
        .from('rooms')
        .insert({ center_id: centerId, room_name: roomName, capacity_individuals: 30 })
        .select('id')
        .single();

      if (createRoomError) throw createRoomError;
      resolvedRoomId = newRoom.id;
    }
  }

  if (!centerId || !resolvedRoomId) throw new Error('Select an evacuation center and room before checking in.');

  const { data: placement, error: placementError } = await supabase
    .from('room_placements')
    .insert({
      household_id: householdId,
      center_id: centerId,
      room_id: resolvedRoomId,
      event_id: eventId,
      status: 'Evacuated',
      check_in_at: new Date().toISOString(),
    })
    .select('id')
    .single();

  if (placementError) throw placementError;

  const { error: hErr } = await supabase
    .from('households')
    .update({
      center_id: centerId,
      room_id: resolvedRoomId,
      evacuee_status: 'Active',
      updated_at: new Date().toISOString(),
    })
    .eq('id', householdId);

  if (hErr) {
    const { error: rollbackError } = await supabase
      .from('room_placements')
      .delete()
      .eq('id', placement.id);
    if (rollbackError) console.error('Could not roll back failed check-in placement:', rollbackError);
    throw hErr;
  }

  notifyHouseholdChanges();
  return { success: true };
}

/**
 * Decamp / Check-out a household from an evacuation center
 */
/**
 * Transfer an active/evacuated household to a new evacuation center and/or room
 */
export async function transferHouseholdRoom({
  householdId,
  eventId = null,
  centerId,
  centerName = null,
  roomId = null,
  roomName = null,
  assignRoomLater = false,
  householdSnapshot = null,
}) {
  if (!householdId) throw new Error('Household ID is required for transfer.');
  if (!centerId) throw new Error('Target evacuation center is required.');

  const cleanRoomName = String(roomName || '').trim();
  const isRoomlessTransfer = Boolean(
    assignRoomLater ||
    (!roomId && cleanRoomName.toLowerCase() === 'unassigned')
  );
  if (!isRoomlessTransfer && !roomId && !cleanRoomName) {
    throw new Error('Target room is required.');
  }

  const now = new Date().toISOString();

  // 1. Immediately update Dexie locally (households + household_details) so UI responds everywhere
  let localResolvedRoomId = isRoomlessTransfer ? null : (roomId || null);
  let resolvedCenterName = centerName || '';
  let resolvedRoomName = isRoomlessTransfer ? 'Unassigned' : cleanRoomName;
  let localUpdated = false;
  let localOriginalHousehold = null;
  let localOriginalDetail = null;
  try {
    const existing = await db.households.get(householdId);
    const detailEntry = await db.household_details.get(householdId);
    localOriginalHousehold = existing || null;
    localOriginalDetail = detailEntry || null;
    const centerRecord = !centerName ? await db.centers.get(centerId) : null;
    resolvedCenterName = centerName || centerRecord?.displayName || centerRecord?.name || existing?.center || householdSnapshot?.center || 'Assigned Center';
    resolvedRoomName = isRoomlessTransfer
      ? 'Unassigned'
      : (cleanRoomName || existing?.room || householdSnapshot?.room || 'Assigned Room');

    if (!isRoomlessTransfer && !localResolvedRoomId && resolvedRoomName && resolvedRoomName !== 'Unassigned') {
      const localRooms = await db.rooms.where('centerId').equals(centerId).toArray();
      localResolvedRoomId = localRooms.find((room) => room.name === resolvedRoomName)?.id || null;
    }
    if (!isRoomlessTransfer) {
      localResolvedRoomId = localResolvedRoomId || existing?.roomId || null;
    }

    const nextEvacueeStatus = isRoomlessTransfer ? 'Not Active' : 'Active';
    const nextPlacementStatus = isRoomlessTransfer ? 'Not Active' : 'Evacuated';

    const baseRow = existing || detailEntry?.data || householdSnapshot || { id: householdId };
    const updatedRow = {
      ...baseRow,
      id: householdId,
      centerId,
      center: resolvedCenterName,
      roomId: localResolvedRoomId,
      room: resolvedRoomName,
      evacueeStatus: nextEvacueeStatus,
      status: nextPlacementStatus,
      members: mapMembersToRoom(baseRow.members, localResolvedRoomId, resolvedRoomName),
      updatedAt: now,
    };

    await db.households.put(updatedRow);
    localUpdated = true;
    if (detailEntry?.data) {
      await db.household_details.put({
        id: householdId,
        data: {
          ...detailEntry.data,
          centerId,
          center: resolvedCenterName,
          roomId: localResolvedRoomId,
          room: resolvedRoomName,
          evacueeStatus: nextEvacueeStatus,
          status: nextPlacementStatus,
          members: mapMembersToRoom(detailEntry.data.members, localResolvedRoomId, resolvedRoomName),
          updatedAt: now,
        },
        updatedAt: Date.now(),
      });
    }
  } catch (e) {
    console.warn('Local Dexie transfer update error:', e);
  }

  // 2. If offline, queue mutation
  if (!isOnline()) {
    await queuePendingMutation('TRANSFER_ROOM', 'households', {
      householdId,
      eventId,
      centerId,
      centerName: resolvedCenterName,
      roomId: isRoomlessTransfer ? null : localResolvedRoomId,
      roomName: resolvedRoomName,
      assignRoomLater: isRoomlessTransfer,
    });
    if (localUpdated) notifyHouseholdChanges();
    return { success: true, centerId, roomId: isRoomlessTransfer ? null : localResolvedRoomId, roomName: resolvedRoomName, assignRoomLater: isRoomlessTransfer, isOffline: true };
  }

  // 3. Online flow with offline fallback
  try {
    if (isRoomlessTransfer) {
      await setAllHouseholdMemberRoomAssignments(householdId, null, null, { notify: false });
      let clearPlacementQuery = supabase
        .from('room_placements')
        .update({
          status: 'Decamped',
          check_out_at: now,
        })
        .eq('household_id', householdId)
        .eq('status', 'Evacuated');

      if (eventId && eventId !== 'default-active-event') {
        clearPlacementQuery = clearPlacementQuery.or(`event_id.eq.${eventId},event_id.is.null`);
      }

      const { error: clearPlacementError } = await clearPlacementQuery;
      if (clearPlacementError) throw clearPlacementError;

      const { error: householdError } = await supabase
        .from('households')
        .update({
          center_id: centerId,
          room_id: null,
          evacuee_status: 'Not Active',
          updated_at: now,
        })
        .eq('id', householdId);

      if (householdError) throw householdError;

      notifyHouseholdChanges();
      return { success: true, centerId, roomId: null, assignRoomLater: true };
    }

    let resolvedRoomId = roomId;
    if (!resolvedRoomId && cleanRoomName) {
      const { data: existingRoom, error: roomLookupError } = await supabase
        .from('rooms')
        .select('id')
        .eq('center_id', centerId)
        .eq('room_name', cleanRoomName)
        .maybeSingle();

      if (roomLookupError) throw roomLookupError;
      if (existingRoom) {
        resolvedRoomId = existingRoom.id;
      } else {
        const { data: newRoom, error: createRoomError } = await supabase
          .from('rooms')
          .insert({ center_id: centerId, room_name: cleanRoomName, capacity_individuals: 30 })
          .select('id')
          .single();
        if (createRoomError) throw createRoomError;
        resolvedRoomId = newRoom.id;
      }
    }

    if (!resolvedRoomId) throw new Error('Target room is required.');

    await setAllHouseholdMemberRoomAssignments(householdId, resolvedRoomId, resolvedRoomName, { notify: false });

    const placementPatch = {
      center_id: centerId,
      room_id: resolvedRoomId,
      status: 'Evacuated',
      check_in_at: now,
    };
    if (eventId && eventId !== 'default-active-event') {
      placementPatch.event_id = eventId;
    }

    let placementQuery = supabase
      .from('room_placements')
      .update(placementPatch)
      .eq('household_id', householdId)
      .eq('status', 'Evacuated');

    if (eventId && eventId !== 'default-active-event') {
      placementQuery = placementQuery.or(`event_id.eq.${eventId},event_id.is.null`);
    }

    const { data: updatedPlacements, error: placementError } = await placementQuery.select('id');
    if (placementError) throw placementError;

    if (!updatedPlacements || updatedPlacements.length === 0) {
      const { error: insertPlacementError } = await supabase
        .from('room_placements')
        .insert({
          household_id: householdId,
          center_id: centerId,
          room_id: resolvedRoomId,
          event_id: eventId && eventId !== 'default-active-event' ? eventId : null,
          status: 'Evacuated',
          check_in_at: now,
        });
      if (insertPlacementError) throw insertPlacementError;
    }

    const { error: householdError } = await supabase
      .from('households')
      .update({
        center_id: centerId,
        room_id: resolvedRoomId,
        evacuee_status: 'Active',
        updated_at: now,
      })
      .eq('id', householdId);

    if (householdError) throw householdError;

    notifyHouseholdChanges();
    return { success: true, centerId, roomId: resolvedRoomId };
  } catch (cloudErr) {
    if (!isNetworkFailure(cloudErr)) {
      if (localUpdated) {
        try {
          if (localOriginalHousehold) {
            await db.households.put(localOriginalHousehold);
          } else {
            await db.households.delete(householdId);
          }
          if (localOriginalDetail) await db.household_details.put(localOriginalDetail);
          notifyHouseholdChanges();
        } catch (rollbackError) {
          console.warn('Could not roll back local household transfer after cloud failure:', rollbackError);
        }
      }
      throw cloudErr;
    }
    console.warn('Cloud transfer failed, queued offline mutation:', cloudErr);
    await queuePendingMutation('TRANSFER_ROOM', 'households', {
      householdId,
      eventId,
      centerId,
      centerName: resolvedCenterName,
      roomId: isRoomlessTransfer ? null : (localResolvedRoomId || roomId),
      roomName: resolvedRoomName,
      assignRoomLater: isRoomlessTransfer,
    });
    notifyHouseholdChanges();
    return { success: true, centerId, roomId: isRoomlessTransfer ? null : roomId, assignRoomLater: isRoomlessTransfer, isOffline: true };
  }
}

export async function decampHousehold(householdId, eventId = null, terminalStatus = 'Decamped') {
  const decampedAt = new Date().toISOString();
  const storedStatus = terminalStatus === 'Returned Home' ? 'Returned Home' : 'Decamped';
  const updateLocalTerminalStatus = async () => {
    await updateCachedAllMemberRooms(householdId, null, null);
    const household = await db.households.get(householdId).catch(() => null);
    if (household) {
      await db.households.update(householdId, {
        evacueeStatus: storedStatus,
        evacueeStatusRaw: storedStatus,
        status: storedStatus,
        roomId: null,
        room: 'Unassigned',
        updatedAt: decampedAt,
      });
    }
    const detail = await db.household_details.get(householdId).catch(() => null);
    if (detail?.data) {
      await db.household_details.put({
        ...detail,
        data: {
          ...detail.data,
          evacueeStatus: storedStatus,
          evacueeStatusRaw: storedStatus,
          status: storedStatus,
          roomId: null,
          room: 'Unassigned',
          members: mapMembersToRoom(detail.data.members, null, null),
          updatedAt: decampedAt,
        },
        updatedAt: Date.now(),
      });
    }
  };

  if (!isOnline()) {
    await updateLocalTerminalStatus();
    await queuePendingMutation('DECAMP_HOUSEHOLD', 'households', {
      householdId,
      eventId,
      decampedAt,
      terminalStatus: storedStatus,
    });
    notifyHouseholdChanges();
    return { success: true, isOffline: true };
  }

  const { error: memberRoomError } = await supabase
    .from('household_members')
    .update({ room_id: null })
    .eq('household_id', householdId);
  if (memberRoomError) throw memberRoomError;

  let placementUpdate = supabase
    .from('room_placements')
    .update({
      status: 'Decamped',
      check_out_at: decampedAt,
    })
    .eq('household_id', householdId)
    .eq('status', 'Evacuated');

  if (eventId) placementUpdate = placementUpdate.eq('event_id', eventId);
  const { error: placementError } = await placementUpdate;
  if (placementError) throw placementError;

  const { error: hErr } = await supabase
    .from('households')
    .update({
      evacuee_status: storedStatus,
      room_id: null,
      updated_at: decampedAt,
    })
    .eq('id', householdId);

  if (hErr) throw hErr;

  await updateLocalTerminalStatus();
  notifyHouseholdChanges();
  return { success: true };
}

/**
 * Fast search of the household masterlist (for intake and search-before-register)
 */
export async function searchMasterHouseholds(query = '', centersList = []) {
  if (!query || !query.trim()) return [];
  const clean = query.trim();

  try {
    const { data, error } = await supabase
      .from('households')
      .select(HOUSEHOLD_SUMMARY_SELECT)
      .or(`head_name.ilike.%${clean}%,household_code.ilike.%${clean}%,barangay.ilike.%${clean}%`)
      .limit(20);

    if (error) throw error;
    return (data || []).map((row) => normalizeHousehold(row, centersList));
  } catch (err) {
    console.warn('Masterlist search error:', err);
    return [];
  }
}


/**
 * Permanently delete a household and all its related records.
 * Related household records are removed before deleting the household row.
 */
export async function deleteHousehold(householdId) {
  if (!householdId) throw new Error('No household ID provided.');

  if (!isOnline()) {
    const pendingRows = await db.pending_mutations.toArray().catch(() => []);
    const householdKey = String(householdId);
    const relatedMutations = pendingRows.filter((mutation) => {
      const payload = mutation.payload || {};
      return [payload.householdId, payload.id, payload.tempId, payload.logData?.householdId, payload.formData?.id]
        .some((value) => value != null && String(value) === householdKey);
    });
    const isPendingCreate = relatedMutations.some((mutation) => mutation.type === 'CREATE_HOUSEHOLD');

    await db.pending_mutations.bulkDelete(relatedMutations.map((mutation) => mutation.id));
    if (!isPendingCreate) {
      await queuePendingMutation('DELETE_HOUSEHOLD', 'households', { householdId });
    }
    await Promise.all([
      db.households.delete(householdId),
      db.household_details.delete(householdId),
      db.monitoring_logs.where('householdId').equals(householdId).delete(),
      db.relief_goods_stubs.where('household_id').equals(householdId).delete(),
    ]);
    notifyHouseholdChanges();
    return { id: householdId, isOffline: true, deletedLocally: true };
  }

  // Delete members (cascade handles member_profiles via FK if set, otherwise manual)
  const { error: membersError } = await supabase
    .from('household_members')
    .delete()
    .eq('household_id', householdId);
  if (membersError) throw membersError;

  // Delete household profile
  const { error: profileError } = await supabase
    .from('household_profiles')
    .delete()
    .eq('household_id', householdId);
  if (profileError) throw profileError;

  const { error: roomPlacementError } = await supabase
    .from('room_placements')
    .delete()
    .eq('household_id', householdId);
  if (roomPlacementError) throw roomPlacementError;

  const { error: reliefError } = await supabase
    .from('relief_goods_stubs')
    .delete()
    .eq('household_id', householdId);
  if (reliefError) throw reliefError;

  const { error: logsError } = await supabase
    .from('monitoring_logs')
    .delete()
    .eq('household_id', householdId);
  if (logsError) throw logsError;

  // Delete the household itself
  const { error: householdError } = await supabase
    .from('households')
    .delete()
    .eq('id', householdId);
  if (householdError) throw householdError;

  await Promise.all([
    db.households.delete(householdId),
    db.household_details.delete(householdId),
    db.monitoring_logs.where('householdId').equals(householdId).delete(),
    db.relief_goods_stubs.where('household_id').equals(householdId).delete(),
  ]);
  notifyHouseholdChanges();
}
