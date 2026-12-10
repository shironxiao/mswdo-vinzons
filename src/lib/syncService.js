import { supabase } from './supabase.js';
import {
  db,
  isOnline,
  getPendingMutations,
  removePendingMutation,
  markPendingMutationFailed,
  getPendingMutationsCount,
  getSyncMeta,
  setSyncMeta,
  notifySyncQueueChanged,
  SYNC_QUEUE_EVENT,
} from './offlineDb.js';
import {
  HOUSEHOLD_DETAIL_SELECT,
  normalizeHousehold,
  VINZONS_BARANGAYS,
  syncHouseholdMemberRoomAssignments,
  setAllHouseholdMemberRoomAssignments,
  persistReliefStubIssue,
  RELIEF_HISTORY_CHANGED_EVENT,
} from './householdService.js';
import { fetchBarangayEvacuationAssignments } from './barangayEvacuationAssignments.js';
import { cacheEvacuationCenters } from './evacuationCenters.js';
import { normalizeMonitoringLog, notifyMonitoringLogsChanged } from './monitoringService.js';
import { getCachedActiveEvent } from './evacuationEventService.js';

let isSyncing = false;
let lastSyncError = null;

const SYNC_STATE_EVENT = 'vinzons-sync-state-changed';

function notifySyncState() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT));
  }
}

function replaceValueDeep(value, oldId, newId) {
  if (value === oldId) return newId;
  if (Array.isArray(value)) return value.map((item) => replaceValueDeep(item, oldId, newId));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    replaceValueDeep(item, oldId, newId),
  ]));
}

function findTemporaryHouseholdIds(value, found = new Set()) {
  if (typeof value === 'string' && value.startsWith('temp-hh-')) found.add(value);
  else if (Array.isArray(value)) value.forEach((item) => findTemporaryHouseholdIds(item, found));
  else if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => findTemporaryHouseholdIds(item, found));
  }
  return found;
}

async function remapQueuedHouseholdId(pendingList, tempId, householdId, currentMutationId) {
  for (const mutation of pendingList) {
    if (mutation.id <= currentMutationId || mutation.type === 'CREATE_HOUSEHOLD') continue;
    if (!findTemporaryHouseholdIds(mutation.payload).has(tempId)) continue;

    const nextPayload = replaceValueDeep(mutation.payload, tempId, householdId);
    mutation.payload = nextPayload;
    await db.pending_mutations.update(mutation.id, { payload: nextPayload });
  }

  const localDetails = await db.household_details.get(tempId).catch(() => null);
  if (localDetails) {
    await db.household_details.delete(tempId);
    await db.household_details.put({ ...localDetails, id: householdId });
  }
  await db.monitoring_logs.where('householdId').equals(tempId)
    .modify((row) => { row.householdId = householdId; });
  await db.relief_goods_stubs.where('household_id').equals(tempId)
    .modify((row) => { row.household_id = householdId; });
}

/**
 * Push pending local mutations to Supabase in FIFO order
 */
