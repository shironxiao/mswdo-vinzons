import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import {
  Search, X, Clock, CheckCircle2, XCircle, ChevronDown,
  ChevronLeft, ChevronRight, SlidersHorizontal, AlertTriangle, Building,
  QrCode, Ticket, PackageCheck, User, Package, Calendar, History,
} from 'lucide-react';
import './MobileCommon.css';
import './MobileSubpages.css';
import './MobileHouseholds.css';
import './MobileMonitor.css';
import checkIcon from '../../assets/check.png';
import removeIcon from '../../assets/remove.png';
import {
  getCenterRoomName,
  isCenterMatch,
} from '../../lib/evacuationCenters';
import {
  useHouseholds,
  useEventRoomPlacements,
  issueHouseholdStub,
  searchHouseholdsFromDatabase,
  getHouseholdReliefHistory,
  updateHousehold,
  decampHousehold,
  updateHouseholdMemberRoomAssignments,
  getHouseholdRoomSummary,
  HOUSEHOLD_MEMBER_ROOMS_CHANGED_EVENT,
  RELIEF_HISTORY_CHANGED_EVENT,
} from '../../lib/householdService.js';
import { useActiveEvent } from '../../lib/evacuationEventService.js';
import { useMobileCenter } from '../../context/MobileCenterContext.jsx';
import { getMobileUser } from '../../auth/userAuth.jsx';
import { normalizeMonitoringLog, useMonitoringLogs, recordMonitoringLog } from '../../lib/monitoringService.js';
import { CenterSelectSheet, RoomSelectSheet } from '../../components/CenterSelectSheet';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import { isOnline } from '../../lib/offlineDb.js';
import { useMobilePullToRefresh } from '../../hooks/useMobilePullToRefresh.js';

const QrScannerModal = lazy(() => import('../../components/QrScannerModal'));

function getReliefHistoryCountLabel(count) {
  if (count === undefined) return 'Checking relief history...';
  if (count === null) return 'Relief count unavailable';
  if (count === 0) return 'No relief received';
  return `${count} relief pack${count === 1 ? '' : 's'} received`;
}

function getMonitoringMembers(household) {
  const householdId = household.id || household.householdId || 'household';
  const members = (Array.isArray(household.members) ? household.members : [])
    .map((member, index) => {
      const nameParts = typeof member === 'object' && member
        ? [
          member.firstName || member.first_name,
          member.middleName || member.middle_name,
          member.lastName || member.last_name,
        ].filter(Boolean)
        : [];
      const name = typeof member === 'string'
        ? member.trim()
        : nameParts.join(' ').trim() ||
        String(member?.fullName || member?.full_name || member?.name || '').trim();
      if (!name) return null;

      const id = typeof member === 'object' && member ? member.id || null : null;
      return {
        id,
        key: id || `${householdId}-member-${index}`,
        name,
        categories: typeof member === 'object' && member && (member.categories || member.vulnerabilities)
          ? (Array.isArray(member.categories || member.vulnerabilities)
            ? (member.categories || member.vulnerabilities)
            : [member.categories || member.vulnerabilities])
          : [],
        isHead: Boolean(
          member?.isHead ||
          String(member?.relationship || '').trim().toLowerCase() === 'head'
        ),
        roomId: typeof member === 'object' && member
          ? member.roomId || member.room_id || member.room?.id || null
          : null,
        roomName: typeof member === 'object' && member
          ? member.roomName ||
          member.room_name ||
          member.room?.room_name ||
          (typeof member.room === 'string' ? member.room : null)
          : null,
      };
    })
    .filter(Boolean);

  const headName = String(household.name || '').trim();
  if (headName) {
    const headMember = members.find((member) => member.isHead) ||
      members.find((member) => member.name.toLowerCase() === headName.toLowerCase());
    if (headMember) {
      headMember.isHead = true;
    } else {
      members.unshift({
        id: null,
        key: `${householdId}-head`,
        name: headName,
        isHead: true,
        categories: [],
        roomId: household.roomId || null,
        roomName: household.room || null,
      });
    }
  }

  return members;
}