export async function flushPendingMutations() {
  if (!isOnline()) return { flushed: 0, pending: await getPendingMutationsCount() };

  const pendingList = await getPendingMutations();
  if (pendingList.length === 0) return { flushed: 0, pending: 0 };

  let flushedCount = 0;
  let discardedCount = 0;
  const failures = [];

  // Remove orphaned edits from older app sessions. A temporary household ID
  // is only valid while its CREATE_HOUSEHOLD mutation (and local row) exist.
  // Once both are gone, retrying these edits can only fail UUID validation.
  const queuedCreates = new Set(pendingList
    .filter((mutation) => mutation.type === 'CREATE_HOUSEHOLD')
    .map((mutation) => String(mutation.payload?.tempId || '')));
  for (const mutation of pendingList) {
    if (mutation.type === 'CREATE_HOUSEHOLD') continue;
    const referencedTempIds = findTemporaryHouseholdIds(mutation.payload);
    for (const tempId of referencedTempIds) {
      const mappedId = await getSyncMeta(`household_id_map:${tempId}`);
      if (mappedId) {
        await remapQueuedHouseholdId(pendingList, tempId, mappedId, 0);
        mutation.payload = replaceValueDeep(mutation.payload, tempId, mappedId);
        await db.pending_mutations.update(mutation.id, { payload: mutation.payload });
      }
    }
  }

  for (const mutation of pendingList) {
    if (mutation.type === 'CREATE_HOUSEHOLD') continue;
    const tempRefs = [...findTemporaryHouseholdIds(mutation.payload)];
    if (!tempRefs.length) continue;
    const hasLiveReference = await Promise.all(tempRefs.map(async (tempId) => (
      queuedCreates.has(tempId) || Boolean(await db.households.get(tempId).catch(() => null))
    )));
    if (!hasLiveReference.some(Boolean)) {
      await removePendingMutation(mutation.id);
      discardedCount += 1;
    }
  }

  for (const item of pendingList) {
    if (!await db.pending_mutations.get(item.id)) continue;
    try {
      const { type, payload } = item;

      if (type === 'CREATE_HOUSEHOLD') {
        // 1. Resolve room if needed
        let roomId = payload.roomId || null;
        if (payload.centerId && payload.room && payload.room !== 'Unassigned' && !roomId) {
          const { data: existingRoom } = await supabase
            .from('rooms')
            .select('id')
            .eq('center_id', payload.centerId)
            .eq('room_name', payload.room)
            .maybeSingle();

          if (existingRoom) {
            roomId = existingRoom.id;
          } else {
            const { data: newRoom } = await supabase
              .from('rooms')
              .insert({ center_id: payload.centerId, room_name: payload.room, capacity_individuals: 30 })
              .select('id')
              .maybeSingle();
            if (newRoom) roomId = newRoom.id;
          }
        }

        // 2. Insert into Supabase
        const { data: insertedH, error: hError } = await supabase
          .from('households')
          .insert({
            household_code: payload.householdCode,
            head_name: payload.head,
            head_age: Number(payload.age) || 35,
            head_sex: payload.sex || 'Male',
            head_occupation: payload.headOccupation || null,
            barangay: payload.barangay || 'Unassigned',
            purok: payload.purok || 'Unassigned',
            evacuee_status: payload.centerId && roomId ? 'Active' : 'Not Active',
            vulnerabilities: Array.isArray(payload.vulnerabilities) ? payload.vulnerabilities : [],
            center_id: payload.centerId || null,
            room_id: roomId,
            stub_code: payload.stubCode,
            stub_issued: false,
            stub_issued_at: null,
          })
          .select()
          .single();

        if (hError) throw hError;

        if (payload.tempId) {
          await setSyncMeta(`household_id_map:${payload.tempId}`, insertedH.id);
          await remapQueuedHouseholdId(pendingList, payload.tempId, insertedH.id, item.id);
        }

        // Upsert household profile
        await supabase.from('household_profiles').upsert(
          {
            household_id: insertedH.id,
            monthly_income: payload.monthlyIncome ? Number(payload.monthlyIncome) : null,
            has_worked_dole: payload.hasWorkedDole ?? null,
            dole_employment_year: payload.doleEmploymentYear ? Number(payload.doleEmploymentYear) : null,
            has_received_government_assistance: payload.hasReceivedGovernmentAssistance ?? null,
            gov_assistance_availed: Array.isArray(payload.govAssistanceAvailed) ? payload.govAssistanceAvailed : [],
            government_assistance_year: payload.governmentAssistanceYear ? Number(payload.governmentAssistanceYear) : null,
            has_received_relief_assistance: payload.hasReceivedReliefAssistance ?? null,
            other_income_source: payload.otherIncomeSource || null,
            flood_depth_level: payload.floodDepthLevel || null,
            characteristics_remarks: payload.characteristicsRemarks || null,
          },
          { onConflict: 'household_id' }
        );

        // Keep the head in the member table so every evacuee has a stable member ID.
        const headName = String(payload.head || '').trim();
        const membersWithNames = (Array.isArray(payload.members) ? payload.members : [])
          .filter((member) => member && String(member.name || '').trim());
        const otherMembers = membersWithNames.filter((member) =>
          !member.isHead &&
          String(member.relationship || '').trim().toLowerCase() !== 'head' &&
          String(member.name || '').trim().toLowerCase() !== headName.toLowerCase()
        );
        const memberRows = otherMembers.map((m) => ({
            household_id: insertedH.id,
            full_name: m.name.trim(),
            age: Number(m.ageValue ?? m.age) || 0,
            age_value: Number(m.ageValue ?? m.age) || 0,
            age_unit: m.ageUnit || 'Years',
            sex: m.sex || 'Female',
            relationship_to_head: m.relationship || 'MEMBER',
            occupation: m.occupation || null,
            is_household_head: false,
            room_id: m.roomId || null,
            vulnerabilities: Array.isArray(m.vulnerabilities) ? m.vulnerabilities : [],
          }));
        if (memberRows.length > 0) {
          const { error: memberInsertError } = await supabase
            .from('household_members')
            .insert(memberRows);
          if (memberInsertError) throw memberInsertError;
        }

        // Online registration also creates an operation-scoped placement.
        // Without it, a synced household exists in the masterlist but is
        // missing from the active center, monitoring, and relief views.
        if (insertedH.center_id && roomId) {
          const cachedEvent = getCachedActiveEvent();
          const eventId = payload.eventId || (
            cachedEvent?.status === 'Active' && cachedEvent.id !== 'default-active-event'
              ? cachedEvent.id
              : null
          );
          let existingPlacementQuery = supabase
            .from('room_placements')
            .select('id')
            .eq('household_id', insertedH.id)
            .eq('center_id', insertedH.center_id)
            .eq('room_id', roomId)
            .eq('status', 'Evacuated');
          existingPlacementQuery = eventId
            ? existingPlacementQuery.eq('event_id', eventId)
            : existingPlacementQuery.is('event_id', null);
          const { data: existingPlacements, error: placementLookupError } = await existingPlacementQuery.limit(1);
          if (placementLookupError) throw placementLookupError;

          if (!existingPlacements?.length) {
            const { error: placementInsertError } = await supabase.from('room_placements').insert({
              household_id: insertedH.id,
              center_id: insertedH.center_id,
              room_id: roomId,
              event_id: eventId,
              status: 'Evacuated',
              check_in_at: new Date().toISOString(),
            });
            if (placementInsertError) throw placementInsertError;
          }
        }

        // Update local Dexie record to replace temp id with server id
        if (payload.tempId) {
          await db.households.delete(payload.tempId);
        }
        await db.households.put({
          id: insertedH.id,
          householdCode: insertedH.household_code,
          headName: insertedH.head_name,
          age: insertedH.head_age,
          sex: insertedH.head_sex,
          occupation: insertedH.head_occupation,
          barangay: insertedH.barangay,
          purok: insertedH.purok,
          centerId: insertedH.center_id,
          roomId: insertedH.room_id,
          evacueeStatus: insertedH.evacuee_status,
          stubIssued: insertedH.stub_issued,
          stubCode: insertedH.stub_code,
          updatedAt: new Date().toISOString(),
        });
      } else if (type === 'ISSUE_STUB') {
        const { householdId, stubCode, issuedAt, eventId } = payload;
        const { error: householdUpdateError } = await supabase
          .from('households')
          .update({
            stub_issued: true,
            stub_issued_at: issuedAt,
            updated_at: issuedAt,
          })
          .eq('id', householdId)
          .select('id')
          .single();
        if (householdUpdateError) throw householdUpdateError;

        const issueRecord = await persistReliefStubIssue({ householdId, eventId, stubCode, issuedAt });
        await db.relief_goods_stubs.delete(`offline-${stubCode}`);
        await db.relief_goods_stubs.put({
          id: issueRecord.id,
          household_id: householdId,
          event_id: eventId || null,
          stub_code: issueRecord.stub_code || stubCode,
          stub_issued: true,
          stub_issued_at: issuedAt,
          created_at: issuedAt,
        });

        // Update local Dexie
        const localHH = await db.households.get(householdId);
        if (localHH) {
          await db.households.update(householdId, {
            stubIssued: true,
            stubIssuedAt: issuedAt,
            updatedAt: issuedAt,
          });
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(RELIEF_HISTORY_CHANGED_EVENT));
        }
      } else if (type === 'DECAMP_HOUSEHOLD') {
        const { householdId, eventId, decampedAt, terminalStatus = 'Decamped' } = payload;
        const { error: membersError } = await supabase
          .from('household_members')
          .update({ room_id: null })
          .eq('household_id', householdId);
        if (membersError) throw membersError;

        let placementQuery = supabase
          .from('room_placements')
          .update({ status: 'Decamped', check_out_at: decampedAt || new Date().toISOString() })
          .eq('household_id', householdId)
          .eq('status', 'Evacuated');
        if (eventId) placementQuery = placementQuery.eq('event_id', eventId);
        const { error: placementError } = await placementQuery;
        if (placementError) throw placementError;

        const { error: householdError } = await supabase
          .from('households')
          .update({
            evacuee_status: terminalStatus === 'Returned Home' ? 'Returned Home' : 'Decamped',
            room_id: null,
            updated_at: decampedAt || new Date().toISOString(),
          })
          .eq('id', householdId);
        if (householdError) throw householdError;

        const localHousehold = await db.households.get(householdId);
        if (localHousehold) {
          await db.households.update(householdId, {
            evacueeStatus: terminalStatus === 'Returned Home' ? 'Returned Home' : 'Decamped',
            evacueeStatusRaw: terminalStatus === 'Returned Home' ? 'Returned Home' : 'Decamped',
            status: terminalStatus === 'Returned Home' ? 'Returned Home' : 'Decamped',
            roomId: null,
            room: 'Unassigned',
            updatedAt: decampedAt || new Date().toISOString(),
          });
        }
      } else if (type === 'DELETE_HOUSEHOLD') {
        const { householdId } = payload;
        const deleteByHousehold = async (table) => {
          const { error } = await supabase.from(table).delete().eq('household_id', householdId);
          if (error) throw error;
        };
        await deleteByHousehold('household_members');
        await deleteByHousehold('household_profiles');
        await deleteByHousehold('room_placements');
        await deleteByHousehold('relief_goods_stubs');
        await deleteByHousehold('monitoring_logs');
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
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('vinzons-households-changed'));
        }
      } else if (type === 'TRANSFER_ROOM') {
        const { householdId, centerId, centerName, roomId, roomName, eventId, assignRoomLater } = payload;
        const cleanRoomName = String(roomName || '').trim();
        const isRoomlessTransfer = Boolean(
          assignRoomLater ||
          (!roomId && cleanRoomName.toLowerCase() === 'unassigned')
        );
        const now = new Date().toISOString();

        if (isRoomlessTransfer) {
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

          const { error: clearErr } = await clearPlacementQuery;
          if (clearErr) throw clearErr;

          const { error: hhUpdateErr } = await supabase
            .from('households')
            .update({
              center_id: centerId,
              room_id: null,
              evacuee_status: 'Not Active',
              updated_at: now,
            })
            .eq('id', householdId);
          if (hhUpdateErr) throw hhUpdateErr;

          await setAllHouseholdMemberRoomAssignments(householdId, null);

          const localHH = await db.households.get(householdId);
          if (localHH) {
            await db.households.update(householdId, {
              centerId,
              ...(centerName ? { center: centerName } : {}),
              roomId: null,
              room: 'Unassigned',
              evacueeStatus: 'Not Active',
              status: 'Not Active',
              updatedAt: now,
            });
          }
        } else {
          let resolvedRoomId = roomId;
          if (!resolvedRoomId && cleanRoomName) {
            const { data: existingRoom, error: roomLookupErr } = await supabase
              .from('rooms')
              .select('id')
              .eq('center_id', centerId)
              .eq('room_name', cleanRoomName)
              .maybeSingle();
            if (roomLookupErr) throw roomLookupErr;
            if (existingRoom) {
              resolvedRoomId = existingRoom.id;
            } else {
              const { data: newRoom, error: createRoomErr } = await supabase
                .from('rooms')
                .insert({ center_id: centerId, room_name: cleanRoomName, capacity_individuals: 30 })
                .select('id')
                .single();
              if (createRoomErr) throw createRoomErr;
              resolvedRoomId = newRoom.id;
            }
          }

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

          const { data: updatedPlacements, error: placementErr } = await placementQuery.select('id');
          if (placementErr) throw placementErr;

          if (!updatedPlacements || updatedPlacements.length === 0) {
            const { error: insertPlacementErr } = await supabase
              .from('room_placements')
              .insert({
                household_id: householdId,
                center_id: centerId,
                room_id: resolvedRoomId,
                event_id: eventId && eventId !== 'default-active-event' ? eventId : null,
                status: 'Evacuated',
                check_in_at: now,
              });
            if (insertPlacementErr) throw insertPlacementErr;
          }

          const { error: hhUpdateErr } = await supabase
            .from('households')
            .update({
              center_id: centerId,
              room_id: resolvedRoomId,
              evacuee_status: 'Active',
              updated_at: now,
            })
            .eq('id', householdId);
          if (hhUpdateErr) throw hhUpdateErr;

          await setAllHouseholdMemberRoomAssignments(householdId, resolvedRoomId, roomName);

          const localHH = await db.households.get(householdId);
          if (localHH) {
            await db.households.update(householdId, {
              centerId,
              ...(centerName ? { center: centerName } : {}),
              roomId: resolvedRoomId,
              room: cleanRoomName || localHH.room,
              evacueeStatus: 'Active',
              status: 'Evacuated',
              updatedAt: now,
            });
          }
        }
      } else if (type === 'UPDATE_HOUSEHOLD') {
        const { id, formData, preservePlacement } = payload;
        const now = new Date().toISOString();
        const centerId = formData.centerId || null;
        let roomId = formData.roomId || null;

        if (!roomId && !preservePlacement && centerId && formData.room && formData.room !== 'Unassigned') {
          const { data: existingRoom, error: roomLookupError } = await supabase
            .from('rooms')
            .select('id')
            .eq('center_id', centerId)
            .eq('room_name', formData.room)
            .maybeSingle();
          if (roomLookupError) throw roomLookupError;
          if (existingRoom) {
            roomId = existingRoom.id;
          } else {
            const { data: newRoom, error: createRoomError } = await supabase
              .from('rooms')
              .insert({ center_id: centerId, room_name: formData.room, capacity_individuals: 30 })
              .select('id')
              .maybeSingle();
            if (createRoomError) throw createRoomError;
            if (!newRoom) throw new Error(`Could not create room "${formData.room}".`);
            roomId = newRoom.id;
          }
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
            previousPlacement.center_id !== centerId ||
            previousPlacement.room_id !== roomId;
        }

        const updatePayload = {
          head_name: formData.head,
          head_age: Number(formData.age) || 35,
          head_sex: formData.sex || 'Male',
          head_occupation: formData.headOccupation || null,
          barangay: formData.barangay || 'Unassigned',
          purok: formData.purok || 'Unassigned',
          vulnerabilities: Array.isArray(formData.vulnerabilities) ? formData.vulnerabilities : [],
          updated_at: now,
        };
        const requestedStatus = String(formData.evacueeStatus || '').trim().toLowerCase();
        if (!preservePlacement) {
          updatePayload.center_id = centerId;
          updatePayload.room_id = roomId;
          updatePayload.evacuee_status = ['decamped', 'returned home'].includes(requestedStatus)
            ? (requestedStatus === 'returned home' ? 'Returned Home' : 'Decamped')
            : (centerId && roomId ? 'Active' : 'Not Active');
        } else if (['decamped', 'returned home'].includes(requestedStatus)) {
          updatePayload.evacuee_status = requestedStatus === 'returned home' ? 'Returned Home' : 'Decamped';
        }

        const { error: updErr } = await supabase
          .from('households')
          .update(updatePayload)
          .eq('id', id);
        if (updErr) throw updErr;
        if (['decamped', 'returned home'].includes(requestedStatus)) {
          const { error: placementError } = await supabase
            .from('room_placements')
            .update({ status: 'Decamped', check_out_at: now })
            .eq('household_id', id)
            .eq('status', 'Evacuated');
          if (placementError) throw placementError;
        }
        if (memberPlacementChanged) {
          await setAllHouseholdMemberRoomAssignments(id, roomId, formData.room || null);
        }
      } else if (type === 'UPDATE_MEMBER_ROOMS') {
        await syncHouseholdMemberRoomAssignments(payload.householdId, payload.assignments);
      } else if (type === 'LOG_MONITORING') {
        const { logData } = payload;
        const { data: insertedLog, error: logErr } = await supabase
          .from('monitoring_logs')
          .insert({
            household_id: logData.householdId,
            center_id: logData.centerId,
            room_id: logData.roomId || null,
            monitoring_interval: logData.monitoringInterval || 'Every 2-3 hours',
            checked_by: logData.checkedBy || 'MSWDO Staff',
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

        if (logErr) throw logErr;

        const localHousehold = await db.households.get(logData.householdId).catch(() => null);
        if (payload.tempId) {
          await db.monitoring_logs.delete(payload.tempId);
        }
        if (insertedLog) {
          const normalizedLog = {
            ...normalizeMonitoringLog(insertedLog),
            headName: localHousehold?.headName || 'Household',
            householdCode: localHousehold?.householdCode || 'HH',
            center: localHousehold?.center || 'Unassigned Center',
            room: localHousehold?.room || 'Unassigned',
          };
          await db.monitoring_logs.put({
            id: normalizedLog.id,
            householdId: normalizedLog.householdId,
            centerId: normalizedLog.centerId,
            roomId: normalizedLog.roomId,
            createdAt: normalizedLog.createdAt,
            raw: normalizedLog,
          });
          notifyMonitoringLogsChanged();
        }
      }

      await removePendingMutation(item.id);
      flushedCount += 1;
    } catch (err) {
      console.warn('Failed to flush mutation:', item, err);
      const message = err.message || String(err);
      const duplicate = err.code === '23505' || /duplicate|already exists|unique constraint/i.test(message);
      failures.push({ id: item.id, type: item.type, payload: item.payload, error: message, duplicate });
      await markPendingMutationFailed(item.id, message);
      // Stop sequential execution on severe network failure so order is preserved
      break;
    }
  }

  notifySyncQueueChanged();
  return { flushed: flushedCount, discarded: discardedCount, pending: await getPendingMutationsCount(), failures };
}

/**
 * Pull latest data from Supabase cloud into Dexie (centers, rooms, scoped households)
 */
export async function pullCloudData(options = {}) {
  if (!isOnline()) return { success: false, reason: 'offline' };

  const { centerId = null } = options;

  try {
    // 1. Pull Centers & Rooms
    const { data: centersData, error: centersErr } = await supabase
      .from('evacuation_centers')
      .select('id, name, location, capacity, total_rooms, rooms:rooms(id, room_name, capacity_individuals)');

    if (!centersErr && Array.isArray(centersData)) {
      const formattedCenters = [];
      const formattedRooms = [];

      centersData.forEach((c) => {
        formattedCenters.push({
          id: c.id,
          name: c.name,
          displayName: c.name,
          location: c.location,
          capacity: c.capacity,
          totalRooms: c.total_rooms,
          status: 'Active',
        });

        if (Array.isArray(c.rooms)) {
          c.rooms.forEach((r) => {
            formattedRooms.push({
              id: r.id,
              centerId: c.id,
              name: r.room_name,
              capacity: r.capacity_individuals,
            });
          });
        }
      });

      const centerIds = new Set(formattedCenters.map((center) => String(center.id)));
      const roomIds = new Set(formattedRooms.map((room) => String(room.id)));
      const [cachedCenters, cachedRooms] = await Promise.all([
        db.centers.toArray(),
        db.rooms.toArray(),
      ]);
      const staleCenterIds = cachedCenters
        .filter((center) => !centerIds.has(String(center.id)))
        .map((center) => center.id);
      const staleRoomIds = cachedRooms
        .filter((room) => !roomIds.has(String(room.id)))
        .map((room) => room.id);
      await db.transaction('rw', db.centers, db.rooms, async () => {
        await db.centers.bulkPut(formattedCenters);
        await db.rooms.bulkPut(formattedRooms);
        if (staleCenterIds.length) await db.centers.bulkDelete(staleCenterIds);
        if (staleRoomIds.length) await db.rooms.bulkDelete(staleRoomIds);
      });
      cacheEvacuationCenters(centersData);
    }

    // 2. Pull Households for active center (or top 500 if all centers)
    let hhQuery = supabase
      .from('households')
      .select(`
        id, household_code, head_name, head_age, head_sex, head_occupation,
        barangay, purok, evacuee_status, vulnerabilities, center_id, room_id,
        stub_code, stub_issued, stub_issued_at, created_at, updated_at,
        center:evacuation_centers!households_center_id_fkey ( id, name, location ),
        room:rooms ( id, room_name )
      `)
      .order('created_at', { ascending: false });

    if (centerId && centerId !== 'all') {
      hhQuery = hhQuery.eq('center_id', centerId);
    } else {
      hhQuery = hhQuery.limit(500);
    }

    const { data: hhData, error: hhErr } = await hhQuery;

    if (!hhErr && Array.isArray(hhData)) {
      const [cachedHouseholds, cachedRooms] = await Promise.all([
        db.households.bulkGet(hhData.map((row) => row.id)),
        db.rooms.bulkGet(hhData.map((row) => row.room_id)),
      ]);
      const localRows = hhData.map((h, index) => ({
        // The lightweight sync query does not include members or profile
        // fields. Keep those richer fields from an offline center download
        // instead of replacing the complete local household with a summary.
        ...(cachedHouseholds[index] || {}),
        id: h.id,
        householdCode: h.household_code || `HH-${String(h.id).slice(-4)}`,
        headName: h.head_name,
        name: h.head_name,
        age: h.head_age,
        sex: h.head_sex,
        occupation: h.head_occupation,
        barangay: h.barangay,
        purok: h.purok,
        centerId: h.center_id,
        center: h.center?.name || 'Unassigned Center',
        roomId: h.room_id,
        room: h.room?.room_name || cachedRooms[index]?.name || cachedHouseholds[index]?.room || 'Unassigned',
        // Database statuses such as "Present" are valid active-monitoring
        // states too. Normalize an assigned household to Active so offline
        // Center occupancy fallback includes it after a sync.
        evacueeStatus: ['Decamped', 'Returned Home'].includes(String(h.evacuee_status || '').trim())
          ? String(h.evacuee_status).trim()
          : (h.center_id && (h.room_id || cachedHouseholds[index]?.members?.some((member) => member.roomId || member.room_id)))
            ? 'Active'
            : 'Not Active',
        evacueeStatusRaw: h.evacuee_status || '',
        status: h.evacuee_status === 'Active' ? 'Evacuated' : 'Decamped',
        vulnerabilities: h.vulnerabilities || [],
        stubIssued: Boolean(h.stub_issued),
        stubCode: h.stub_code,
        stubIssuedAt: h.stub_issued_at,
        createdAt: h.created_at,
        updatedAt: h.updated_at || h.created_at,
      }));

      await db.households.bulkPut(localRows);

      // A normal bulkPut only inserts or updates rows. It never removes a
      // household that was deleted remotely, so old evacuees could reappear
      // from Dexie the next time Monitor is opened offline. Reconcile a
      // center-scoped pull (or an unscoped pull below its 500-row limit) when
      // the response is known to be complete.
      const completePull = centerId && centerId !== 'all'
        ? hhData.length < 1000
        : !centerId && hhData.length < 500;
      if (completePull) {
        const cloudIds = new Set(hhData.map((row) => String(row.id)));
        const pending = await getPendingMutations();
        const protectedIds = new Set();
        pending.forEach((mutation) => {
          const payload = mutation.payload || {};
          if (mutation.type === 'DELETE_HOUSEHOLD') return;
          [payload.householdId, payload.id, payload.tempId].forEach((id) => {
            if (id != null) protectedIds.add(String(id));
          });
        });
        const cachedRows = centerId && centerId !== 'all'
          ? await db.households.where('centerId').equals(centerId).toArray()
          : await db.households.toArray();
        const staleIds = cachedRows
          .filter((row) => !cloudIds.has(String(row.id)) && !protectedIds.has(String(row.id)))
          .map((row) => row.id);
        if (staleIds.length) {
          await db.households.bulkDelete(staleIds);
          await db.household_details.bulkDelete(staleIds);
          await Promise.all(staleIds.map((id) =>
            db.monitoring_logs.where('householdId').equals(id).delete()
          ));
        }
      }
    }

    // Record last sync timestamp
    const nowIso = new Date().toISOString();
    await setSyncMeta('last_sync_timestamp', nowIso);
    lastSyncError = null;
    return { success: true, timestamp: nowIso };
  } catch (err) {
    console.warn('Pull cloud data failed:', err);
    lastSyncError = err.message || String(err);
    return { success: false, error: lastSyncError };
  }
}