export default function MobileMonitor() {
  const { centers, assignedCenter, assignedCenterId, assignedCenterObj } = useMobileCenter();
  const activeCenterId = assignedCenterObj?.id || assignedCenterId ||
    centers.find((center) =>
      center.displayName === assignedCenter || center.name === assignedCenter
    )?.id || null;
  const { households, loading: loadingHouseholds, refresh: refreshHouseholds, setHouseholds } = useHouseholds(centers, { centerId: activeCenterId, evacueeStatus: 'Active', fetchAll: !activeCenterId, pollingIntervalMs: 300000, forceInitialFetch: true });
  const { activeEvent } = useActiveEvent();
  const { placements, refresh: refreshPlacements } = useEventRoomPlacements(
    activeEvent?.id,
    { centerId: activeCenterId, pollingIntervalMs: 300000 }
  );
  const { logs, setLogs, refresh: refreshLogs } = useMonitoringLogs(
    centers,
    activeCenterId,
    null,
    { pollingIntervalMs: 300000 }
  );
  const mobileUser = useMemo(() => getMobileUser(), []);
  const centerLogs = useMemo(
    () => activeCenterId ? logs.filter((log) => log.centerId === activeCenterId) : logs,
    [logs, activeCenterId]
  );
  const centerHouseholds = useMemo(
    () => activeCenterId ? households.filter((household) => household.centerId === activeCenterId) : households,
    [households, activeCenterId]
  );
  const centerPlacements = useMemo(
    () => activeCenterId ? placements.filter((placement) => placement.center_id === activeCenterId) : placements,
    [placements, activeCenterId]
  );
  const centerSelectionUnresolved = Boolean(assignedCenter && !activeCenterId);

  const [attendanceOverrides, setAttendanceOverrides] = useState({});
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('All');     // 'All' | 'Present' | 'For Follow-up' | 'Absent' | 'Transferred'
  const [filterRelief, setFilterRelief] = useState('All');     // 'All' | 'Issued' | 'Not Issued'
  const [filterRoom, setFilterRoom] = useState('All Rooms');
  const [filterCenter, setFilterCenter] = useState('All Centers');

  const [showFilterSheet, setShowFilterSheet] = useState(false);
  const [activeFamily, setActiveFamily] = useState(null);
  const [memberRoomPickerTarget, setMemberRoomPickerTarget] = useState(null);
  const [confirmDecampOpen, setConfirmDecampOpen] = useState(false);
  const [confirmReliefDepartOpen, setConfirmReliefDepartOpen] = useState(false);
  const [returnedHomeDoneMsg, setReturnedHomeDoneMsg] = useState(null); // null | { type: 'success' | 'error', title: string, message: string }
  const [isDecamping, setIsDecamping] = useState(false);
  const [historyFamily, setHistoryFamily] = useState(null);
  const [historyTab, setHistoryTab] = useState('attendance'); // 'attendance' | 'relief'
  const [familyReliefHistory, setFamilyReliefHistory] = useState([]);
  const [loadingReliefHistory, setLoadingReliefHistory] = useState(false);
  const [reliefHistoryCounts, setReliefHistoryCounts] = useState({});
  const [attendance, setAttendance] = useState({});
  const [checkInTimes, setCheckInTimes] = useState({});
  const [memberRoomSelections, setMemberRoomSelections] = useState({});
  const [showScanner, setShowScanner] = useState(false);
  const [reliefScanModal, setReliefScanModal] = useState(null);
  const [pendingReliefIssue, setPendingReliefIssue] = useState(null);
  const [isIssuingRelief, setIsIssuingRelief] = useState(false);
  const [selectedLogDetails, setSelectedLogDetails] = useState(null);
  const [toastMsg, setToastMsg] = useState('');
  const [monitorFeedback, setMonitorFeedback] = useState(null);
  const [isSavingMonitor, setIsSavingMonitor] = useState(false);
  const refreshMonitorInProgressRef = useRef(false);
  const [monitorForm, setMonitorForm] = useState({
    householdStatus: 'Present',
    remarks: '',
  });
  const removeDepartedHouseholdFromMonitor = (householdId) => {
    setHouseholds((current) => current.filter(
      (household) => String(household.id) !== String(householdId)
    ));
    setAttendanceOverrides((current) => {
      const next = { ...current };
      delete next[householdId];
      return next;
    });
  };
  useEffect(() => {
    const handleMemberRoomsChanged = (event) => {
      const { householdId, assignments } = event.detail || {};
      if (!householdId || !Array.isArray(assignments)) return;
      const assignmentsById = new Map(assignments.map((assignment) => [
        String(assignment.memberId),
        assignment,
      ]));
      setHouseholds((current) => current.map((household) => {
        if (String(household.id) !== String(householdId)) return household;
        return {
          ...household,
          members: (household.members || []).map((member) => {
            const assignment = member.id ? assignmentsById.get(String(member.id)) : null;
            return assignment
              ? { ...member, roomId: assignment.roomId || null, roomName: assignment.roomName || null }
              : member;
          }),
        };
      }));
    };
    window.addEventListener(HOUSEHOLD_MEMBER_ROOMS_CHANGED_EVENT, handleMemberRoomsChanged);
    return () => window.removeEventListener(HOUSEHOLD_MEMBER_ROOMS_CHANGED_EVENT, handleMemberRoomsChanged);
  }, [setHouseholds]);

  // Load relief assistance history whenever the family log modal is opened
  useEffect(() => {
    if (!historyFamily) {
      setFamilyReliefHistory([]);
      setHistoryTab('attendance');
      return undefined;
    }

    let active = true;
    const famId = historyFamily.householdId || historyFamily.id;
    const loadHistory = () => {
      setLoadingReliefHistory(true);
      getHouseholdReliefHistory(famId)
        .then((res) => {
          if (active) setFamilyReliefHistory(res || []);
        })
        .catch((err) => {
          console.warn('Error loading relief history for family:', err);
          if (active) setFamilyReliefHistory([]);
        })
        .finally(() => {
          if (active) setLoadingReliefHistory(false);
        });
    };
    loadHistory();
    window.addEventListener(RELIEF_HISTORY_CHANGED_EVENT, loadHistory);
    return () => {
      active = false;
      window.removeEventListener(RELIEF_HISTORY_CHANGED_EVENT, loadHistory);
    };
  }, [historyFamily]);

  const formatDateTime = (dateStr) => {
    if (!dateStr) return 'N/A';
    try {
      return new Date(dateStr).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
    } catch (_) {
      return String(dateStr);
    }
  };

  const formatTimeOnly = (dateStr) => {
    if (!dateStr) return '';
    try {
      return new Date(dateStr).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
    } catch (_) {
      return '';
    }
  };

  // Dynamic monitor records derived from live Supabase households & monitoring logs
  // Only households assigned to an evacuation center room are included in the room monitor
  const records = useMemo(() => {
    if (loadingHouseholds || centerSelectionUnresolved) return [];
    // 1. Filter: exclude unassigned households and decamped evacuees
    const assignedHouseholds = centerHouseholds.filter((h) => {
      if (['Decamped', 'Returned Home'].includes(h.evacueeStatus)) return false;

      // Check if room is directly assigned on the household
      const hasDirectRoom = Boolean(
        h.roomId &&
        h.room &&
        h.room !== 'Unassigned' &&
        h.room.trim().toLowerCase() !== 'unassigned' &&
        h.centerId &&
        h.center &&
        h.center !== 'Unassigned Center' &&
        h.center.trim().toLowerCase() !== 'unassigned center'
      );

      // Check active room placement from room_placements table
      const activePlacement = centerPlacements.find(
        (p) =>
          p.household_id === h.id &&
          p.status === 'Evacuated' &&
          p.center_id &&
          p.room_id &&
          String(p.room_id).trim().toLowerCase() !== 'unassigned'
      );

      return hasDirectRoom || Boolean(activePlacement);
    });

    return assignedHouseholds.map((h, idx) => {
      const members = getMonitoringMembers(h);
      const total = members.length || 1;

      // Check if room/center can be resolved or augmented from active placement
      const activePlacement = centerPlacements.find(
        (p) =>
          p.household_id === h.id &&
          p.status === 'Evacuated' &&
          p.center_id &&
          p.room_id &&
          String(p.room_id).trim().toLowerCase() !== 'unassigned'
      );

      let effectiveRoom = h.room;
      let effectiveRoomId = h.roomId;
      let effectiveCenter = h.center;
      let effectiveCenterId = h.centerId;

      if ((!effectiveRoom || effectiveRoom === 'Unassigned' || !effectiveRoomId) && activePlacement) {
        effectiveRoomId = activePlacement.room_id;
        effectiveCenterId = activePlacement.center_id || effectiveCenterId;
        const centerObj = centers.find((c) => c.id === effectiveCenterId);
        const roomObj = centerObj?.rooms?.find(
          (r) => r.id === effectiveRoomId || r.roomId === effectiveRoomId
        );
        effectiveRoom =
          roomObj?.name ||
          roomObj?.roomName ||
          activePlacement.room?.room_name ||
          (typeof effectiveRoomId === 'string' && !effectiveRoomId.includes('-')
            ? `Room ${effectiveRoomId}`
            : 'Room 1');
        if (centerObj) {
          effectiveCenter = centerObj.displayName || centerObj.name || effectiveCenter;
        }
      }

      const roomSummary = getHouseholdRoomSummary(
        { ...h, members },
        effectiveRoomId,
        effectiveRoom
      );
      const roomNames = roomSummary.rooms.map((room) =>
        room.roomName ||
        (room.roomId && getCenterRoomName(centers, effectiveCenterId, room.roomId)) ||
        (room.roomId ? 'Assigned room' : 'Unassigned')
      );
      const displayRoom = roomSummary.roomName !== 'Unassigned'
        ? roomSummary.roomName
        : roomSummary.roomId
          ? getCenterRoomName(centers, effectiveCenterId, roomSummary.roomId) || 'Assigned room'
          : 'Unassigned';

      // Find most recent monitoring log for this household
      const latestLog = centerLogs.find((l) => l.householdId === h.id);

      let status = 'Present';
      let ratio = `${total}/${total}`;
      let dateFormatted = h.createdAt
        ? new Date(h.createdAt).toLocaleString('en-US', {
          month: 'numeric',
          day: 'numeric',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        })
        : 'Registered';

      if (latestLog) {
        status = latestLog.householdStatus || 'Present';
        ratio = `${latestLog.presentCount}/${latestLog.totalMembers}`;
        dateFormatted = new Date(latestLog.createdAt).toLocaleString('en-US', {
          month: 'numeric',
          day: 'numeric',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        });
      }

      // Check for local optimistic override
      const override = attendanceOverrides[h.id];
      if (override) {
        status = override.status;
        ratio = override.ratio;
        if (override.timestamp) dateFormatted = override.timestamp;
      }

      return {
        id: h.id || idx + 1,
        householdId: h.id,
        centerId: effectiveCenterId,
        roomId: effectiveRoomId,
        name: h.name,
        center: effectiveCenter || 'Unassigned Center',
        room: displayRoom,
        householdRoom: effectiveRoom,
        roomNames,
        ratio,
        timestamp: dateFormatted,
        status,
        members,
        latestLog,
        stubCode: h.stubCode,
        stubIssued: !!h.stubIssued,
        stubIssuedAt: h.stubIssuedAt,
        vulnerabilities: h.vulnerabilities || [],
        evacueeStatus: ['Decamped', 'Returned Home'].includes(h.evacueeStatus) ? h.evacueeStatus : 'Active',
        evacueeStatusRaw: h.evacueeStatusRaw || '',
      };
    });
  }, [centerHouseholds, centerPlacements, centers, centerLogs, attendanceOverrides, loadingHouseholds, centerSelectionUnresolved]);

  const isAllCenters = !assignedCenter || assignedCenter === 'All Centers';
  const activeFilters =
    (filterStatus !== 'All' ? 1 : 0) +
    (filterRelief !== 'All' ? 1 : 0) +
    (isAllCenters ? (filterCenter !== 'All Centers' ? 1 : 0) : (filterRoom !== 'All Rooms' ? 1 : 0));

  const filtered = records.filter((r) => {
    const familyName = String(r.name || '');
    const centerName = String(r.center || '');
    const roomName = String(r.room || '');
    const roomNameList = Array.isArray(r.roomNames) ? r.roomNames : [];
    const matchSearch =
      familyName.toLowerCase().includes(search.toLowerCase()) ||
      centerName.toLowerCase().includes(search.toLowerCase()) ||
      roomName.toLowerCase().includes(search.toLowerCase()) ||
      roomNameList.some((name) => String(name || '').toLowerCase().includes(search.toLowerCase()));
    const matchStatus =
      filterStatus === 'All' ||
      (filterStatus === 'Present' && (r.status === 'Present' || r.status === 'Recorded')) ||
      (filterStatus === 'For Follow-up' && r.status === 'For Follow-up') ||
      (filterStatus === 'Absent' && r.status === 'Absent') ||
      (filterStatus === 'Transferred' && r.status === 'Transferred');
    const matchRelief =
      filterRelief === 'All' ||
      (filterRelief === 'Issued' && r.stubIssued) ||
      (filterRelief === 'Not Issued' && !r.stubIssued);
    const matchCenter = isCenterMatch(r.center, assignedCenter || 'All Centers', centers);
    const matchRoom = isAllCenters
      ? (filterCenter === 'All Centers' || isCenterMatch(r.center, filterCenter, centers))
      : (
        filterRoom === 'All Rooms' ||
        roomNameList.some((name) => name === filterRoom || `Room ${name}` === filterRoom)
      );
    return matchSearch && matchStatus && matchRelief && matchCenter && matchRoom;
  });

  /* ── Pagination ── */
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 5;

  const totalPages = Math.ceil(filtered.length / pageSize) || 1;
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedRecords = filtered.slice(startIndex, startIndex + pageSize);
  const paginatedHouseholdIdsKey = paginatedRecords
    .map((record) => record.householdId)
    .filter(Boolean)
    .join('|');

  useEffect(() => {
    const householdIds = paginatedHouseholdIdsKey
      ? [...new Set(paginatedHouseholdIdsKey.split('|'))]
      : [];
    if (!householdIds.length) return undefined;

    let active = true;
    const loadReliefHistoryCounts = async () => {
      const results = await Promise.all(householdIds.map(async (householdId) => {
        try {
          const history = await getHouseholdReliefHistory(householdId);
          return { householdId, count: history.length };
        } catch (error) {
          console.warn(`Could not load relief history count for ${householdId}:`, error);
          return { householdId, count: null };
        }
      }));

      if (!active) return;
      setReliefHistoryCounts((current) => ({
        ...current,
        ...Object.fromEntries(results.map(({ householdId, count }) => [householdId, count])),
      }));
    };

    loadReliefHistoryCounts();
    window.addEventListener(RELIEF_HISTORY_CHANGED_EVENT, loadReliefHistoryCounts);
    return () => {
      active = false;
      window.removeEventListener(RELIEF_HISTORY_CHANGED_EVENT, loadReliefHistoryCounts);
    };
  }, [paginatedHouseholdIdsKey]);

  /* Selected family's historical monitoring logs */
  const historyFamilyLogs = useMemo(() => {
    if (!historyFamily) return [];
    const famId = historyFamily.householdId || historyFamily.id;
    return centerLogs.filter((l) => l.householdId === famId);
  }, [historyFamily, centerLogs]);

  const openMonitoringSheet = (family) => {
    const householdId = family.householdId || family.id;
    const safeMembers = getMonitoringMembers(family).map((member, index) => ({
      ...member,
      key: member.key || `${householdId || 'household'}-member-${index}`,
      name: String(member.name || '').trim(),
      categories: Array.isArray(member.categories) ? member.categories : [],
    })).filter((member) => member.name);
    const safeFamily = {
      ...family,
      householdId,
      name: String(family.name || family.headName || 'Household'),
      center: String(family.center || 'Unassigned Center'),
      room: String(family.room || 'Unassigned'),
      members: safeMembers,
    };
    setActiveFamily(safeFamily);
    const now = new Date();
    const currentTimeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

    // Look up previous log for this family if any
    const prevLog = (Array.isArray(centerLogs) ? centerLogs : []).find((l) => String(l?.householdId) === String(householdId));
    const initAttendance = {};
    const initTimes = {};
    const initRoomSelections = {};

    safeMembers.forEach((member) => {
      const attendanceRows = Array.isArray(prevLog?.membersAttendance) ? prevLog.membersAttendance : [];
      const prevMem = attendanceRows.find((item) => (
        item && typeof item === 'object' && (
          (member.id && item.member_id === member.id) ||
          ((!member.id || !item.member_id) && item.name === member.name)
        )
      ));
      const memStatus = prevMem ? prevMem.status : 'Accounted For';
      initAttendance[member.key] = memStatus;
      initTimes[member.key] = prevMem?.check_in_time || currentTimeStr;
      const savedRoomId = prevMem && Object.prototype.hasOwnProperty.call(prevMem, 'room_id')
        ? prevMem.room_id
        : member.roomId || null;
      initRoomSelections[member.key] = savedRoomId && savedRoomId !== family.roomId
        ? savedRoomId
        : '';
    });

    setAttendance(initAttendance);
    setCheckInTimes(initTimes);
    setMemberRoomSelections(initRoomSelections);
    setMonitorForm({
      householdStatus: prevLog ? prevLog.householdStatus : 'Present',
      remarks: '',
    });
  };

  const handleToggleMember = (memberKey, key) => {
    const now = new Date();
    const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    const updated = { ...attendance, [memberKey]: key };
    setAttendance(updated);

    // Record timestamp for ANY status selected (Accounted For, Late, Absent, Decamped)
    setCheckInTimes((prev) => ({
      ...prev,
      [memberKey]: timeStr,
    }));

    // Auto-suggest household status based on member attendance
    const values = Object.values(updated);
    const allReturnedHome = values.length > 0 && values.every((s) => s === 'Returned Home');
    const allDecampedOrReturned = values.length > 0 && values.every((s) => s === 'Decamped' || s === 'Returned Home');
    const hasDecampedOrReturned = values.some((s) => s === 'Decamped' || s === 'Returned Home');
    const hasAbsent = values.some((s) => s === 'Absent');
    const hasLate = values.some((s) => s === 'Late');

    if (allReturnedHome) {
      setMonitorForm((prev) => ({ ...prev, householdStatus: 'Returned Home' }));
    } else if (allDecampedOrReturned) {
      setMonitorForm((prev) => ({ ...prev, householdStatus: 'Decamped' }));
    } else if (hasDecampedOrReturned || hasAbsent || hasLate) {
      setMonitorForm((prev) => ({ ...prev, householdStatus: 'For Follow-up' }));
    } else {
      setMonitorForm((prev) => ({ ...prev, householdStatus: 'Present' }));
    }
  };

  const handleSaveUpdate = async () => {
    if (!activeFamily || isSavingMonitor) return;
    const presentCount = Object.values(attendance).filter((s) => s === 'Accounted For').length;
    const lateCount = Object.values(attendance).filter((s) => s === 'Late').length;
    const absentCount = Object.values(attendance).filter((s) => s === 'Absent').length;
    const totalCount = activeFamily.members.length;
    const familyToSave = activeFamily;
    setToastMsg('');
    setMonitorFeedback(null);
    setIsSavingMonitor(true);

    try {
      const householdId = familyToSave.householdId || familyToSave.id;
      const isHouseholdDeparting = ['Decamped', 'Returned Home'].includes(monitorForm.householdStatus);
      const terminalStatus = monitorForm.householdStatus === 'Returned Home' ? 'Returned Home' : 'Decamped';
      const memberRooms = familyToSave.members.map((member) => {
        const selectedRoomId = memberRoomSelections[member.key] || null;
        const roomId = selectedRoomId || familyToSave.roomId || null;
        const roomName = roomId
          ? getCenterRoomName(centers, familyToSave.centerId, roomId) ||
          (roomId === familyToSave.roomId ? familyToSave.householdRoom : null)
          : null;
        return {
          memberId: member.id,
          roomId: selectedRoomId,
          roomName: selectedRoomId ? roomName : null,
          logRoomId: roomId,
          logRoomName: roomName || 'Unassigned',
          member,
        };
      });
      const persistedMemberRoomAssignments = memberRooms
        .filter(({ memberId }) => memberId)
        .map(({ memberId, roomId, roomName }) => ({
          memberId,
          roomId: isHouseholdDeparting ? null : roomId,
          roomName: isHouseholdDeparting ? null : roomName,
        }));
      if (persistedMemberRoomAssignments.length > 0) {
        await updateHouseholdMemberRoomAssignments(householdId, persistedMemberRoomAssignments);
      }

      if (isHouseholdDeparting) {
        const household = centerHouseholds.find((item) => item.id === householdId);
        if (!household) throw new Error('Could not find the household record to update its evacuation status.');
        await updateHousehold(householdId, {
          head: household.name,
          age: household.age,
          sex: household.sex,
          headOccupation: household.headOccupation,
          barangay: household.barangay,
          purok: household.purok,
          vulnerabilities: household.vulnerabilities || [],
          centerId: household.centerId,
          center: household.center,
          room: 'Unassigned',
          roomId: null,
          evacueeStatus: terminalStatus,
        });
        const eventId = activeEvent?.status === 'Active' && activeEvent.id !== 'default-active-event'
          ? activeEvent.id
          : null;
        await decampHousehold(householdId, eventId, terminalStatus);
        removeDepartedHouseholdFromMonitor(householdId);
      }

      const savedLog = await recordMonitoringLog({
        householdId,
        centerId: familyToSave.centerId,
        roomId: familyToSave.roomId,
        monitoringInterval: 'Every 2-3 hours',
        checkedBy: mobileUser?.name || mobileUser?.email || 'MSWDO Personnel',
        checkedByUserId: mobileUser?.id || null,
        householdStatus: monitorForm.householdStatus,
        membersAttendance: memberRooms.map(({ logRoomId, logRoomName, member }) => ({
          member_id: member.id,
          name: member.name,
          room_id: logRoomId,
          room_name: logRoomName,
          status: attendance[member.key] || 'Accounted For',
          check_in_time: checkInTimes[member.key] || null,
        })),
        totalMembers: totalCount,
        presentCount: presentCount + lateCount,
        absentCount,
        lateCount,
        remarks: monitorForm.remarks,
      });
      const newLog = savedLog.isOffline
        ? savedLog
        : normalizeMonitoringLog(savedLog, centers);
      if (newLog) {
        setLogs((currentLogs) => [
          {
            ...newLog,
            headName: familyToSave.name,
            center: familyToSave.center,
            room: familyToSave.room,
          },
          ...(Array.isArray(currentLogs) ? currentLogs : []).filter((log) => log.id !== newLog.id),
        ]);
      }
      setAttendanceOverrides((prev) => ({
        ...prev,
        [familyToSave.id]: {
          status: monitorForm.householdStatus,
          ratio: `${presentCount + lateCount}/${totalCount}`,
          timestamp: 'Just now',
        },
      }));
      setActiveFamily(null);
      setMonitorFeedback({
        title: 'Monitoring update saved',
        message: savedLog.isOffline
          ? 'The update was saved offline and queued to sync.'
          : 'The household monitoring log was saved successfully.',
        variant: 'success',
      });
    } catch (err) {
      console.error('Could not save monitoring log:', err);
      const isRlsDenied = (
        err.code === '42501' ||
        /row-level security/i.test(err.message || '')
      );
      const isMemberRoomRls = isRlsDenied && /member room assignment/i.test(err.message || '');
      const errorMessage = isMemberRoomRls
        ? 'RLS denied the member room update. Add an authorized UPDATE policy for household_members, then retry.'
        : isRlsDenied
          ? 'RLS denied this update. Check the active account, assigned center, household center, and Supabase project.'
          : `Could not save monitoring update: ${err.message || 'Please try again.'}`;
      setMonitorFeedback({
        title: 'Could not save monitoring update',
        message: errorMessage,
        variant: 'error',
      });
    } finally {
      setIsSavingMonitor(false);
    }
  };

  /* ── Relief Distribution QR Scan Handler ── */
  const handleReliefScan = useCallback(async (code) => {
    setShowScanner(false);
    const trimmed = (code || '').trim();
    if (!trimmed) return;

    // 1. Check loaded households in memory
    let found = centerHouseholds.find((h) =>
      (h.stubCode && h.stubCode.toLowerCase() === trimmed.toLowerCase()) ||
      String(h.id) === trimmed ||
      (h.householdCode && h.householdCode.toLowerCase() === trimmed.toLowerCase())
    );

    // 2. If not found in the selected center's memory, search households across all centers.
    let lookupError = null;
    if (!found) {
      try {
        const dbMatches = await searchHouseholdsFromDatabase(trimmed, centers, 10);
        if (dbMatches && dbMatches.length > 0) {
          found = dbMatches.find((h) =>
            (h.stubCode && h.stubCode.toLowerCase() === trimmed.toLowerCase()) ||
            String(h.id) === trimmed ||
            (h.householdCode && h.householdCode.toLowerCase() === trimmed.toLowerCase())
          ) || null;
        }
      } catch (err) {
        lookupError = err;
        console.error('Error querying all centers for scanned QR:', err);
      }
    }

    if (!found) {
      setReliefScanModal({
        status: lookupError ? 'lookup-error' : 'not-found',
        code: trimmed,
        errorMsg: lookupError
          ? `Could not search households across all centers: ${lookupError.message || 'Please try again when the database is available.'}`
          : `No registered household matches QR code or ID: "${trimmed}"`,
      });
      return;
    }

    const isDecamped = ['Decamped', 'Returned Home'].includes(found.evacueeStatus);
    const hasDirectCenterRoom = Boolean(
      found.centerId &&
      found.roomId &&
      found.center &&
      found.center !== 'Unassigned Center' &&
      found.center.trim().toLowerCase() !== 'unassigned center' &&
      found.room &&
      found.room !== 'Unassigned' &&
      found.room.trim().toLowerCase() !== 'unassigned'
    );
    const activeEventPlacement = placements.find((placement) =>
      placement.household_id === found.id &&
      placement.status === 'Evacuated' &&
      placement.center_id &&
      placement.room_id &&
      String(placement.room_id).trim().toLowerCase() !== 'unassigned'
    );
    const isUnassigned = !hasDirectCenterRoom && !activeEventPlacement;

    if (isDecamped || isUnassigned) {
      setReliefScanModal({
        household: found,
        status: 'not-active',
        errorMsg: isDecamped
          ? `Cannot issue relief pack: ${found.name}'s family has officially Decamped (Checked out) from the evacuation center.`
          : `Cannot issue relief pack: ${found.name}'s family (${found.householdCode || 'Code Pending'}) is not currently included in monitoring at an active evacuation center.`,
      });
      return;
    }

    // 3. Fetch comprehensive relief distribution history for this household
    let history = [];
    try {
      history = await getHouseholdReliefHistory(found.id);
    } catch (err) {
      console.warn('Could not fetch relief history for scanned household:', err);
    }

    const hasPriorRelief = history.length > 0 || Boolean(found.stubIssued);

    if (hasPriorRelief) {
      // Oldest record represents the first pack; newest record is history[0]
      const oldestClaim = history.length > 0 ? history[history.length - 1] : {
        stubIssuedAt: found.stubIssuedAt || new Date().toISOString(),
        wave: 1,
        waveLabel: 'Relief Pack Wave 1',
        stubCode: found.stubCode || 'N/A',
      };
      const latestClaim = history.length > 0 ? history[0] : oldestClaim;

      const isToday = (dateStr) => {
        if (!dateStr) return false;
        const d = new Date(dateStr);
        const now = new Date();
        return d.getFullYear() === now.getFullYear() &&
          d.getMonth() === now.getMonth() &&
          d.getDate() === now.getDate();
      };

      const claimedToday = isToday(latestClaim.stubIssuedAt);

      setReliefScanModal({
        household: found,
        status: 'history-warning',
        history,
        firstClaim: oldestClaim,
        latestClaim,
        claimedToday,
        totalPacks: Math.max(1, history.length),
        nextWave: Math.max(1, history.length) + 1,
      });
      return;
    }

    setReliefScanModal({
      household: found,
      status: 'eligible',
      history: [],
      nextWave: 1,
    });
  }, [centerHouseholds, centers, placements]);

  /* ── Mark All Members Accounted For (Quick floor round helper) ── */
  const handleMarkAllAccounted = () => {
    if (!activeFamily) return;
    const now = new Date();
    const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    const updatedAtt = {};
    const updatedTimes = {};
    activeFamily.members.forEach((member) => {
      updatedAtt[member.key] = 'Accounted For';
      updatedTimes[member.key] = timeStr;
    });
    setAttendance(updatedAtt);
    setCheckInTimes(updatedTimes);
    setMonitorForm((prev) => ({ ...prev, householdStatus: 'Present' }));
  };

  const requestReliefIssueConfirmation = async (hhId, waveNumber = null, householdName = '') => {
    let nextWave = waveNumber;
    if (!nextWave) {
      try {
        const history = await getHouseholdReliefHistory(hhId);
        nextWave = history.length + 1;
      } catch (error) {
        console.warn('Could not load relief history before issuance:', error);
        nextWave = 1;
      }
    }
    const household = centerHouseholds.find((item) => item.id === hhId) ||
      reliefScanModal?.household ||
      historyFamily;
    setPendingReliefIssue({
      householdId: hhId,
      waveNumber: nextWave,
      householdName: householdName || household?.name || 'this household',
    });
  };

  const recordReturnedHomeLog = async (household, centerId, roomId) => {
    const householdId = household?.householdId || household?.id;
    const resolvedCenterId = centerId || household?.centerId || activeCenterId;
    if (!householdId || !resolvedCenterId) {
      throw new Error('Could not record the Returned Home status without a household and evacuation center.');
    }

    const members = Array.isArray(household.members) ? household.members : [];
    await recordMonitoringLog({
      householdId,
      centerId: resolvedCenterId,
      roomId: roomId || household.roomId || null,
      monitoringInterval: 'Every 2-3 hours',
      checkedBy: mobileUser?.name || mobileUser?.email || 'MSWDO Personnel',
      checkedByUserId: mobileUser?.id || null,
      householdStatus: 'Returned Home',
      membersAttendance: members.map((member) => ({
        member_id: member.id || null,
        name: member.name || member.full_name || '',
        room_id: member.roomId || roomId || null,
        room_name: member.roomName || member.room_name || household.room || 'Unassigned',
        status: 'Returned Home',
        check_in_time: null,
      })),
      totalMembers: Number(household.familyCount) || members.length || 1,
      presentCount: 0,
      absentCount: 0,
      lateCount: 0,
      remarks: 'Household returned home from the evacuation center.',
    });
  };

  const confirmReliefIssue = async () => {
    if (!pendingReliefIssue || isIssuingRelief) return;
    setIsIssuingRelief(true);
    const succeeded = await handleConfirmIssueRelief(
      pendingReliefIssue.householdId,
      pendingReliefIssue.waveNumber
    );
    setIsIssuingRelief(false);
    if (succeeded) setPendingReliefIssue(null);
  };

  /* ── Confirm Relief Pack Distribution (Supports Multi-Wave Rounds) ── */
  const handleConfirmIssueRelief = async (hhId, waveNumber = 1) => {
    try {
      const activeEventId = activeEvent?.status === 'Active' && activeEvent.id !== 'default-active-event'
        ? activeEvent.id
        : null;

      const issueResult = await issueHouseholdStub(hhId, activeEventId);

      if (refreshHouseholds) refreshHouseholds();

      // Also update activeFamily if currently open
      if (activeFamily && (activeFamily.householdId === hhId || activeFamily.id === hhId)) {
        setActiveFamily((prev) => prev ? { ...prev, stubIssued: true } : null);
      }

      // If view-log history is open for this family, refresh it as well
      if (historyFamily && (historyFamily.householdId === hhId || historyFamily.id === hhId)) {
        getHouseholdReliefHistory(hhId)
          .then((res) => setFamilyReliefHistory(res || []))
          .catch((error) => {
            console.warn('Could not refresh relief history after issuing a stub:', error);
          });
      }

      setReliefScanModal((prev) => prev ? {
        ...prev,
        status: 'issued-success',
        issuedWave: waveNumber,
        isPendingSync: Boolean(issueResult.isOffline),
      } : null);

      setToastMsg(issueResult.isOffline
        ? `Relief pack saved offline and queued to sync. (Wave ${waveNumber})`
        : `✓ Relief pack marked as ISSUED successfully! (Wave ${waveNumber})`);
      setTimeout(() => setToastMsg(''), 4000);
      return true;
    } catch (err) {
      console.warn('Error issuing relief stub:', err);
      setToastMsg(`Failed to mark stub: ${err.message || 'Error updating status'}`);
      setTimeout(() => setToastMsg(''), 4000);
      return false;
    }
  };

  const handleRefreshMonitor = useCallback(async () => {
    if (refreshMonitorInProgressRef.current) return;
    refreshMonitorInProgressRef.current = true;
    const timeoutId = window.setTimeout(() => {
      refreshMonitorInProgressRef.current = false;
      setToastMsg('Refresh is taking too long. Showing the latest available data.');
      window.setTimeout(() => setToastMsg(''), 4000);
    }, 15000);
    try {
      if (!isOnline()) {
        await refreshHouseholds();
        setToastMsg('Offline mode: showing data saved on this device.');
        window.setTimeout(() => setToastMsg(''), 4000);
        return;
      }
      const results = await Promise.allSettled([
        refreshHouseholds(),
        refreshPlacements(),
        refreshLogs(),
      ]);
      const failedRefresh = results.find((result) => result.status === 'rejected');
      if (failedRefresh) {
        console.error('Could not refresh monitoring data:', failedRefresh.reason);
        setToastMsg('Could not refresh all monitoring data. Please try again.');
        setTimeout(() => setToastMsg(''), 4000);
      }
    } catch (error) {
      console.error('Could not refresh monitoring data:', error);
      setToastMsg('Could not refresh monitoring data. Please try again.');
      setTimeout(() => setToastMsg(''), 4000);
    } finally {
      window.clearTimeout(timeoutId);
      refreshMonitorInProgressRef.current = false;
    }
  }, [refreshHouseholds, refreshPlacements, refreshLogs]);
  const { pullToRefreshProps } = useMobilePullToRefresh(handleRefreshMonitor);

  return (
    <div className="vin-mob-page" {...pullToRefreshProps}>
      {/* Floating Toast notification */}
      {toastMsg && (
        <div
          className={`vin-room-toast ${toastMsg.startsWith('RLS denied') || toastMsg.startsWith('Could not save monitoring update:') ? 'vin-room-toast--error' : ''}`}
          role={toastMsg.startsWith('RLS denied') || toastMsg.startsWith('Could not save monitoring update:') ? 'alert' : 'status'}
        >
          {toastMsg.startsWith('RLS denied') || toastMsg.startsWith('Could not save monitoring update:')
            ? <XCircle size={16} />
            : <CheckCircle2 size={16} />}
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Header */}
      <header className="vin-mob-header">
        <div className="vin-mob-header-info">
          <h1 className="vin-mob-title">Evacuee Monitoring</h1>
          <p className="vin-mob-subtitle">
            {records.filter((r) => r.status === 'Present' || r.status === 'Recorded').length} Present •{' '}
            {records.filter((r) => r.stubIssued).length}/{records.length} Relief Distributed
          </p>
        </div>
        <button
          type="button"
          className="vin-hh-scan-btn"
          onClick={() => { setReliefScanModal(null); setShowScanner(true); }}
          title="Scan Relief Goods Stub"
        >
          <QrCode size={18} /> Scan Relief
        </button>
      </header>
      {/* Search + Scan Toolbar */}
      <div className="vin-hh-toolbar">
        <div className="vin-mob-search-wrapper" style={{ flex: 1, marginBottom: 0 }}>
          <Search size={18} className="vin-mob-search-icon" />
          <input
            type="text"
            placeholder="Search family or room…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setCurrentPage(1);
            }}
            className="vin-mob-search-input"
          />
        </div>
      </div>

      {/* Filter Bar — single Filters button + active chips */}
      <div className="vin-mon-filter-bar">
        {/* Filters trigger button */}
        <button
          type="button"
          className={`vin-hh-filters-trigger ${activeFilters > 0 ? 'active' : ''}`}
          onClick={() => setShowFilterSheet(true)}
        >
          <SlidersHorizontal size={14} className="vin-hh-filters-trigger-icon" />
          <span>Filters</span>
          {activeFilters > 0 && (
            <span className="vin-hh-filters-trigger-badge">{activeFilters}</span>
          )}
        </button>

        {/* Active filter chips */}
        {filterStatus !== 'All' && (
          <button
            type="button"
            className="vin-hh-active-chip"
            onClick={() => {
              setFilterStatus('All');
              setCurrentPage(1);
            }}
          >
            <span>{filterStatus}</span>
            <X size={13} className="vin-hh-chip-close" />
          </button>
        )}
        {filterRelief !== 'All' && (
          <button
            type="button"
            className="vin-hh-active-chip"
            onClick={() => {
              setFilterRelief('All');
              setCurrentPage(1);
            }}
          >
            <span>Relief: {filterRelief === 'Issued' ? 'Received' : 'Not Received'}</span>
            <X size={13} className="vin-hh-chip-close" />
          </button>
        )}
        {filterRoom !== 'All Rooms' && (
          <button
            type="button"
            className="vin-hh-active-chip"
            onClick={() => {
              setFilterRoom('All Rooms');
              setCurrentPage(1);
            }}
          >
            <span>{filterRoom}</span>
            <X size={13} className="vin-hh-chip-close" />
          </button>
        )}

        {/* Result count pushed right */}
        <span style={{ marginLeft: 'auto', fontSize: '.78rem', color: '#64748b' }}>
          {filtered.length} result{filtered.length !== 1 ? 's' : ''}
        </span>
      </div>

      {/* Legend */}
      <div className="vin-mon-legend" style={{ flexWrap: 'wrap', gap: 10 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <CheckCircle2 size={14} color="#15803d" /> Present
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <AlertTriangle size={14} color="#b45309" /> For Follow-up
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <XCircle size={14} color="#b91c1c" /> Absent
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 8 }}>
          <img src={checkIcon} alt="" style={{ width: 14, height: 14 }} /> Relief Received
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <img src={removeIcon} alt="" style={{ width: 14, height: 14 }} /> Not Received
        </span>
      </div>

      {/* ── MONITOR DATA TABLE ── */}
      <div className="vin-mob-table-card">
        <div className="vin-mob-table-responsive">
          <table className="vin-mob-table">
            <thead>
              <tr>
                <th>FAMILY HEAD</th>
                <th style={{ textAlign: 'right' }}>ACTION</th>
              </tr>
            </thead>
            <tbody>
              {paginatedRecords.length === 0 ? (
                <tr>
                  <td colSpan={2} className="vin-mob-table-empty">
                    {records.length === 0
                      ? 'No evacuees have been assigned to an evacuation room yet.'
                      : 'No families match the current filter.'}
                  </td>
                </tr>
              ) : (
                paginatedRecords.map((item) => {
                  const statusKey = item.status === 'Recorded' ? 'Present' : item.status;
                  const reliefHistoryCount = reliefHistoryCounts[item.householdId];
                  const reliefHistoryCountLabel = getReliefHistoryCountLabel(reliefHistoryCount);
                  const hasReliefHistory = typeof reliefHistoryCount === 'number'
                    ? reliefHistoryCount > 0
                    : item.stubIssued;
                  let iconCls = 'present';
                  let badgeCls = 'badge-present';
                  let IconComp = CheckCircle2;

                  if (statusKey === 'For Follow-up') {
                    iconCls = 'followup';
                    badgeCls = 'badge-followup';
                    IconComp = AlertTriangle;
                  } else if (statusKey === 'Transferred') {
                    iconCls = 'transferred';
                    badgeCls = 'badge-transferred';
                    IconComp = Building;
                  } else if (statusKey === 'Decamped') {
                    iconCls = 'decamped';
                    badgeCls = 'badge-decamped';
                    IconComp = Clock;
                  } else if (statusKey === 'Absent') {
                    iconCls = 'absent';
                    badgeCls = 'badge-absent';
                    IconComp = XCircle;
                  }

                  return (
                    <tr
                      key={item.id}
                      onClick={() => openMonitoringSheet(item)}
                      className="vin-mob-table-row"
                    >
                      <td>
                        <div className="vin-mob-td-name">
                          <div className={`vin-mon-table-icon ${iconCls}`}>
                            <IconComp size={16} />
                          </div>
                          <div className="vin-mob-head-details">
                            <div className="vin-mob-head-name">{item.name}</div>
                            <div className="vin-mob-head-sub">
                              <span>
                                {item.room === 'Multiple rooms'
                                  ? item.room
                                  : item.room === 'Assigned room'
                                    ? item.room
                                    : item.room?.toLowerCase().startsWith('room')
                                      ? item.room
                                      : `Room ${item.room}`}
                              </span>
                              <span className="vin-mob-sub-dot">•</span>
                              <span>{item.center.split(' ').slice(0, 2).join(' ')}</span>
                            </div>
                            <div className="vin-mob-head-badges" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                              <span className={`vin-mon-tile-badge ${badgeCls}`}>
                                {statusKey} ({item.ratio})
                              </span>
                              <span
                                className={hasReliefHistory ? 'vin-hh-badge-issued' : 'vin-hh-badge-notissued'}
                                aria-label={`${item.name}: ${reliefHistoryCountLabel}`}
                              >
                                <img
                                  src={hasReliefHistory ? checkIcon : removeIcon}
                                  alt=""
                                  className="vin-badge-img-icon"
                                />
                                <span>{reliefHistoryCountLabel}</span>
                              </span>
                              <span className="vin-mon-table-time">{item.timestamp}</span>
                            </div>
                          </div>
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', verticalAlign: 'middle' }}>
                        <div className="vin-mob-table-actions">
                          <button
                            type="button"
                            className="vin-mob-row-btn view"
                            onClick={(e) => {
                              e.stopPropagation();
                              setHistoryFamily(item);
                            }}
                          >
                            View Log
                          </button>
                          <button
                            type="button"
                            className="vin-mob-row-btn update"
                            onClick={(e) => {
                              e.stopPropagation();
                              openMonitoringSheet(item);
                            }}
                          >
                            Update
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* ── STICKY PAGINATION CONTROLS ── */}
        {filtered.length > 0 && (
          <div className="vin-mob-pagination">
            <span className="vin-mob-pagination-info">
              Page <strong>{currentPage}</strong> of <strong>{totalPages}</strong>
            </span>
            <div className="vin-mob-pagination-btns">
              <button
                type="button"
                className="vin-mob-page-btn vin-mob-page-nav"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
              >
                <ChevronLeft size={16} /> Prev
              </button>
              <button
                type="button"
                className="vin-mob-page-btn vin-mob-page-nav"
                disabled={currentPage === totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Next page"
              >
                Next <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ATTENDANCE SHEET */}
      {activeFamily && (
        <div className="vin-mob-sheet-overlay" onClick={() => setActiveFamily(null)}>
          <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()}>
            <div className="vin-mob-sheet-header">
              <div>
                <h2 className="vin-mob-sheet-title">Evacuee Monitoring</h2>
                <span style={{ fontSize: '.78rem', color: '#64748b' }}>
                  {activeFamily.center} • {activeFamily.room}
                </span>
              </div>
              <button type="button" className="vin-mob-sheet-close" onClick={() => setActiveFamily(null)}>
                <X size={18} />
              </button>
            </div>

            <div style={{ margin: '4px 0 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div className="vin-mob-input-label">FAMILY HEAD</div>
                <h3 style={{ margin: '2px 0 0', fontSize: '1.05rem', fontWeight: 800 }}>
                  {activeFamily.name}
                </h3>
              </div>
              {['Decamped', 'Returned Home'].includes(activeFamily.evacueeStatus) ? (
                <span
                  style={{
                    fontSize: '.75rem',
                    fontWeight: 700,
                    color: '#dc2626',
                    backgroundColor: '#fef2f2',
                    border: '1px solid #fecaca',
                    padding: '5px 10px',
                    borderRadius: 999,
                  }}
                >
                  {String(activeFamily.evacueeStatusRaw || '').toLowerCase() === 'returned home' ? 'Returned Home' : 'Decamped'}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDecampOpen(true)}
                  style={{
                    fontSize: '.78rem',
                    fontWeight: 700,
                    color: '#dc2626',
                    backgroundColor: '#fef2f2',
                    border: '1px solid #fecaca',
                    padding: '7px 12px',
                    borderRadius: 10,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Returned Home
                </button>
              )}
            </div>

            {/* Quick Relief pack issuance banner */}
            <div style={{
              margin: '0 0 14px',
              padding: '10px 14px',
              borderRadius: 12,
              background: activeFamily.stubIssued ? '#f0fdf4' : '#fefce8',
              border: `1px solid ${activeFamily.stubIssued ? '#bbf7d0' : '#fef08a'}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10
            }}>
              <div>
                <div style={{
                  fontSize: '0.82rem',
                  fontWeight: 700,
                  color: activeFamily.stubIssued ? '#15803d' : '#854d0e',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}>
                  {activeFamily.stubIssued ? <CheckCircle2 size={15} /> : <Ticket size={15} />}
                  <span>Relief Pack: {activeFamily.stubIssued ? 'Received' : 'Not Received'}</span>
                </div>
                <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: 2 }}>
                  Stub: <strong>{activeFamily.stubCode || 'N/A'}</strong>
                </div>
                <div
                  role="status"
                  aria-atomic="true"
                  style={{ fontSize: '0.75rem', color: '#64748b', marginTop: 2 }}
                >
                  History: <strong>{getReliefHistoryCountLabel(
                    reliefHistoryCounts[activeFamily.householdId || activeFamily.id]
                  )}</strong>
                </div>
              </div>
              <button
                  type="button"
                  onClick={() => requestReliefIssueConfirmation(
                    activeFamily.householdId || activeFamily.id,
                    null,
                    activeFamily.name
                  )}
                  style={{
                    background: '#7c3aed',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: 8,
                    padding: '6px 12px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {activeFamily.stubIssued ? 'Mark Another Pack Issued' : 'Mark Issued'}
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '14px 0 8px' }}>
              <h4 style={{ margin: 0, fontSize: '.92rem', fontWeight: 800 }}>
                Members Attendance
              </h4>
              <button
                type="button"
                onClick={handleMarkAllAccounted}
                style={{
                  background: '#f3e8ff',
                  border: '1px solid #ddd6fe',
                  color: '#6b21a8',
                  borderRadius: '8px',
                  padding: '4px 10px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4
                }}
              >
                <CheckCircle2 size={13} />
                All Present
              </button>
            </div>

            {(Array.isArray(activeFamily.members) ? activeFamily.members : []).map((member, memberIndex) => {
              const selectedRoomId = memberRoomSelections[member.key] ?? '';
              const centerObj = (Array.isArray(centers) ? centers : []).find((c) => c.id === activeFamily.centerId || c.name === activeFamily.center || c.displayName === activeFamily.center);
              const centerRoomList = (Array.isArray(centerObj?.rooms) ? centerObj.rooms : []).filter((room) => room?.dbId);
              const selectedRoomIsListed = centerRoomList.some((room) => room.dbId === selectedRoomId);
              const roomFieldId = `member-room-${member.key}`;
              const categories = (Array.isArray(member.categories) ? member.categories : [])
                .map((category) => String(category).trim())
                .filter((category) => category && category.toLowerCase() !== 'none');
              return (
                <div key={member.key} className="vin-mob-profile-card vin-mon-member-card" style={{ padding: 14, gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontWeight: 700, fontSize: '.95rem' }}>
                      {member.name}
                      {member.isHead && <span className="vin-mon-member-head-badge">Head</span>}
                    </span>
                  </div>
                  {categories.length > 0 && (
                    <div style={{ fontSize: '.8rem', color: '#64748b' }}>
                      Category: {categories.join(', ')}
                    </div>
                  )}
                  <div className="vin-mon-member-room-field">
                    <label htmlFor={roomFieldId} className="vin-mob-input-label">
                      Room for {member.name}
                    </label>
                    <button
                      type="button"
                      id={roomFieldId}
                      className="vin-mon-member-room-select"
                      aria-label={`Room for ${member.name}`}
                      onClick={() =>
                        setMemberRoomPickerTarget({
                          memberKey: member.key,
                          memberName: member.name,
                          currentRoomId: selectedRoomId,
                          centerRoomList,
                        })
                      }
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span>
                        {selectedRoomId
                          ? (centerRoomList.find((r) => r.dbId === selectedRoomId)?.name ||
                            centerRoomList.find((r) => r.dbId === selectedRoomId)?.roomName ||
                            'Previously recorded room')
                          : `Use household room (${activeFamily.room || 'Unassigned'})`}
                      </span>
                      <ChevronDown size={14} style={{ color: selectedRoomId ? '#6d28d9' : '#64748b', flexShrink: 0 }} />
                    </button>
                  </div>
                  <div className="vin-mob-attendance-group">
                    {[
                      { key: 'Accounted For', label: 'Present', cls: 'active-accounted' },
                      { key: 'Late', label: 'Late', cls: 'active-late' },
                      { key: 'Absent', label: 'Absent', cls: 'active-absent' },
                      { key: 'Decamped', label: 'Decamped', cls: 'active-decamped' },
                      { key: 'Returned Home', label: 'Returned Home', cls: 'active-decamped' },
                    ].map(({ key, label, cls }) => (
                      <button
                        key={key}
                        type="button"
                        className={`vin-mob-att-btn ${attendance[member.key] === key ? cls : ''}`}
                        aria-label={`Mark ${member.name}${member.isHead ? ', household head' : `, member ${memberIndex + 1}`} as ${label}`}
                        onClick={() => handleToggleMember(member.key, key)}
                      >
                        {label || key}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: '#64748b', fontSize: '.78rem' }}>
                    <span style={{ fontWeight: 600, textTransform: 'uppercase' }}>
                      {attendance[member.key] === 'Accounted For' ? 'PRESENT' : attendance[member.key] || 'STATUS'} TIME
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700, color: '#1e293b' }}>
                      <Clock size={14} />
                      {checkInTimes[member.key] || '--:-- --'}
                    </span>
                  </div>
                </div>
              );
            })}

            {/* Household Status selector */}
            <div className="vin-mob-input-group" style={{ marginTop: 12 }}>
              <label className="vin-mob-input-label">HOUSEHOLD STATUS</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {['Present', 'For Follow-up', 'Transferred', 'Decamped', 'Returned Home'].map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`vin-hh-filter-pill ${monitorForm.householdStatus === s ? 'active' : ''}`}
                    onClick={() => setMonitorForm((f) => ({ ...f, householdStatus: s }))}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            {/* Remarks */}
            <div className="vin-mob-input-group" style={{ marginTop: 12 }}>
              <label className="vin-mob-input-label">REMARKS (optional)</label>
              <textarea
                className="vin-mob-select"
                rows={2}
                style={{ resize: 'none' }}
                placeholder="e.g. Member went to check house, returned later"
                value={monitorForm.remarks}
                onChange={(e) => setMonitorForm((f) => ({ ...f, remarks: e.target.value }))}
              />
            </div>

            <button
              type="button"
              className="vin-mob-sheet-submit-btn"
              onClick={handleSaveUpdate}
              disabled={isSavingMonitor}
              aria-busy={isSavingMonitor}
              style={{ marginTop: 12 }}
            >
              {isSavingMonitor ? 'Saving Monitoring Update…' : 'Save Monitoring Update'}
            </button>

          </div>
        </div>
      )}

      {/* FAMILY ACTIVITY HISTORY & RELIEF LOG */}
      {historyFamily && (
        <div className="vin-mob-sheet-overlay" onClick={() => setHistoryFamily(null)}>
          <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="vin-mob-sheet-header">
              <div>
                <h2 className="vin-mob-sheet-title">Family Activity History</h2>
                <span style={{ fontSize: '.78rem', color: '#64748b' }}>
                  {historyFamily.center} • {historyFamily.room}
                </span>
              </div>
              <button type="button" className="vin-mob-sheet-close" onClick={() => setHistoryFamily(null)}>
                <X size={18} />
              </button>
            </div>

            <div>
              <div className="vin-mob-input-label">FAMILY HEAD</div>
              <h3 style={{ margin: '2px 0 0', fontSize: '1.05rem', fontWeight: 800, color: '#0f172a' }}>
                {historyFamily.name}
              </h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, fontSize: '.78rem', color: '#64748b' }}>
                <span>Stub: <strong>{historyFamily.stubCode || 'N/A'}</strong></span>
              </div>
            </div>

            {/* Segmented Tab Controls: Attendance Logs vs Relief Goods History */}
            <div style={{ display: 'flex', gap: 6, margin: '14px 0 10px', background: '#f1f5f9', padding: 4, borderRadius: 10 }}>
              <button
                type="button"
                onClick={() => setHistoryTab('attendance')}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 8,
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  border: 'none',
                  cursor: 'pointer',
                  background: historyTab === 'attendance' ? '#ffffff' : 'transparent',
                  color: historyTab === 'attendance' ? '#7c3aed' : '#64748b',
                  boxShadow: historyTab === 'attendance' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  transition: 'all 0.15s ease',
                }}
              >
                <Clock size={14} /> Attendance ({historyFamilyLogs.length})
              </button>
              <button
                type="button"
                onClick={() => setHistoryTab('relief')}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 8,
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  border: 'none',
                  cursor: 'pointer',
                  background: historyTab === 'relief' ? '#ffffff' : 'transparent',
                  color: historyTab === 'relief' ? '#7c3aed' : '#64748b',
                  boxShadow: historyTab === 'relief' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  transition: 'all 0.15s ease',
                }}
              >
                <PackageCheck size={14} /> Relief History ({familyReliefHistory.length})
              </button>
            </div>

            {/* TAB 1: Attendance History */}
            {historyTab === 'attendance' && (
              <div>
                {historyFamilyLogs.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {historyFamilyLogs.map((logItem) => (
                      <button
                        key={logItem.id}
                        type="button"
                        onClick={() => setSelectedLogDetails(logItem)}
                        style={{
                          padding: '10px 12px',
                          backgroundColor: '#ffffff',
                          borderRadius: 10,
                          border: '1.5px solid #e2e8f0',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          textAlign: 'left',
                        }}
                      >
                        <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontWeight: 700, fontSize: '.84rem', color: '#0f172a' }}>
                            {logItem.createdAt
                              ? new Date(logItem.createdAt).toLocaleString('en-US', {
                                month: 'short',
                                day: 'numeric',
                                hour: 'numeric',
                                minute: '2-digit',
                                hour12: true,
                              })
                              : 'Recorded'}
                          </span>
                          <span
                            style={{
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 6,
                              background:
                                logItem.householdStatus === 'Present'
                                  ? '#f3e8ff'
                                  : logItem.householdStatus === 'Decamped'
                                    ? '#f1f5f9'
                                    : '#fef3c7',
                              color:
                                logItem.householdStatus === 'Present'
                                  ? '#6b21a8'
                                  : logItem.householdStatus === 'Decamped'
                                    ? '#475569'
                                    : '#92400e',
                            }}
                          >
                            {logItem.householdStatus}
                          </span>
                        </span>
                        <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '.78rem', color: '#64748b' }}>
                          <span>{logItem.presentCount}/{logItem.totalMembers} present • Tap to view details</span>
                          <ChevronRight size={14} />
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div style={{ padding: 14, backgroundColor: '#f8faf9', borderRadius: 12, border: '1px solid #eef2f0', display: 'flex', alignItems: 'center', gap: 8, color: '#64748b', fontSize: '.85rem' }}>
                    <Clock size={16} />
                    <span>No monitoring records yet for this household.</span>
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: Relief Goods Distribution History */}
            {historyTab === 'relief' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {loadingReliefHistory ? (
                  <div style={{ textAlign: 'center', padding: '24px 0', color: '#64748b', fontSize: '0.85rem' }}>
                    Loading relief distribution history…
                  </div>
                ) : familyReliefHistory.length === 0 ? (
                  <div style={{ padding: 16, backgroundColor: '#f8fafc', borderRadius: 12, border: '1px dashed #cbd5e1', textAlign: 'center' }}>
                    <Package size={28} color="#94a3b8" style={{ margin: '0 auto 6px' }} />
                    <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#334155' }}>
                      No Relief Packs Issued Yet
                    </div>
                    <p style={{ margin: '4px 0 12px', fontSize: '0.78rem', color: '#64748b' }}>
                      This family has not received relief assistance for this event yet.
                    </p>
                    <button
                      type="button"
                      className="vin-mob-sheet-submit-btn"
                      onClick={() => requestReliefIssueConfirmation(
                        historyFamily.householdId || historyFamily.id,
                        familyReliefHistory.length + 1,
                        historyFamily.name
                      )}
                      style={{ padding: '10px 14px', fontSize: '0.84rem' }}
                    >
                      <PackageCheck size={16} /> Issue Wave 1 Relief Pack
                    </button>
                  </div>
                ) : (
                  <div>
                    {/* Summary Counter */}
                    <div style={{
                      padding: '10px 12px',
                      background: '#f5f3ff',
                      borderRadius: 10,
                      border: '1px solid #ddd6fe',
                      marginBottom: 10,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}>
                      <div>
                        <div style={{ fontSize: '0.72rem', color: '#6d28d9', fontWeight: 700, textTransform: 'uppercase' }}>
                          TOTAL AID RECORDS
                        </div>
                        <div style={{ fontWeight: 800, fontSize: '0.95rem', color: '#5b21b6' }}>
                          {familyReliefHistory.length} Relief Pack{familyReliefHistory.length !== 1 ? 's' : ''} Recorded
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', fontSize: '0.75rem', color: '#6b21a8' }}>
                        First: {formatDateTime(familyReliefHistory[familyReliefHistory.length - 1]?.stubIssuedAt).split(',')[0]}
                      </div>
                    </div>

                    {/* Timeline List */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240, overflowY: 'auto' }}>
                      {familyReliefHistory.map((item, idx) => (
                        <div
                          key={item.id || idx}
                          style={{
                            padding: '10px 12px',
                            backgroundColor: '#ffffff',
                            borderRadius: 10,
                            border: '1px solid #e2e8f0',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontWeight: 800, fontSize: '0.85rem', color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6 }}>
                              <PackageCheck size={15} color="#16a34a" />
                              {item.waveLabel || `Wave ${familyReliefHistory.length - idx}`}
                            </span>
                            <span style={{
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              color: item.isPendingSync ? '#a16207' : '#16a34a',
                              background: item.isPendingSync ? '#fefce8' : '#f0fdf4',
                              padding: '2px 8px',
                              borderRadius: 6,
                              border: `1px solid ${item.isPendingSync ? '#fde68a' : '#bbf7d0'}`,
                            }}>
                              {item.isPendingSync ? 'Pending sync' : 'Claimed'}
                            </span>
                          </div>
                          <div style={{ fontSize: '0.78rem', color: '#475569', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Clock size={13} color="#64748b" />
                            <span>{formatDateTime(item.stubIssuedAt)}</span>
                          </div>
                          <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                            <span>{item.centerName} • {item.roomName}</span>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Quick Button to Issue Next Wave Pack */}
                    <button
                      type="button"
                      className="vin-mob-sheet-submit-btn"
                      onClick={() => requestReliefIssueConfirmation(
                        historyFamily.householdId || historyFamily.id,
                        familyReliefHistory.length + 1,
                        historyFamily.name
                      )}
                      style={{ marginTop: 12, padding: '11px 14px', fontSize: '0.86rem' }}
                    >
                      <PackageCheck size={16} /> Issue Wave {familyReliefHistory.length + 1} Relief Pack
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* FILTER SHEET */}
      {showFilterSheet && (
        <MonFilterSheet
          filterStatus={filterStatus}
          filterRelief={filterRelief}
          filterRoom={filterRoom}
          filterCenter={filterCenter}
          isAllCenters={isAllCenters}
          centerName={assignedCenter}
          records={records}
          search={search}
          centersList={centers}
          onApply={(status, relief, room, center) => {
            setFilterStatus(status);
            setFilterRelief(relief);
            if (isAllCenters) {
              setFilterCenter(center || 'All Centers');
            } else {
              setFilterRoom(room);
            }
            setCurrentPage(1);
          }}
          onClose={() => setShowFilterSheet(false)}
        />
      )}

      {/* ── QR SCANNER MODAL ── */}
      {showScanner && (
        <Suspense fallback={null}>
          <QrScannerModal
            title="Scan Relief Goods Stub"
            hint="Scan a household stub from any center. The household must be in current monitoring to receive relief."
            onScan={handleReliefScan}
            onClose={() => setShowScanner(false)}
          />
        </Suspense>
      )}

      {/* ── RELIEF DISTRIBUTION VERIFICATION MODAL ── */}
      {reliefScanModal && (
        <div className="vin-mob-sheet-overlay" onClick={() => setReliefScanModal(null)}>
          <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="vin-mob-sheet-header">
              <h2 className="vin-mob-sheet-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <PackageCheck size={20} color="#7c3aed" /> Relief Goods Distribution
              </h2>
            </div>

            {reliefScanModal.status === 'eligible' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  color: '#15803d',
                  fontSize: '0.88rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontWeight: 600,
                }}>
                  <CheckCircle2 size={18} color="#16a34a" />
                  <span>Eligible for Relief Pack Distribution</span>
                </div>

                <div className="vin-hh-stub-card" style={{ margin: 0 }}>
                  <div className="vin-mob-profile-top">
                    <div className="vin-mob-avatar-circle" style={{ width: 44, height: 44 }}><User size={20} /></div>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '1.05rem', color: '#0f172a' }}>{reliefScanModal.household?.name || 'Household'}</div>
                      <div style={{ fontSize: '.8rem', color: '#64748b' }}>
                        Code: <strong>{reliefScanModal.household?.stubCode || reliefScanModal.household?.householdCode || 'Pending'}</strong>
                      </div>
                    </div>
                  </div>
                  <div className="vin-hh-stub-meta">
                    <div><span className="vin-mob-field-label">ROOM</span><div>{reliefScanModal.household.room}</div></div>
                    <div><span className="vin-mob-field-label">MEMBERS</span><div>{reliefScanModal.household.familyCount} persons</div></div>
                    <div><span className="vin-mob-field-label">CENTER</span><div style={{ fontSize: '.8rem' }}>{reliefScanModal.household.center}</div></div>
                    <div><span className="vin-mob-field-label">VULNERABILITY</span><div>
                      {Array.isArray(reliefScanModal.household.vulnerabilities) && reliefScanModal.household.vulnerabilities.length > 0
                        ? reliefScanModal.household.vulnerabilities.join(', ')
                        : 'None'}
                    </div></div>
                  </div>
                </div>

                <button
                  type="button"
                  className="vin-mob-sheet-submit-btn"
                  onClick={() => requestReliefIssueConfirmation(
                    reliefScanModal.household.id,
                    1,
                    reliefScanModal.household.name
                  )}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    background: '#7c3aed',
                    padding: '14px',
                    fontSize: '0.95rem',
                    fontWeight: 800,
                  }}
                >
                  <PackageCheck size={18} />
                  Confirm &amp; Issue Relief Pack
                </button>
              </div>
            )}

            {reliefScanModal.status === 'issued-success' && (
              <div style={{ textAlign: 'center', padding: '16px 8px' }}>
                <div style={{
                  width: 56,
                  height: 56,
                  borderRadius: '50%',
                  background: '#f0fdf4',
                  border: '2px solid #bbf7d0',
                  color: '#16a34a',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 12px'
                }}>
                  <CheckCircle2 size={32} />
                </div>
                <h3 style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a', marginBottom: 6 }}>
                  Relief Pack Issued!
                </h3>
                <p style={{ fontSize: '0.86rem', color: '#64748b', marginBottom: 16 }}>
                  {reliefScanModal.issuedWave ? `Relief Pack Wave ${reliefScanModal.issuedWave}` : 'Relief pack'} for <strong>{reliefScanModal.household?.name || 'Household'}</strong> {reliefScanModal.isPendingSync
                    ? 'was saved on this device and will sync when a connection is available.'
                    : 'has been verified and permanently recorded in the disaster relief history log.'}
                </p>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    disabled={isDecamping}
                    style={{
                      flex: 1,
                      padding: '12px',
                      borderRadius: 12,
                      fontWeight: 700,
                      border: '1px solid #fecaca',
                      backgroundColor: '#fef2f2',
                      color: '#dc2626',
                      cursor: 'pointer',
                    }}
                    onClick={() => setConfirmReliefDepartOpen(true)}
                  >
                    {isDecamping ? 'Updating...' : 'Returned Home & Done'}
                  </button>
                  <button
                    type="button"
                    style={{
                      flex: 1,
                      padding: '12px',
                      borderRadius: 12,
                      border: 'none',
                      background: 'linear-gradient(135deg, #7c3aed 0%, #6b21a8 100%)',
                      color: '#ffffff',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                    disabled={isDecamping}
                    onClick={() => setReliefScanModal(null)}
                  >
                    Done
                  </button>
                </div>
              </div>
            )}

            {reliefScanModal.status === 'history-warning' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {/* Alert Box */}
                <div style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: reliefScanModal.claimedToday ? '#fef2f2' : '#f5f3ff',
                  border: `1.5px solid ${reliefScanModal.claimedToday ? '#fecaca' : '#ddd6fe'}`,
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                }}>
                  {reliefScanModal.claimedToday ? (
                    <AlertTriangle size={22} color="#dc2626" style={{ flexShrink: 0, marginTop: 2 }} />
                  ) : (
                    <PackageCheck size={22} color="#7c3aed" style={{ flexShrink: 0, marginTop: 2 }} />
                  )}
                  <div>
                    <div style={{
                      fontWeight: 800,
                      fontSize: '0.92rem',
                      color: reliefScanModal.claimedToday ? '#991b1b' : '#5b21b6',
                    }}>
                      {reliefScanModal.claimedToday
                        ? '⚠️ Already Claimed Today!'
                        : `Previous Relief Received (${reliefScanModal.totalPacks} Pack${reliefScanModal.totalPacks !== 1 ? 's' : ''})`}
                    </div>
                    <p style={{
                      margin: '4px 0 0',
                      fontSize: '0.82rem',
                      color: reliefScanModal.claimedToday ? '#b91c1c' : '#6b21a8',
                      lineHeight: 1.4,
                    }}>
                      {reliefScanModal.claimedToday
                        ? `This household already claimed a relief pack today at ${formatTimeOnly(reliefScanModal.latestClaim?.stubIssuedAt)}. Please verify before distributing another pack.`
                        : `This household received previous disaster relief packs. You can verify history and issue subsequent waves below.`}
                    </p>
                  </div>
                </div>

                {/* Household Overview */}
                <div className="vin-hh-stub-card" style={{ margin: 0 }}>
                  <div className="vin-mob-profile-top">
                    <div className="vin-mob-avatar-circle" style={{ width: 44, height: 44 }}><User size={20} /></div>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '1.05rem', color: '#0f172a' }}>{reliefScanModal.household?.name || 'Household'}</div>
                      <div style={{ fontSize: '.8rem', color: '#64748b' }}>
                        Code: <strong>{reliefScanModal.household?.stubCode || reliefScanModal.household?.householdCode || 'Pending'}</strong>
                      </div>
                    </div>
                  </div>
                  <div className="vin-hh-stub-meta">
                    <div><span className="vin-mob-field-label">ROOM</span><div>{reliefScanModal.household?.room}</div></div>
                    <div><span className="vin-mob-field-label">MEMBERS</span><div>{reliefScanModal.household?.familyCount} persons</div></div>
                    <div><span className="vin-mob-field-label">CENTER</span><div style={{ fontSize: '.8rem' }}>{reliefScanModal.household?.center}</div></div>
                    <div><span className="vin-mob-field-label">TOTAL PACKS</span><div><strong>{reliefScanModal.totalPacks} claimed</strong></div></div>
                  </div>
                </div>

                {/* First Pack Date & Time Highlight (Informs user exactly when first pack was received) */}
                <div style={{
                  padding: '10px 14px',
                  background: '#f8fafc',
                  borderRadius: 10,
                  border: '1.5px solid #e2e8f0',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}>
                  <div>
                    <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                      FIRST RELIEF PACK RECEIVED
                    </div>
                    <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0f172a', marginTop: 2 }}>
                      {formatDateTime(reliefScanModal.firstClaim?.stubIssuedAt)}
                    </div>
                  </div>
                  <span style={{
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    padding: '3px 8px',
                    borderRadius: 6,
                    background: '#ede9fe',
                    color: '#6d28d9',
                  }}>
                    {reliefScanModal.firstClaim?.waveLabel || 'Wave 1'}
                  </span>
                </div>

                {/* Complete History Log Timeline */}
                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', marginBottom: 6, display: 'flex', justifyContent: 'space-between' }}>
                    <span>DISTRIBUTION HISTORY LOG</span>
                    <span style={{ color: '#7c3aed', fontWeight: 700 }}>{reliefScanModal.history.length} Record{reliefScanModal.history.length !== 1 ? 's' : ''}</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 150, overflowY: 'auto' }}>
                    {reliefScanModal.history.map((hItem, idx) => (
                      <div key={hItem.id || idx} style={{
                        padding: '8px 10px',
                        background: '#ffffff',
                        borderRadius: 8,
                        border: '1px solid #e2e8f0',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#0f172a' }}>
                            {hItem.waveLabel || `Wave ${reliefScanModal.history.length - idx}`}
                          </div>
                          <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                            {formatDateTime(hItem.stubIssuedAt)}
                          </div>
                        </div>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#16a34a', background: '#f0fdf4', padding: '2px 6px', borderRadius: 4, border: '1px solid #bbf7d0' }}>
                          Claimed
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Multi-Wave Issue or Close Action Buttons */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    className="vin-mob-sheet-submit-btn"
                    onClick={() => requestReliefIssueConfirmation(
                      reliefScanModal.household.id,
                      reliefScanModal.totalPacks + 1,
                      reliefScanModal.household.name
                    )}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      background: reliefScanModal.claimedToday ? '#b45309' : '#7c3aed',
                      padding: '13px',
                      fontSize: '0.92rem',
                      fontWeight: 800,
                    }}
                  >
                    <PackageCheck size={18} />
                    {reliefScanModal.claimedToday
                      ? `Authorize & Issue Additional Pack (Wave ${reliefScanModal.totalPacks + 1})`
                      : `Confirm & Issue Wave ${reliefScanModal.totalPacks + 1} Relief Pack`}
                  </button>

                  <button
                    type="button"
                    className="vin-btn-cancel"
                    style={{ width: '100%', padding: '12px', borderRadius: 12, fontWeight: 700 }}
                    onClick={() => setReliefScanModal(null)}
                  >
                    Not now
                  </button>
                </div>
              </div>
            )}

            {reliefScanModal.status === 'not-active' && (
              <div style={{ textAlign: 'center', padding: '12px 6px' }}>
                <div style={{
                  width: 52,
                  height: 52,
                  borderRadius: '50%',
                  background: '#fef2f2',
                  border: '2px solid #fecaca',
                  color: '#dc2626',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 10px'
                }}>
                  <XCircle size={28} />
                </div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: '#991b1b', marginBottom: 4 }}>
                  Cannot Issue Relief Pack
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#475569', marginBottom: 12, lineHeight: 1.4 }}>
                  {reliefScanModal.errorMsg}
                </p>
                <div style={{ padding: 10, background: '#fef2f2', borderRadius: 8, border: '1px solid #fecaca', fontSize: '0.8rem', color: '#b91c1c', marginBottom: 16 }}>
                  Only active evacuees currently staying in an evacuation center are eligible to claim relief packs.
                </div>
                <button
                  type="button"
                  className="vin-btn-cancel"
                  style={{ width: '100%', padding: '12px', borderRadius: 12, fontWeight: 700 }}
                  onClick={() => setReliefScanModal(null)}
                >
                  Close
                </button>
              </div>
            )}

            {(reliefScanModal.status === 'not-found' || reliefScanModal.status === 'lookup-error') && (
              <div style={{ textAlign: 'center', padding: '12px 6px' }}>
                <div style={{
                  width: 52,
                  height: 52,
                  borderRadius: '50%',
                  background: '#fef2f2',
                  border: '2px solid #fecaca',
                  color: '#dc2626',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 10px'
                }}>
                  <XCircle size={28} />
                </div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: '#991b1b', marginBottom: 4 }}>
                  {reliefScanModal.status === 'lookup-error' ? 'Center Search Failed' : 'Stub Not Found'}
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#475569', marginBottom: 16 }}>
                  {reliefScanModal.errorMsg}
                </p>
                <button
                  type="button"
                  className="vin-btn-cancel"
                  style={{ width: '100%', padding: '12px', borderRadius: 12, fontWeight: 700 }}
                  onClick={() => setReliefScanModal(null)}
                >
                  Close
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── LOG DETAILS MODAL (Click to view full log record) ── */}
      {selectedLogDetails && (
        <div className="vin-mob-sheet-overlay" onClick={() => setSelectedLogDetails(null)} style={{ zIndex: 10000 }}>
          <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="vin-mob-sheet-header">
              <div>
                <h2 className="vin-mob-sheet-title">Monitoring Round Details</h2>
                <span style={{ fontSize: '.78rem', color: '#64748b' }}>
                  {selectedLogDetails.createdAt
                    ? new Date(selectedLogDetails.createdAt).toLocaleString('en-US', {
                      month: 'long',
                      day: 'numeric',
                      year: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                      hour12: true,
                    })
                    : 'Log Record'}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 6 }}>
              {/* Summary banner */}
              <div style={{
                padding: '12px 14px',
                borderRadius: 12,
                backgroundColor: '#f8fafc',
                border: '1px solid #e2e8f0',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}>
                <div>
                  <div style={{ fontSize: '0.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 600 }}>OVERALL STATUS</div>
                  <div style={{ fontSize: '1rem', fontWeight: 800, color: '#0f172a' }}>{selectedLogDetails.householdStatus}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '0.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 600 }}>HEADCOUNT RATIO</div>
                  <div style={{ fontSize: '1rem', fontWeight: 800, color: '#6b21a8' }}>
                    {selectedLogDetails.presentCount} / {selectedLogDetails.totalMembers} Present
                  </div>
                </div>
              </div>

              {/* Members attendance list with status and timestamps */}
              <div>
                <span className="vin-mob-input-label">MEMBER ATTENDANCE BREAKDOWN</span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                  {Array.isArray(selectedLogDetails.membersAttendance) && selectedLogDetails.membersAttendance.length > 0 ? (
                    selectedLogDetails.membersAttendance.map((m, idx) => {
                      const mStatus = m.status || 'Accounted For';
                      const memberRoomName = m.room_name ||
                        getCenterRoomName(centers, selectedLogDetails.centerId, m.room_id) ||
                        (!m.room_id ? selectedLogDetails.room : null) ||
                        'Unassigned';
                      let statusBg = '#f3e8ff';
                      let statusColor = '#6b21a8';
                      if (mStatus === 'Absent') {
                        statusBg = '#fef2f2';
                        statusColor = '#dc2626';
                      } else if (mStatus === 'Late') {
                        statusBg = '#fef3c7';
                        statusColor = '#d97706';
                      } else if (mStatus === 'Decamped') {
                        statusBg = '#f1f5f9';
                        statusColor = '#475569';
                      }

                      return (
                        <div
                          key={m.member_id || `${m.name || 'member'}-${idx}`}
                          style={{
                            padding: '10px 12px',
                            borderRadius: 10,
                            backgroundColor: '#ffffff',
                            border: '1px solid #e2e8f0',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#0f172a' }}>{m.name}</div>
                            <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: 2 }}>
                              Room: {memberRoomName}
                            </div>
                            <div style={{ fontSize: '0.75rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                              <Clock size={12} />
                              <span>{m.check_in_time || 'Time not recorded'}</span>
                            </div>
                          </div>
                          <span
                            style={{
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              padding: '3px 8px',
                              borderRadius: 6,
                              backgroundColor: statusBg,
                              color: statusColor,
                            }}
                          >
                            {mStatus === 'Accounted For' ? 'Present' : mStatus}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    <div style={{ padding: 10, color: '#64748b', fontSize: '.84rem' }}>No individual member breakdown recorded.</div>
                  )}
                </div>
              </div>

              {selectedLogDetails.remarks && (
                <div style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  backgroundColor: '#fefce8',
                  border: '1px solid #fef08a',
                  fontSize: '0.82rem',
                  color: '#713f12',
                }}>
                  <strong>Remarks:</strong> {selectedLogDetails.remarks}
                </div>
              )}

              <button
                type="button"
                className="vin-btn-cancel"
                style={{ width: '100%', padding: '12px', borderRadius: 12, fontWeight: 700, marginTop: 6 }}
                onClick={() => setSelectedLogDetails(null)}
              >
                Close Log Details
              </button>
            </div>
          </div>
        </div>
      )}
      {pendingReliefIssue && (
        <div
          className="vin-mob-sheet-overlay"
          style={{ zIndex: 1300, alignItems: 'center', padding: 16 }}
          onClick={() => !isIssuingRelief && setPendingReliefIssue(null)}
        >
          <div
            className="vin-mob-sheet-content"
            role="alertdialog"
            aria-modal="true"
            style={{ maxWidth: 400, borderRadius: 20 }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="vin-mob-sheet-header">
              <h2 className="vin-mob-sheet-title">Confirm Relief Pack</h2>
            </div>
            <p style={{ margin: '0 0 16px', fontSize: '.9rem', color: '#334155', lineHeight: 1.5 }}>
              Mark a relief pack as issued to <strong>{pendingReliefIssue.householdName}</strong>?
              {' '}This will record Relief Pack Wave {pendingReliefIssue.waveNumber}. Households may receive more than one pack.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
              <button
                type="button"
                className="vin-relief-issue-cancel"
                style={{
                  width: 'auto',
                  minHeight: 52,
                  maxHeight: 52,
                  height: 52,
                  margin: 0,
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: '1px solid #cbd5e1',
                  background: '#f1f5f9',
                  color: '#0f172a',
                  boxSizing: 'border-box',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  appearance: 'none',
                  fontFamily: 'inherit',
                  fontSize: '.9rem',
                  lineHeight: 1.2,
                  fontWeight: 700,
                }}
                disabled={isIssuingRelief}
                onClick={() => setPendingReliefIssue(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="vin-mob-sheet-submit-btn"
                style={{
                  width: 'auto',
                  minHeight: 52,
                  maxHeight: 52,
                  height: 52,
                  margin: 0,
                  padding: '12px 14px',
                  boxSizing: 'border-box',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  appearance: 'none',
                  fontFamily: 'inherit',
                  fontSize: '.9rem',
                  lineHeight: 1.2,
                }}
                disabled={isIssuingRelief}
                onClick={confirmReliefIssue}
              >
                {isIssuingRelief ? 'Issuing…' : 'Confirm & Issue'}
              </button>
            </div>
          </div>
        </div>
      )}
      {returnedHomeDoneMsg && (
        <div
          className="vin-mob-sheet-overlay"
          style={{ zIndex: 1200, alignItems: 'center', padding: 16 }}
          onClick={() => setReturnedHomeDoneMsg(null)}
        >
          <div
            className="vin-mob-sheet-content"
            role="alertdialog"
            aria-modal="true"
            style={{ maxWidth: 380, borderRadius: 20, textAlign: 'center', padding: '24px 20px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{
              width: 56,
              height: 56,
              borderRadius: '50%',
              background: returnedHomeDoneMsg.type === 'error' ? '#fee2e2' : '#dcfce7',
              color: returnedHomeDoneMsg.type === 'error' ? '#dc2626' : '#16a34a',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 14px',
            }}>
              {returnedHomeDoneMsg.type === 'error' ? <AlertTriangle size={28} /> : <CheckCircle2 size={30} />}
            </div>
            <h3 style={{ margin: '0 0 8px', fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
              {returnedHomeDoneMsg.title || 'All Done!'}
            </h3>
            <p style={{ margin: '0 0 18px', fontSize: '.88rem', color: '#475569', lineHeight: 1.5 }}>
              {returnedHomeDoneMsg.message || returnedHomeDoneMsg}
            </p>
            <button
              type="button"
              onClick={() => setReturnedHomeDoneMsg(null)}
              style={{
                width: '100%',
                padding: '12px',
                borderRadius: 12,
                border: 'none',
                backgroundColor: returnedHomeDoneMsg.type === 'error' ? '#dc2626' : '#6d28d9',
                color: '#ffffff',
                fontWeight: 700,
                fontSize: '.9rem',
                cursor: 'pointer',
              }}
            >
              OK
            </button>
          </div>
        </div>
      )}

      {confirmReliefDepartOpen && reliefScanModal?.household && (
        <div
          className="vin-mob-sheet-overlay"
          style={{ zIndex: 1150, alignItems: 'center', padding: 16 }}
          onClick={() => !isDecamping && setConfirmReliefDepartOpen(false)}
        >
          <div
            className="vin-mob-sheet-content"
            style={{ maxWidth: 400, borderRadius: 20 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="vin-mob-sheet-header">
              <h2 className="vin-mob-sheet-title" style={{ fontSize: '1.05rem', color: '#dc2626' }}>
                Confirm Returned Home
              </h2>
            </div>
            <p style={{ margin: '0 0 16px', fontSize: '.9rem', color: '#334155', lineHeight: 1.5 }}>
              Mark <strong>{reliefScanModal.household.name}</strong> as <strong>Returned Home</strong>? This will set the household status to Returned Home (not Active) in Households.
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                className="vin-hh-filter-pill"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={isDecamping}
                onClick={() => setConfirmReliefDepartOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDecamping}
                onClick={async () => {
                  const targetHh = reliefScanModal.household;
                  const hhId = targetHh?.householdId || targetHh?.id;
                  const hh = centerHouseholds.find((h) => h.id === hhId) || targetHh;
                  if (!hh?.id) {
                    setConfirmReliefDepartOpen(false);
                    setReliefScanModal(null);
                    setReturnedHomeDoneMsg({
                      type: 'error',
                      title: 'Unable to update household',
                      message: 'Could not find the household record. Please close this dialog and try again.',
                    });
                    return;
                  }
                  setIsDecamping(true);
                  try {
                    const eventId = activeEvent?.status === 'Active' && activeEvent.id !== 'default-active-event'
                      ? activeEvent.id
                      : null;
                    await decampHousehold(hh.id, eventId, 'Returned Home');
                    removeDepartedHouseholdFromMonitor(hh.id);
                    await recordReturnedHomeLog(
                      hh,
                      hh.centerId || targetHh.centerId,
                      hh.roomId || targetHh.roomId
                    );
                    setConfirmReliefDepartOpen(false);
                    setReliefScanModal(null);
                    setReturnedHomeDoneMsg({
                      type: 'success',
                      title: 'All Done!',
                      message: `${hh.name || 'Household'} has been marked as Returned Home and their room is now available for another household.`,
                    });
                  } catch (err) {
                    console.warn('Could not depart/decamp household:', err);
                    setReturnedHomeDoneMsg({
                      type: 'error',
                      title: 'Unable to mark Returned Home',
                      message: err.message || 'Please try again.',
                    });
                  } finally {
                    setIsDecamping(false);
                  }
                }}
                style={{
                  flex: 1,
                  padding: '10px 14px',
                  borderRadius: 12,
                  border: 'none',
                  backgroundColor: '#dc2626',
                  color: '#ffffff',
                  fontWeight: 700,
                  fontSize: '.88rem',
                  cursor: 'pointer',
                }}
              >
                {isDecamping ? 'Updating...' : 'Confirm Returned Home'}
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmDecampOpen && activeFamily && (
        <div
          className="vin-mob-sheet-overlay"
          style={{ zIndex: 1150, alignItems: 'center', padding: 16 }}
          onClick={() => !isDecamping && setConfirmDecampOpen(false)}
        >
          <div
            className="vin-mob-sheet-content"
            style={{ maxWidth: 400, borderRadius: 20 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="vin-mob-sheet-header">
              <h2 className="vin-mob-sheet-title" style={{ fontSize: '1.05rem', color: '#dc2626' }}>
                Returned Home
              </h2>
            </div>
            <p style={{ margin: '0 0 16px', fontSize: '.9rem', color: '#334155', lineHeight: 1.5 }}>
              Mark <strong>{activeFamily.name}</strong> as <strong>Returned Home</strong>? This will set the household status to Returned Home (not Active) in Households.
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                className="vin-hh-filter-pill"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={isDecamping}
                onClick={() => setConfirmDecampOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDecamping}
                onClick={async () => {
                  setIsDecamping(true);
                  const hhId = activeFamily.householdId || activeFamily.id;
                  const hh = centerHouseholds.find((h) => h.id === hhId);
                  try {
                    if (!hh?.id) throw new Error('Could not find the household record to update its status.');
                    const eventId = activeEvent?.status === 'Active' && activeEvent.id !== 'default-active-event'
                      ? activeEvent.id
                      : null;
                    await decampHousehold(hh.id, eventId, 'Returned Home');
                    removeDepartedHouseholdFromMonitor(hh.id);
                    await recordReturnedHomeLog(
                      hh,
                      hh.centerId || activeFamily.centerId,
                      hh.roomId || activeFamily.roomId
                    );
                    const decampedMap = {};
                    (activeFamily.members || []).forEach((m) => {
                      const key = typeof m === 'object' ? m.key : m;
                      if (key) decampedMap[key] = 'Returned Home';
                    });
                    setAttendance((prev) => ({ ...prev, ...decampedMap }));
                    setActiveFamily(null);
                    setConfirmDecampOpen(false);
                    setReturnedHomeDoneMsg({
                      type: 'success',
                      title: 'All Done!',
                      message: `${activeFamily.name || 'Household'} has been marked as Returned Home and their room is now available for another household.`,
                    });
                  } catch (err) {
                    console.warn('Could not decamp household:', err);
                    setReturnedHomeDoneMsg({
                      type: 'error',
                      title: 'Unable to mark Returned Home',
                      message: err.message || 'Please try again.',
                    });
                  } finally {
                    setIsDecamping(false);
                  }
                }}
                style={{
                  flex: 1,
                  padding: '10px 14px',
                  borderRadius: 12,
                  border: 'none',
                  backgroundColor: '#dc2626',
                  color: '#ffffff',
                  fontWeight: 700,
                  fontSize: '.88rem',
                  cursor: 'pointer',
                }}
              >
                {isDecamping ? 'Updating...' : 'Confirm Returned Home'}
              </button>
            </div>
          </div>
        </div>
      )}

      {memberRoomPickerTarget && activeFamily && (
        <div
          className="vin-mob-sheet-overlay"
          style={{ zIndex: 1100 }}
          onClick={() => setMemberRoomPickerTarget(null)}
        >
          <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()}>
            <div className="vin-mob-sheet-header">
              <h2 className="vin-mob-sheet-title" style={{ fontSize: '1.05rem' }}>
                Assign Room — {memberRoomPickerTarget.memberName}
              </h2>
              <button
                type="button"
                className="vin-mob-sheet-close"
                onClick={() => setMemberRoomPickerTarget(null)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[
                { value: '', label: `Use household room (${activeFamily.room || 'Unassigned'})` },
                ...memberRoomPickerTarget.centerRoomList.map((r) => ({
                  value: r.dbId,
                  label: `${r.name || r.roomName || 'Room'} (${r.occupied ?? 0}/${r.capacity ?? 0})`,
                })),
              ].map((opt) => {
                const isSelected = (memberRoomPickerTarget.currentRoomId || '') === opt.value;
                return (
                  <button
                    key={opt.value || '__default'}
                    type="button"
                    onClick={() => {
                      const nextRoomId = opt.value;
                      const targetKey = memberRoomPickerTarget.memberKey;
                      setMemberRoomPickerTarget(null);
                      setMemberRoomSelections((prev) => ({
                        ...prev,
                        [targetKey]: nextRoomId,
                      }));
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '12px 14px',
                      borderRadius: 12,
                      border: isSelected ? '2px solid #6d28d9' : '1px solid #e2e8f0',
                      backgroundColor: isSelected ? '#f5f3ff' : '#ffffff',
                      color: isSelected ? '#5b21b6' : '#1e293b',
                      fontWeight: isSelected ? 700 : 600,
                      fontSize: '.9rem',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span>{opt.label}</span>
                    {isSelected && <CheckCircle2 size={16} style={{ color: '#6d28d9' }} />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      <ConfirmModal
        isOpen={Boolean(monitorFeedback)}
        title={monitorFeedback?.title || 'Monitoring update'}
        message={monitorFeedback?.message || ''}
        confirmLabel="Close"
        showCancelButton={false}
        variant={monitorFeedback?.variant || 'info'}
        onConfirm={() => setMonitorFeedback(null)}
        onCancel={() => setMonitorFeedback(null)}
      />
    </div>
  );
}

/* ──────────────────────────────────────────────
   Monitor Filter Sheet (bottom sheet panel)
   ────────────────────────────────────────────── */
function MonFilterSheet({ filterStatus, filterRelief, filterRoom, filterCenter = 'All Centers', isAllCenters = false, centerName, records, search, centersList = [], onApply, onClose }) {
  const [draftStatus, setDraftStatus] = useState(filterStatus);
  const [draftRelief, setDraftRelief] = useState(filterRelief);
  const [draftRoom, setDraftRoom] = useState(filterRoom);
  const [draftCenter, setDraftCenter] = useState(filterCenter);
  const [showRoomPicker, setShowRoomPicker] = useState(false);

  const handleReset = () => {
    setDraftStatus('All');
    setDraftRelief('All');
    setDraftRoom('All Rooms');
    setDraftCenter('All Centers');
  };

  const handleApply = () => {
    onApply(draftStatus, draftRelief, draftRoom, draftCenter);
    onClose();
  };

  /* Live result count based on draft */
  const draftCount = records.filter((r) => {
    const matchSearch =
      r.name.toLowerCase().includes(search.toLowerCase()) ||
      r.room.toLowerCase().includes(search.toLowerCase());
    const matchStatus =
      draftStatus === 'All' ||
      (draftStatus === 'Present' && (r.status === 'Present' || r.status === 'Recorded')) ||
      (draftStatus === 'For Follow-up' && r.status === 'For Follow-up') ||
      (draftStatus === 'Absent' && r.status === 'Absent') ||
      (draftStatus === 'Transferred' && r.status === 'Transferred');
    const matchRelief =
      draftRelief === 'All' ||
      (draftRelief === 'Issued' && r.stubIssued) ||
      (draftRelief === 'Not Issued' && !r.stubIssued);
    const matchCenter = isCenterMatch(r.center, centerName || 'All Centers', centersList);
    const matchRoom = isAllCenters
      ? (draftCenter === 'All Centers' || isCenterMatch(r.center, draftCenter, centersList))
      : (draftRoom === 'All Rooms' ||
        r.room === draftRoom ||
        r.roomNames.some((roomName) => roomName === draftRoom || `Room ${roomName}` === draftRoom));
    return matchSearch && matchStatus && matchRelief && matchCenter && matchRoom;
  }).length;

  return (
    <div className="vin-mob-sheet-overlay" onClick={onClose}>
      <div className="vin-hh-filter-sheet" onClick={(e) => e.stopPropagation()}>
        {/* Drag handle */}
        <div className="vin-hh-filter-sheet-handle" />

        {/* Header */}
        <div className="vin-hh-filter-sheet-header">
          <span className="vin-hh-filter-sheet-title">Filters</span>
          <button type="button" className="vin-hh-filter-sheet-reset" onClick={handleReset}>
            Reset
          </button>
        </div>

        {/* Status Pills */}
        <div className="vin-hh-filter-section">
          <div className="vin-hh-filter-section-label">Attendance Status</div>
          <div className="vin-hh-filter-pills-row">
            {[
              { id: 'All', label: 'All' },
              { id: 'Present', label: 'Present' },
              { id: 'For Follow-up', label: 'For Follow-up' },
              { id: 'Absent', label: 'Absent' },
              { id: 'Transferred', label: 'Transferred' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`vin-hh-filter-pill ${draftStatus === opt.id ? 'active' : ''}`}
                onClick={() => setDraftStatus(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Relief Status Pills */}
        <div className="vin-hh-filter-section">
          <div className="vin-hh-filter-section-label">Relief Goods Status</div>
          <div className="vin-hh-filter-pills-row">
            {[
              { id: 'All', label: 'All' },
              { id: 'Issued', label: 'Relief Received' },
              { id: 'Not Issued', label: 'Not Received' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`vin-hh-filter-pill ${draftRelief === opt.id ? 'active' : ''}`}
                onClick={() => setDraftRelief(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Room or Evacuation Center Picker */}
        <div className="vin-hh-filter-section">
          <div className="vin-hh-filter-section-label">{isAllCenters ? 'Evacuation Center' : 'Room'}</div>
          <div
            className="vin-hh-filter-select-wrap vin-hh-filter-tap-field"
            onClick={() => setShowRoomPicker(true)}
            role="button"
            tabIndex={0}
          >
            <div className="vin-hh-filter-select-display-txt">{isAllCenters ? draftCenter : draftRoom}</div>
            <ChevronDown size={16} className="vin-hh-filter-select-icon" />
          </div>
        </div>

        {/* Show Results Button */}
        <button type="button" className="vin-hh-filter-sheet-apply" onClick={handleApply}>
          Show {draftCount} result{draftCount !== 1 ? 's' : ''}
        </button>
      </div>

      {/* Room or Center Picker Bottom Sheet */}
      {showRoomPicker && isAllCenters && (
        <CenterSelectSheet
          selected={draftCenter}
          centersList={centersList}
          showAllOption={true}
          allCentersSub="Show records from all evacuation centers"
          onSelect={(c) => setDraftCenter(c)}
          onClose={() => setShowRoomPicker(false)}
        />
      )}
      {showRoomPicker && !isAllCenters && (
        <RoomSelectSheet
          selected={draftRoom}
          centerName={centerName}
          centersList={centersList}
          allRoomsSub="Show records from all rooms"
          onSelect={(r) => setDraftRoom(r)}
          onClose={() => setShowRoomPicker(false)}
        />
      )}
    </div>
  );
}