/**
 * Execute full sync (flush outbox + pull fresh cloud state)
 */
export async function syncNow(options = {}) {
  if (isSyncing) return { status: 'already_syncing' };
  if (!isOnline()) {
    return { status: 'offline', message: 'You are currently offline. Changes are saved locally on this device.' };
  }

  isSyncing = true;
  notifySyncState();

  try {
    // Phase A: Push local outbox
    const pushResult = await flushPendingMutations();

    // Phase B: Pull updates
    const pullResult = await pullCloudData(options);

    isSyncing = false;
    notifySyncState();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('vinzons-households-changed'));
    }

    return {
      status: 'success',
      flushed: pushResult.flushed,
      discarded: pushResult.discarded || 0,
      pending: pushResult.pending,
      failures: pushResult.failures || [],
      pulled: pullResult.success,
      timestamp: pullResult.timestamp || new Date().toISOString(),
    };
  } catch (err) {
    isSyncing = false;
    lastSyncError = err.message || String(err);
    notifySyncState();
    return { status: 'error', error: lastSyncError };
  }
}

/**
 * Infer the community barangay of an evacuation center from its name and location
 */
export function getCenterCommunityBarangay(center) {
  if (!center) return null;
  const loc = (center.location || '').toLowerCase();
  const name = (center.displayName || center.name || '').toLowerCase();
  const combined = `${name} ${loc}`;

  if (
    combined.includes('poblacion iii') ||
    combined.includes('poblacion 3') ||
    combined.includes('barangay iii') ||
    combined.includes('barangay 3')
  ) {
    return 'Barangay III (Poblacion)';
  }
  if (
    combined.includes('poblacion ii') ||
    combined.includes('poblacion 2') ||
    combined.includes('barangay ii') ||
    combined.includes('barangay 2')
  ) {
    return 'Barangay II (Poblacion)';
  }
  if (
    combined.includes('poblacion i') ||
    combined.includes('poblacion 1') ||
    combined.includes('barangay i') ||
    combined.includes('barangay 1')
  ) {
    return 'Barangay I (Poblacion)';
  }
  if (combined.includes('sto. domingo') || combined.includes('santo domingo')) {
    return 'Santo Domingo';
  }

  for (const b of VINZONS_BARANGAYS) {
    const bClean = b.toLowerCase().replace(/\s*\(poblacion\)/, '');
    if (combined.includes(bClean)) return b;
  }
  return null;
}

/**
 * Build the Supabase OR filter to select ALL households in the database belonging to a center
 * (via official barangay/purok assignments, center community fallback, or current center_id assignment).
 */
function buildCenterHouseholdFilterTerms(centerId, center, assignments = []) {
  const quoteVal = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const orFilters = [`center_id.eq.${quoteVal(centerId)}`];
  const centerAssignments = (assignments || []).filter(
    (a) => (a.center_ids || []).includes(centerId) || a.center_id === centerId
  );

  if (centerAssignments.length > 0) {
    centerAssignments.forEach(({ barangay, purok }) => {
      const cleanB = String(barangay || '').trim();
      const cleanP = String(purok || '').trim();
      if (!cleanB) return;
      if (!cleanP || cleanP.toLowerCase() === 'all') {
        orFilters.push(`barangay.eq.${quoteVal(cleanB)}`);
      } else {
        orFilters.push(`and(barangay.eq.${quoteVal(cleanB)},purok.eq.${quoteVal(cleanP)})`);
      }
    });
  } else {
    const fallbackB = getCenterCommunityBarangay(center);
    if (fallbackB) {
      orFilters.push(`barangay.eq.${quoteVal(fallbackB)}`);
    }
  }

  return [...new Set(orFilters)];
}

export function buildCenterHouseholdFilter(centerId, center, assignments = []) {
  return buildCenterHouseholdFilterTerms(centerId, center, assignments).join(',');
}

export async function getCenterHouseholdLatestUpdatedAt(centerId, centersList = [], assignments = null) {
  if (!centerId) return null;

  const allAssignments = assignments || await fetchBarangayEvacuationAssignments();
  const center = centersList.find((item) => item.id === centerId);
  const filterTerms = buildCenterHouseholdFilterTerms(centerId, center, allAssignments);
  const FILTER_GROUP_SIZE = 8;
  let latestUpdatedAt = null;

  for (let index = 0; index < filterTerms.length; index += FILTER_GROUP_SIZE) {
    const { data, error } = await supabase
      .from('households')
      .select('updated_at, created_at')
      .or(filterTerms.slice(index, index + FILTER_GROUP_SIZE).join(','))
      .order('updated_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(1);

    if (error) throw error;

    const updatedAt = data?.[0]?.updated_at || data?.[0]?.created_at;
    if (updatedAt && (!latestUpdatedAt || new Date(updatedAt) > new Date(latestUpdatedAt))) {
      latestUpdatedAt = updatedAt;
    }
  }

  return latestUpdatedAt;
}

/**
 * Download an entire evacuation center's data pack (rooms, assignments, all community households)
 * in lean batches with main-thread yields so low-end devices stay smooth.
 * Does NOT fetch current evacuee monitoring logs of the active operation.
 */
export async function downloadCenterOfflinePack(centerId, centersList = [], onProgress = null) {
  if (!centerId || centerId === 'all') {
    throw new Error('Select a specific evacuation center to download.');
  }
  if (!isOnline()) {
    throw new Error('You are offline. Connect to WiFi or mobile data to download center data.');
  }

  const yieldToUi = () => new Promise((resolve) => setTimeout(resolve, 0));

  onProgress?.({ percent: 5, label: 'Syncing pending local changes...' });
  await flushPendingMutations();

  // Protect any remaining pending mutations from being overwritten
  const remainingPending = await getPendingMutations();
  const protectedHouseholdIds = new Set(
    remainingPending
      .map((m) => m.payload?.householdId || m.payload?.id || m.payload?.tempId)
      .filter(Boolean)
  );
  const previousPack = await getSyncMeta(`center_pack_${centerId}`);

  // 1. Fetch barangay & purok assignments for this center
  onProgress?.({ percent: 15, label: 'Loading community assignments...' });
  const allAssignments = await fetchBarangayEvacuationAssignments();
  await yieldToUi();

  // 2. Fetch center + rooms
  onProgress?.({ percent: 25, label: 'Loading center rooms...' });
  const { data: centerData, error: centerErr } = await supabase
    .from('evacuation_centers')
    .select('id, name, location, capacity, total_rooms, rooms:rooms(id, room_name, capacity_individuals)')
    .eq('id', centerId)
    .maybeSingle();

  if (centerErr) throw centerErr;

  if (centerData) {
    await db.centers.put({
      id: centerData.id,
      name: centerData.name,
      displayName: centerData.name,
      location: centerData.location,
      capacity: centerData.capacity,
      totalRooms: centerData.total_rooms,
      status: 'Active',
    });
    if (Array.isArray(centerData.rooms)) {
      const currentRoomRows = centerData.rooms.map((r) => ({
        id: r.id,
        centerId: centerData.id,
        name: r.room_name,
        capacity: r.capacity_individuals,
      }));
      const currentRoomIds = new Set(currentRoomRows.map((room) => String(room.id)));
      const cachedRoomIds = await db.rooms.where('centerId').equals(centerId).primaryKeys();
      const staleRoomIds = cachedRoomIds.filter((id) => !currentRoomIds.has(String(id)));
      if (currentRoomRows.length) await db.rooms.bulkPut(currentRoomRows);
      if (staleRoomIds.length) await db.rooms.bulkDelete(staleRoomIds);
    }
    cacheEvacuationCenters([centerData], { merge: true });
  }
  await yieldToUi();

  const matchedCenter = centersList.find((c) => c.id === centerId);
  const targetCenter = centerData || matchedCenter;

  // 3. Build comprehensive filter for ALL households in the database belonging to this center
  const BATCH_SIZE = 100; // Small batches keep RAM low on budget phones
  const filterTerms = buildCenterHouseholdFilterTerms(centerId, targetCenter, allAssignments);
  // Keep each PostgREST OR expression short. Centers with many assigned
  // barangay/purok pairs can otherwise exceed URL or parser limits.
  const FILTER_GROUP_SIZE = 8;
  const filterGroups = [];
  for (let index = 0; index < filterTerms.length; index += FILTER_GROUP_SIZE) {
    filterGroups.push(filterTerms.slice(index, index + FILTER_GROUP_SIZE));
  }

  let expectedCount = 0;
  for (const terms of filterGroups) {
    const { count, error } = await supabase
      .from('households')
      .select('id', { count: 'exact', head: true })
      .or(terms.join(','));
    if (error) throw error;
    expectedCount += count || 0;
  }
  await yieldToUi();

  const downloadedHouseholdIds = new Set();
  let latestHouseholdUpdatedAt = null;
  for (const terms of filterGroups) {
    for (let offset = 0; ; offset += BATCH_SIZE) {
      const { data: batch, error: batchErr } = await supabase
        .from('households')
        .select(HOUSEHOLD_DETAIL_SELECT)
        .or(terms.join(','))
        .order('head_name', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + BATCH_SIZE - 1);

      if (batchErr) throw batchErr;
      const rows = batch || [];
      if (rows.length === 0) break;

      rows.forEach((row) => {
        const rowUpdatedAt = row.updated_at || row.created_at;
        if (rowUpdatedAt && (!latestHouseholdUpdatedAt ||
          new Date(rowUpdatedAt) > new Date(latestHouseholdUpdatedAt))) {
          latestHouseholdUpdatedAt = rowUpdatedAt;
        }
      });

      const uniqueRows = rows.filter((row) => row?.id && !downloadedHouseholdIds.has(row.id));
      uniqueRows.forEach((row) => downloadedHouseholdIds.add(row.id));
      const normalizedBatch = uniqueRows
        .map((row) => normalizeHousehold(row, centersList))
        .filter((household) => household && !protectedHouseholdIds.has(household.id));

      if (normalizedBatch.length > 0) {
        await db.households.bulkPut(normalizedBatch);
        await db.household_details.bulkPut(
          normalizedBatch.map((household) => ({
            id: household.id,
            data: household,
            updatedAt: Date.now(),
          }))
        );
      }

      const downloadedCount = downloadedHouseholdIds.size;
      const ratio = expectedCount > 0 ? Math.min(0.99, downloadedCount / expectedCount) : 0;
      onProgress?.({
        percent: Math.round(30 + ratio * 65),
        label: `Downloading households (${downloadedCount}${expectedCount ? ` / about ${expectedCount}` : ''})...`,
      });

      await yieldToUi();
      if (rows.length < BATCH_SIZE) break;
    }
  }

  const allHouseholdIds = [...downloadedHouseholdIds];
  for (let offset = 0; offset < allHouseholdIds.length; offset += 100) {
    const householdIdBatch = allHouseholdIds.slice(offset, offset + 100);
    const { data: reliefRecords, error: reliefError } = await supabase
      .from('relief_goods_stubs')
      .select('id, household_id, event_id, stub_code, stub_issued, stub_issued_at, created_at')
      .in('household_id', householdIdBatch)
      .eq('stub_issued', true);
    if (reliefError) throw reliefError;
    if (reliefRecords?.length) await db.relief_goods_stubs.bulkPut(reliefRecords);
    await yieldToUi();
  }

  // Replace this pack's previous household snapshot. Without removing old
  // IDs, households deleted or reassigned online remain visible offline.
  const otherPacks = await getCenterOfflinePacks();
  const keepFromOtherPacks = new Set();
  Object.values(otherPacks).forEach((pack) => {
    if (String(pack.centerId) !== String(centerId)) {
      (pack.householdIds || []).forEach((id) => keepFromOtherPacks.add(String(id)));
    }
  });
  const downloadedIds = new Set([...downloadedHouseholdIds].map(String));
  const stalePackIds = (previousPack?.householdIds || []).filter((id) =>
    !downloadedIds.has(String(id)) &&
    !keepFromOtherPacks.has(String(id)) &&
    !protectedHouseholdIds.has(id)
  );
  if (stalePackIds.length) {
    await db.households.bulkDelete(stalePackIds);
    await db.household_details.bulkDelete(stalePackIds);
    await Promise.all(stalePackIds.map((id) =>
      db.monitoring_logs.where('householdId').equals(id).delete()
    ));
  }

  const nowIso = new Date().toISOString();
  const packMeta = {
    centerId,
    centerName: centerData?.name || matchedCenter?.displayName || matchedCenter?.name || 'Evacuation Center',
    householdCount: downloadedHouseholdIds.size,
    householdIds: [...downloadedHouseholdIds],
    latestHouseholdUpdatedAt,
    downloadedAt: nowIso,
  };
  await setSyncMeta(`center_pack_${centerId}`, packMeta);
  await setSyncMeta('last_sync_timestamp', nowIso);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('vinzons-households-changed'));
  }
  notifySyncState();
  onProgress?.({ percent: 100, label: 'Offline pack ready!' });

  return packMeta;
}

/**
 * List all downloaded center offline packs
 */
export async function getCenterOfflinePacks() {
  try {
    const allMeta = await db.sync_metadata.toArray();
    const packs = {};
    allMeta.forEach((entry) => {
      if (entry.key && entry.key.startsWith('center_pack_') && entry.value) {
        packs[entry.value.centerId] = entry.value;
      }
    });
    return packs;
  } catch {
    return {};
  }
}

/**
 * Remove a center's cached offline pack (all downloaded households, logs & metadata)
 */
export async function removeCenterOfflinePack(centerId) {
  const pending = await getPendingMutations();
  const hasPendingForCenter = pending.some((m) => m.payload?.centerId === centerId);
  if (hasPendingForCenter) {
    throw new Error('Please sync pending offline changes for this center before deleting its offline data.');
  }

  const packMeta = await getSyncMeta(`center_pack_${centerId}`);
  const allPacks = await getCenterOfflinePacks();

  // Keep IDs still referenced by other downloaded packs or pending mutations
  const keepIds = new Set();
  Object.values(allPacks).forEach((pack) => {
    if (pack.centerId !== centerId && Array.isArray(pack.householdIds)) {
      pack.householdIds.forEach((id) => keepIds.add(id));
    }
  });
  pending.forEach((m) => {
    const id = m.payload?.householdId || m.payload?.id || m.payload?.tempId;
    if (id) keepIds.add(id);
  });

  const centerCheckedInIds = await db.households.where('centerId').equals(centerId).primaryKeys();
  const packIds = Array.isArray(packMeta?.householdIds) ? packMeta.householdIds : [];
  const idsToDelete = [...new Set([...packIds, ...centerCheckedInIds])].filter((id) => !keepIds.has(id));

  if (idsToDelete.length > 0) {
    await db.households.bulkDelete(idsToDelete);
    await db.household_details.bulkDelete(idsToDelete);
  }

  const centerLogIds = await db.monitoring_logs.where('centerId').equals(centerId).primaryKeys();
  if (centerLogIds.length > 0) {
    await db.monitoring_logs.bulkDelete(centerLogIds);
  }

  await db.sync_metadata.delete(`center_pack_${centerId}`);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('vinzons-households-changed'));
  }
  notifySyncState();
}

/**
 * Delete all downloaded offline data packs from this device
 */
export async function clearAllOfflineData() {
  const pending = await getPendingMutations();
  if (pending.length > 0) {
    throw new Error(`You have ${pending.length} unsynced offline change(s). Please sync them before deleting all offline data.`);
  }

  await Promise.all([
    db.households.clear(),
    db.household_details.clear(),
    db.monitoring_logs.clear(),
    db.barangay_assignments.clear(),
  ]);

  const allMeta = await db.sync_metadata.toArray();
  const packKeys = allMeta
    .filter((entry) => entry.key && entry.key.startsWith('center_pack_'))
    .map((entry) => entry.key);
  if (packKeys.length > 0) {
    await db.sync_metadata.bulkDelete(packKeys);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('vinzons-households-changed'));
  }
  notifySyncState();
}

/**
 * Get current sync status summary
 */
export async function getSyncStatusSummary() {
  const pendingCount = await getPendingMutationsCount();
  const lastSyncTime = await getSyncMeta('last_sync_timestamp');
  return {
    isOnline: isOnline(),
    isSyncing,
    pendingCount,
    lastSyncTime,
    lastError: lastSyncError,
  };
}

