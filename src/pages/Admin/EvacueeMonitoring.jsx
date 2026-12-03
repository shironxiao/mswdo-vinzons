import { useState, useMemo, useContext, useRef, useEffect } from 'react';
import {
  CheckCircle2, Clock, Building, ChevronLeft, ChevronRight,
  ChevronsLeft, ChevronsRight,
  AlertTriangle, House, Users, XCircle, X, Eye, Printer
} from 'lucide-react';
import './AdminFeatures.css';
import './AdminHousehold.css';
import {
  getCenterRoomName,
  useEvacuationCenters,
  isCenterMatch,
} from '../../lib/evacuationCenters.js';
import {
  fetchHouseholdDetails,
  fetchHouseholdMembers,
  useEventRoomPlacements,
  useHouseholds,
} from '../../lib/householdService.js';
import { useMonitoringLogs } from '../../lib/monitoringService.js';
import { AdminFilterModal, AdminFilterBar } from '../../components/AdminFilterModal.jsx';
import { PrintMonitorLogModal } from '../../components/PrintMonitorLogModal.jsx';
import { HouseholdReviewDetails } from '../../components/HouseholdReviewModal.jsx';
import { EventContext } from '../../context/eventContext.js';
import AdminSearchInput from '../../components/AdminSearchInput.jsx';
import {
  getHouseholdDetailRows,
  getHouseholdPersonDetails,
} from '../../lib/householdDetails.js';
import { useAdminCenterFilter } from '../../hooks/useAdminCenterFilter.js';
import { useRegisterAdminRefresh } from '../../hooks/useRegisterAdminRefresh.js';
import { ADMIN_POLLING_INTERVAL_MS } from '../../lib/adminRefreshConfig.js';

const STATUSES = ['All Status', 'Present', 'For Follow-up', 'Transferred', 'Absent'];
const MONITORING_FILTER_STORAGE_KEY = 'vinzons-admin-evacuee-monitoring-filters';
const DEFAULT_MONITORING_FILTERS = {
  center: 'All Centers',
  room: 'All Rooms',
  status: 'All Status',
};

function readMonitoringFilterPreferences() {
  if (typeof window === 'undefined') return {};
  try {
    const stored = window.sessionStorage.getItem(MONITORING_FILTER_STORAGE_KEY);
    if (!stored) return {};
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    return Object.fromEntries(Object.entries(parsed).map(([eventId, filters]) => [
      eventId,
      {
        center: typeof filters?.center === 'string'
          ? filters.center
          : DEFAULT_MONITORING_FILTERS.center,
        room: typeof filters?.room === 'string'
          ? filters.room
          : DEFAULT_MONITORING_FILTERS.room,
        status: typeof filters?.status === 'string'
          ? filters.status
          : DEFAULT_MONITORING_FILTERS.status,
      },
    ]));
  } catch (error) {
    console.warn('Could not restore evacuee monitoring filters:', error);
    return {};
  }
}

function getLatestActiveOperationPlacements(placements, eventId) {
  const latestByHousehold = new Map();
  placements
    .filter((placement) => (
      placement.event_id === eventId &&
      placement.status === 'Evacuated' &&
      placement.household_id &&
      placement.center_id
    ))
    .sort((left, right) => (
      (Date.parse(right.check_in_at || '') || 0) -
      (Date.parse(left.check_in_at || '') || 0)
    ))
    .forEach((placement) => {
      if (!latestByHousehold.has(placement.household_id)) {
        latestByHousehold.set(placement.household_id, placement);
      }
    });
  return [...latestByHousehold.values()];
}

function getLegacyActiveOperationHouseholds(households, event) {
  const operationStart = Date.parse(event?.declared_at || '');
  if (!Number.isFinite(operationStart)) return [];

  return households.filter((household) => {
    const householdCreatedAt = Date.parse(household.createdAt || '');
    return household.evacueeStatus === 'Active' &&
      household.centerId &&
      household.roomId &&
      Number.isFinite(householdCreatedAt) &&
      householdCreatedAt >= operationStart;
  });
}

function isTerminalHouseholdStatus(status) {
  return ['decamped', 'returned home'].includes(String(status || '').trim().toLowerCase());
}

function getMonitoringMembers(household) {
  const householdId = household.id || 'household';
  const members = (Array.isArray(household.members) ? household.members : [])
    .map((member, index) => {
      const name = typeof member === 'string'
        ? member.trim()
        : String(member?.name || member?.full_name || '').trim();
      if (!name) return null;

      return {
        id: typeof member === 'object' && member ? member.id || null : null,
        key: (typeof member === 'object' && member?.id) || `${householdId}-member-${index}`,
        name,
        isHead: Boolean(
          member?.isHead ||
          String(member?.relationship || '').trim().toLowerCase() === 'head'
        ),
        roomId: typeof member === 'object' && member ? member.roomId || null : null,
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
        roomId: household.roomId || null,
      });
    }
  }

  return members;
}

function getPaginationItems(currentPage, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  if (currentPage <= 4) {
    return [1, 2, 3, 4, 5, '...', totalPages];
  }
  if (currentPage >= totalPages - 3) {
    return [1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, '...', currentPage - 1, currentPage, currentPage + 1, '...', totalPages];
}

export default function EvacueeMonitoring() {
  const { selectedEvent } = useContext(EventContext);
  const { centers, refetch: refreshCenters } = useEvacuationCenters({
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const {
    filterCenter,
    setFilterCenter,
    defaultFilterCenter,
  } = useAdminCenterFilter(centers);
  const { households, refresh: refreshHouseholds } = useHouseholds(centers, {
    fetchAll: true,
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const { placements, refresh: refreshPlacements } = useEventRoomPlacements(
    selectedEvent?.id,
    { pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS }
  );
  const currentOperationPlacements = useMemo(
    () => getLatestActiveOperationPlacements(placements, selectedEvent?.id),
    [placements, selectedEvent?.id]
  );
  const legacyActiveHouseholds = useMemo(
    () => selectedEvent?.status === 'Active'
      ? getLegacyActiveOperationHouseholds(households, selectedEvent)
      : [],
    [households, selectedEvent]
  );
  const eventCenterIds = useMemo(() => [...new Set([
    ...placements
      .filter((placement) => placement.event_id === selectedEvent?.id)
      .map((placement) => placement.center_id),
    ...legacyActiveHouseholds.map((household) => household.centerId),
  ].filter(Boolean))].sort(), [
    placements,
    legacyActiveHouseholds,
    selectedEvent?.id,
  ]);
  const { logs, refresh: refreshLogs } = useMonitoringLogs(
    centers,
    null,
    eventCenterIds,
    { pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS }
  );

  const [filterPreferences, setFilterPreferences] = useState(readMonitoringFilterPreferences);
  const filterScope = selectedEvent?.id || 'no-operation';
  const activeFilters = filterPreferences[filterScope] || DEFAULT_MONITORING_FILTERS;
  const filterRoom = activeFilters.room;
  const filterStatus = activeFilters.status;
  const [search, setSearch] = useState('');
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [selectedHouseholdDetails, setSelectedHouseholdDetails] = useState(null);
  const [selectedHouseholdMembers, setSelectedHouseholdMembers] = useState([]);
  const [isLoadingHouseholdDetails, setIsLoadingHouseholdDetails] = useState(false);
  const [householdDetailsError, setHouseholdDetailsError] = useState('');
  const selectedHouseholdDetailsRequest = useRef(0);
  const [pageState, setPageState] = useState({ scope: filterScope, page: 1 });
  const currentPage = pageState.scope === filterScope ? pageState.page : 1;
  const setCurrentPage = (nextPage) => {
    setPageState((current) => {
      const previousPage = current.scope === filterScope ? current.page : 1;
      return {
        scope: filterScope,
        page: typeof nextPage === 'function' ? nextPage(previousPage) : nextPage,
      };
    });
  };
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(
        MONITORING_FILTER_STORAGE_KEY,
        JSON.stringify(filterPreferences)
      );
    } catch (error) {
      console.warn('Could not save evacuee monitoring filters:', error);
    }
  }, [filterPreferences]);

  const updateMonitoringFilters = (updates) => {
    if (Object.prototype.hasOwnProperty.call(updates, 'center')) {
      setFilterCenter(updates.center);
    }
    setFilterPreferences((currentPreferences) => ({
      ...currentPreferences,
      [filterScope]: {
        ...DEFAULT_MONITORING_FILTERS,
        ...currentPreferences[filterScope],
        ...updates,
      },
    }));
  };

  useRegisterAdminRefresh(async () => {
    await Promise.all([
      refreshCenters(),
      refreshHouseholds(),
      refreshPlacements(),
      refreshLogs(),
    ]);
  });

  const eventHouseholds = useMemo(() => {
    const eventPlacements = selectedEvent?.status === 'Active'
      ? currentOperationPlacements
      : placements.filter((placement) => placement.event_id === selectedEvent?.id);
    const placedHouseholdIds = new Set(
      eventPlacements.map((placement) => placement.household_id).filter(Boolean)
    );
    const activePlacements = eventPlacements
      .map((placement) => {
        const household = households.find((item) => item.id === placement.household_id);
        if (!household || (
          selectedEvent?.status === 'Active' &&
          household.evacueeStatus !== 'Active'
        )) return null;
        const center = centers.find((item) => item.id === placement.center_id);
        return {
          ...household,
          center: center?.displayName || center?.name || household.center,
          eventPlacement: placement,
        };
      })
      .filter(Boolean);

    if (selectedEvent?.status !== 'Active') return activePlacements;

    const unplacedActiveHouseholds = legacyActiveHouseholds
      .filter((household) => !placedHouseholdIds.has(household.id))
      .map((household) => ({
        ...household,
        eventPlacement: {
          event_id: selectedEvent.id,
          center_id: household.centerId,
          room_id: household.roomId,
          status: 'Evacuated',
          check_in_at: household.createdAt,
          check_out_at: null,
        },
      }));

    return [...activePlacements, ...unplacedActiveHouseholds];
  }, [
    placements,
    currentOperationPlacements,
    selectedEvent,
    households,
    centers,
    legacyActiveHouseholds,
  ]);

  // Derive monitoring verification records combining live Supabase logs & registered households
  const monitoringRecords = useMemo(() => {
    if (!eventHouseholds.length) return [];

    return eventHouseholds.map((h, index) => {
      const placement = h.eventPlacement;
      const latestLog = logs?.find((log) => {
        if (log.householdId !== h.id || !log.createdAt) return false;
        const time = new Date(log.createdAt).getTime();
        const checkedInAt = placement.check_in_at ? new Date(placement.check_in_at).getTime() : 0;
        const checkedOutAt = placement.check_out_at ? new Date(placement.check_out_at).getTime() : Infinity;
        return time >= checkedInAt && time <= checkedOutAt;
      });

      const centerObj = centers.find((c) => c.displayName === h.center || isCenterMatch(h.center, c.displayName, centers));
      const code = centerObj
        ? centerObj.name.replace(/[^a-zA-Z]/g, '').slice(0, 4).toUpperCase()
        : 'EVAC';

      const allMembers = getMonitoringMembers(h);
      const totalCount = allMembers.length || 1;

      if (latestLog) {
        if (
          selectedEvent?.status === 'Active' &&
          isTerminalHouseholdStatus(latestLog.householdStatus)
        ) return null;

        return {
          id: latestLog.id || `LOG-${h.id}`,
          household: h,
          centerId: latestLog.centerId || h.centerId,
          code,
          reliefReceived: Boolean(h.stubIssued),
          center: latestLog.center || h.center || 'Unassigned Center',
          room: latestLog.room || h.room || 'Unassigned',
          barangay: h.barangay || 'Unassigned',
          purok: h.purok || 'Unassigned',
          householdHead: latestLog.headName || h.name,
          householdCode: latestLog.householdCode || h.code || `HH-${String(index + 1).padStart(3, '0')}`,
          stubCode: h.stubCode || h.householdCode || latestLog.householdCode || h.code || `HH-${String(index + 1).padStart(3, '0')}`,
          checked: `${latestLog.presentCount}/${latestLog.totalMembers}`,
          presentCount: latestLog.presentCount,
          totalCount: latestLog.totalMembers,
          absentCount: latestLog.absentCount,
          lateCount: latestLog.lateCount,
          checkedBy: latestLog.checkedBy || null,
          time: latestLog.createdAt
            ? new Date(latestLog.createdAt).toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                hour12: true,
              })
            : 'Today',
          status: latestLog.householdStatus || 'Present',
          remarks: latestLog.remarks,
          membersAttendance: latestLog.membersAttendance || [],
          rawLog: latestLog,
        };
      }

      // Default state when not yet inspected in latest round
      return {
        id: `HH-MON-${h.id || index + 1}`,
        household: h,
        centerId: h.centerId,
        code,
        reliefReceived: Boolean(h.stubIssued),
        center: h.center || 'Unassigned Center',
        room: h.room || 'Unassigned',
        barangay: h.barangay || 'Unassigned',
        purok: h.purok || 'Unassigned',
        householdHead: h.name,
        householdCode: h.code || `HH-${String(index + 1).padStart(3, '0')}`,
        stubCode: h.stubCode || h.householdCode || h.code || `HH-${String(index + 1).padStart(3, '0')}`,
        checked: `${totalCount}/${totalCount}`,
        presentCount: totalCount,
        totalCount,
        absentCount: 0,
        lateCount: 0,
        checkedBy: null,
        time: h.createdAt
          ? new Date(h.createdAt).toLocaleString('en-US', {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
              hour12: true,
            })
          : 'Registered',
        status: 'Present',
        remarks: null,
        membersAttendance: allMembers.map((member) => ({
          member_id: member.id,
          name: member.name,
          room_id: member.roomId || h.roomId || null,
          room_name: getCenterRoomName(centers, h.centerId, member.roomId || h.roomId) || h.room || 'Unassigned',
          status: 'Accounted For',
          check_in_time: null,
        })),
        rawLog: null,
      };
    }).filter(Boolean);
  }, [eventHouseholds, logs, centers, selectedEvent?.status]);

  const decampedOperationHouseholds = useMemo(() => {
    if (selectedEvent?.status !== 'Active' || !selectedEvent.id) return [];

    const operationStart = Date.parse(selectedEvent.declared_at || '');
    const eventPlacements = placements
      .filter((placement) => (
        placement.event_id === selectedEvent.id &&
        placement.household_id
      ))
      .sort((left, right) => (
        (Date.parse(right.check_in_at || '') || 0) -
        (Date.parse(left.check_in_at || '') || 0)
      ));
    const latestPlacementByHousehold = new Map();
    eventPlacements.forEach((placement) => {
      if (!latestPlacementByHousehold.has(placement.household_id)) {
        latestPlacementByHousehold.set(placement.household_id, placement);
      }
    });

    const householdById = new Map(households.map((household) => [household.id, household]));
    const candidateIds = new Set([
      ...latestPlacementByHousehold.keys(),
      ...legacyActiveHouseholds.map((household) => household.id),
    ]);
    if (Number.isFinite(operationStart)) {
      households.forEach((household) => {
        const createdAt = Date.parse(household.createdAt || '');
        if (
          household.evacueeStatus === 'Decamped' &&
          household.centerId &&
          Number.isFinite(createdAt) &&
          createdAt >= operationStart
        ) {
          candidateIds.add(household.id);
        }
      });
    }

    const latestLogByHousehold = new Map();
    [...(logs || [])]
      .sort((left, right) => Date.parse(right.createdAt || '') - Date.parse(left.createdAt || ''))
      .forEach((log) => {
        const createdAt = Date.parse(log.createdAt || '');
        if (
          !candidateIds.has(log.householdId) ||
          !Number.isFinite(operationStart) ||
          !Number.isFinite(createdAt) ||
          createdAt < operationStart ||
          latestLogByHousehold.has(log.householdId)
        ) return;
        latestLogByHousehold.set(log.householdId, log);
      });

    return [...candidateIds].flatMap((householdId) => {
      const household = householdById.get(householdId);
      const latestLog = latestLogByHousehold.get(householdId);
      if (
        !isTerminalHouseholdStatus(household?.evacueeStatus) &&
        !isTerminalHouseholdStatus(latestLog?.householdStatus)
      ) return [];

      const placement = latestPlacementByHousehold.get(householdId);
      const centerId = placement?.center_id || household?.centerId || latestLog?.centerId;
      const center = centers.find((item) => item.id === centerId);
      const roomId = placement?.room_id || household?.roomId || latestLog?.roomId;
      return [{
        id: householdId,
        center: center?.displayName || center?.name || latestLog?.center || household?.center || 'Unassigned Center',
        room: getCenterRoomName(centers, centerId, roomId) || latestLog?.room || household?.room || 'Unassigned',
        householdHead: latestLog?.headName || household?.name || 'Unknown household',
        checkedBy: latestLog?.checkedBy || '',
      }];
    });
  }, [
    selectedEvent,
    placements,
    households,
    legacyActiveHouseholds,
    logs,
    centers,
  ]);

  const filtered = useMemo(() => {
    return monitoringRecords.filter((m) => {
      const matchCenter =
        filterCenter === 'All Centers' ||
        m.center === filterCenter ||
        isCenterMatch(m.center, filterCenter, centers);

      const matchRoom =
        filterRoom === 'All Rooms' ||
        m.room === filterRoom ||
        m.room === `Room ${filterRoom}` ||
        `Room ${m.room}` === filterRoom;

      const matchStatus =
        filterStatus === 'All Status' ||
        (filterStatus === 'Present' && (m.status === 'Present' || m.status === 'Recorded' || m.status === 'Complete')) ||
        (filterStatus === 'For Follow-up' && (m.status === 'For Follow-up' || m.status === 'Pending')) ||
        (filterStatus === 'Transferred' && (m.status === 'Transferred' || m.status === 'Decamped')) ||
        (filterStatus === 'Absent' && m.status === 'Absent');

      const query = search.trim().toLowerCase();
      const matchSearch = !query || [
        m.householdHead,
        m.householdCode,
        m.center,
        m.room,
        m.checkedBy,
      ].some((value) => String(value || '').toLowerCase().includes(query));

      return matchSearch && matchCenter && matchRoom && matchStatus;
    }).sort((a, b) =>
      (a.householdHead || '').localeCompare(b.householdHead || '', undefined, { sensitivity: 'base', numeric: true })
    );
  }, [monitoringRecords, filterCenter, filterRoom, filterStatus, centers, search]);

  const stats = useMemo(() => {
    let totalIndividuals = 0;
    let presentCount = 0;
    let followupCount = 0;
    let transferredCount = 0;

    filtered.forEach((record) => {
      totalIndividuals += record.totalCount || 0;
      presentCount += record.presentCount || 0;
      if (record.status === 'For Follow-up' || record.status === 'Pending') followupCount++;
      if (record.status === 'Transferred') transferredCount++;
    });

    return {
      totalFamilies: filtered.length,
      totalIndividuals,
      presentCount,
      followupCount,
      transferredCount,
    };
  }, [filtered]);
  const decampedCount = useMemo(() => {
    if (filterStatus !== 'All Status' && filterStatus !== 'Transferred') return 0;
    const query = search.trim().toLowerCase();
    return decampedOperationHouseholds.filter((household) => {
      const matchCenter =
        filterCenter === 'All Centers' ||
        household.center === filterCenter ||
        isCenterMatch(household.center, filterCenter, centers);
      const matchRoom =
        filterRoom === 'All Rooms' ||
        household.room === filterRoom ||
        household.room === `Room ${filterRoom}` ||
        `Room ${household.room}` === filterRoom;
      const matchSearch = !query || [
        household.householdHead,
        household.center,
        household.room,
        household.checkedBy,
      ].some((value) => String(value || '').toLowerCase().includes(query));
      return matchCenter && matchRoom && matchSearch;
    }).length;
  }, [
    decampedOperationHouseholds,
    filterStatus,
    filterCenter,
    filterRoom,
    search,
    centers,
  ]);

  const totalPages = Math.ceil(filtered.length / pageSize) || 1;
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedMonitoring = filtered.slice(startIndex, startIndex + pageSize);

  const openRoundDetails = async (record) => {
    const requestId = ++selectedHouseholdDetailsRequest.current;
    setSelectedRecord(record);
    setSelectedHouseholdDetails(null);
    setSelectedHouseholdMembers(record.household?.members || []);
    setHouseholdDetailsError('');
    setIsLoadingHouseholdDetails(Boolean(record.household?.id));

    if (!record.household?.id) return;

    const [detailsResult, membersResult] = await Promise.allSettled([
      fetchHouseholdDetails(record.household.id, centers),
      fetchHouseholdMembers(record.household.id),
    ]);

    if (requestId !== selectedHouseholdDetailsRequest.current) return;

    const details = detailsResult.status === 'fulfilled' ? detailsResult.value : null;
    if (details) setSelectedHouseholdDetails(details);

    const members = membersResult.status === 'fulfilled' && membersResult.value.length
      ? membersResult.value
      : details?.members || record.household?.members || [];
    setSelectedHouseholdMembers(members);

    const loadErrors = [detailsResult, membersResult]
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason);
    if (loadErrors.length) {
      loadErrors.forEach((error) => console.error('Could not load household member details:', error));
      setHouseholdDetailsError(
        'Some household details could not be refreshed. Showing the member information that was available.'
      );
    }
    setIsLoadingHouseholdDetails(false);
  };

  const closeRoundDetails = () => {
    selectedHouseholdDetailsRequest.current += 1;
    setSelectedRecord(null);
    setSelectedHouseholdDetails(null);
    setSelectedHouseholdMembers([]);
    setIsLoadingHouseholdDetails(false);
    setHouseholdDetailsError('');
  };

  const getStatusBadge = (status) => {
    if (status === 'Present' || status === 'Complete') {
      return (
        <span className="vin-status-tag active">
          <CheckCircle2 size={13} style={{ marginRight: '4px' }} />
          Present
        </span>
      );
    }
    if (status === 'For Follow-up' || status === 'Pending') {
      return (
        <span className="vin-status-tag followup">
          <AlertTriangle size={13} style={{ marginRight: '4px' }} />
          For Follow-up
        </span>
      );
    }
    if (status === 'Transferred') {
      return (
        <span className="vin-status-tag transferred">
          <Building size={13} style={{ marginRight: '4px' }} />
          Transferred
        </span>
      );
    }
    if (status === 'Absent') {
      return (
        <span className="vin-status-tag absent">
          <XCircle size={13} style={{ marginRight: '4px' }} />
          Absent
        </span>
      );
    }
    return (
      <span className="vin-status-tag pending">
        <Clock size={13} style={{ marginRight: '4px' }} />
        {status}
      </span>
    );
  };

  const selectedHousehold = selectedRecord?.household
    ? {
        ...selectedRecord.household,
        ...(selectedHouseholdDetails?.id === selectedRecord.household.id ? selectedHouseholdDetails : {}),
      }
    : null;
  const householdDetailRows = selectedHousehold && selectedRecord
    ? getHouseholdDetailRows({
        ...selectedHousehold,
        name: selectedRecord.householdHead || selectedHousehold.name,
        center: selectedRecord.center || selectedHousehold.center,
        room: selectedRecord.room || selectedHousehold.room,
      })
    : [];
  const normalizeMemberName = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const loggedAttendance = Array.isArray(selectedRecord?.membersAttendance)
    ? selectedRecord.membersAttendance
    : [];
  const normalizedAttendance = loggedAttendance
    .map((member) => (
      typeof member === 'string'
        ? { name: member, status: 'Accounted For' }
        : member
    ))
    .filter((member) => member && member.name);
  const householdMembersForAttendance = getMonitoringMembers({
    id: selectedRecord?.household?.id,
    name: selectedRecord?.householdHead,
    members: selectedHouseholdMembers,
  });
  const attendanceById = new Map(
    normalizedAttendance
      .filter((member) => member.member_id)
      .map((member) => [member.member_id, member])
  );
  const legacyAttendanceByName = new Map();
  normalizedAttendance
    .filter((member) => !member.member_id)
    .forEach((member) => {
      const key = normalizeMemberName(member.name);
      const entries = legacyAttendanceByName.get(key) || [];
      entries.push(member);
      legacyAttendanceByName.set(key, entries);
    });
  const matchedAttendance = new Set();
  const attendanceEntries = householdMembersForAttendance.map((member) => {
    const legacyEntries = legacyAttendanceByName.get(normalizeMemberName(member.name)) || [];
    const loggedMember = (member.id && attendanceById.get(member.id)) ||
      legacyEntries.find((entry) => !matchedAttendance.has(entry));
    if (loggedMember) matchedAttendance.add(loggedMember);
    return {
      ...loggedMember,
      member_id: loggedMember?.member_id || member.id,
      room_id: loggedMember?.room_id || member.roomId || null,
      name: member.name,
      isHead: member.isHead,
      status: loggedMember?.status || 'Not Recorded',
    };
  });
  attendanceEntries.push(...normalizedAttendance.filter((member) => !matchedAttendance.has(member)));

  return (
    <div className="vin-feature-page">
      <header className="vin-feature-header">
        <div className="vin-feature-header-left">
          <span className="vin-feature-eyebrow">DAILY VERIFICATION & HEADCOUNT</span>
          <h1 className="vin-feature-title">Evacuee Monitoring</h1>
          <p className="vin-feature-desc">
            Track presence for {selectedEvent?.event_name || 'the selected operation'} across 2–3 hour inspection rounds.
          </p>
        </div>
      </header>

      {/* ── KPI Metric Summary Cards ── */}
      <div className="vin-admin-hh-stats">
        <div className="vin-admin-hh-stat-card">
          <div className="vin-admin-hh-stat-info">
            <span className="vin-admin-hh-stat-label">Total Families</span>
            <span className="vin-admin-hh-stat-value">{stats.totalFamilies}</span>
          </div>
          <div className="vin-admin-hh-stat-icon total">
            <House size={22} />
          </div>
        </div>

        <div className="vin-admin-hh-stat-card">
          <div className="vin-admin-hh-stat-info">
            <span className="vin-admin-hh-stat-label">Total Individuals</span>
            <span className="vin-admin-hh-stat-value">{stats.totalIndividuals}</span>
          </div>
          <div className="vin-admin-hh-stat-icon issued">
            <Users size={22} />
          </div>
        </div>

        <div className="vin-admin-hh-stat-card">
          <div className="vin-admin-hh-stat-info">
            <span className="vin-admin-hh-stat-label">Decamped</span>
            <span className="vin-admin-hh-stat-value" style={{ color: '#dc2626' }}>{decampedCount}</span>
          </div>
          <div className="vin-admin-hh-stat-icon pending">
            <AlertTriangle size={22} />
          </div>
        </div>

        <div className="vin-admin-hh-stat-card">
          <div className="vin-admin-hh-stat-info">
            <span className="vin-admin-hh-stat-label">Present / Accounted</span>
            <span className="vin-admin-hh-stat-value" style={{ color: '#6b21a8' }}>{stats.presentCount}</span>
          </div>
          <div className="vin-admin-hh-stat-icon present">
            <CheckCircle2 size={22} />
          </div>
        </div>

      </div>

      <div className="vin-feature-content-card" style={{ marginTop: 16 }}>
        <div className="vin-feature-toolbar">
          <AdminSearchInput
            placeholder="Search by family, center, or room..."
            value={search}
            onChange={(value) => {
              setSearch(value);
              setCurrentPage(1);
            }}
          />
          <AdminFilterBar
            hasActiveFilters={filterCenter !== 'All Centers' || filterRoom !== 'All Rooms' || filterStatus !== 'All Status'}
            onOpenFilters={() => setShowFilterModal(true)}
            activeChips={[
              filterCenter !== 'All Centers' && {
                key: 'center',
                label: 'Center',
                value: filterCenter,
                onRemove: () => {
                  updateMonitoringFilters({ center: 'All Centers' });
                  setCurrentPage(1);
                },
              },
              filterRoom !== 'All Rooms' && {
                key: 'room',
                label: 'Room',
                value: filterRoom,
                onRemove: () => {
                  updateMonitoringFilters({ room: 'All Rooms' });
                  setCurrentPage(1);
                },
              },
              filterStatus !== 'All Status' && {
                key: 'status',
                label: 'Status',
                value: filterStatus,
                onRemove: () => {
                  updateMonitoringFilters({ status: 'All Status' });
                  setCurrentPage(1);
                },
              },
            ]}
          >
            <button
              type="button"
              className="vin-admin-print-all-btn"
              onClick={() => setIsPrintModalOpen(true)}
              title="Print evacuee monitor log"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: 'linear-gradient(135deg, #7c3aed 0%, #6b21a8 100%)',
                color: '#ffffff',
                border: 'none',
                borderRadius: '10px',
                padding: '8px 16px',
                fontSize: '0.85rem',
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                boxShadow: '0 2px 6px rgba(107, 33, 168, 0.25)',
              }}
            >
              <Printer size={16} />
              <span>Print Monitor Log</span>
            </button>
          </AdminFilterBar>
        </div>

        <div
          className="vin-feature-table-wrap"
          role="region"
          aria-label="Evacuee monitoring records"
          tabIndex={0}
        >
        <table className="vin-feature-table">
          <thead>
            <tr>
              <th>EVACUATION CENTER</th>
              <th>ROOM / AREA</th>
              <th>FAMILY HEAD</th>
              <th>PEOPLE PRESENT</th>
              <th>RELIEF RECEIVED</th>
              <th>CHECKED BY</th>
              <th>TIME STAMP</th>
              <th>STATUS</th>
              <th style={{ textAlign: 'center' }}>ACTION</th>
            </tr>
          </thead>
          <tbody>
            {paginatedMonitoring.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '40px', color: '#94a3b8' }}>
                  No monitoring records match the current filter criteria.
                </td>
              </tr>
            ) : (
              paginatedMonitoring.map((item) => (
                <tr key={item.id}>
                  <td style={{ fontWeight: 600 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <Building size={15} color="#2563eb" />
                      {item.center}
                    </span>
                  </td>
                  <td style={{ fontWeight: 600, color: '#475569' }}>{item.room}</td>
                  <td>
                    <div>
                      <strong style={{ color: '#0f172a' }}>{item.householdHead}</strong>
                      <div style={{ fontSize: '.75rem', color: '#64748b' }}>{item.householdCode}</div>
                    </div>
                  </td>
                  <td style={{ fontWeight: 700, color: '#6b21a8' }}>
                    {item.checked} present
                  </td>
                  <td style={{ fontWeight: 700, color: item.reliefReceived ? '#15803d' : '#64748b' }}>
                    {item.reliefReceived ? 'Received' : 'Not Received'}
                  </td>
                  <td style={{ color: '#334155' }}>
                    {item.checkedBy || '—'}
                  </td>
                  <td>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <Clock size={15} color="#64748b" />
                      {item.time}
                    </span>
                  </td>
                  <td>
                    {getStatusBadge(item.status)}
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <button
                      type="button"
                      className="vin-btn-details"
                      onClick={() => openRoundDetails(item)}
                    >
                      <Eye size={13} />
                      <span>Details</span>
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        </div>
      </div>

      {/* Pagination Controls */}
      {filtered.length > 0 && (
        <div className="vin-admin-pagination" style={{ flexWrap: 'wrap', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <span className="vin-pagination-info">
              Showing <strong>{(startIndex + 1).toLocaleString()}</strong>–<strong>{Math.min(startIndex + pageSize, filtered.length).toLocaleString()}</strong> of <strong>{filtered.length.toLocaleString()}</strong> households
            </span>

            <div className="vin-page-size-selector">
              <span>Rows:</span>
              <select
                className="vin-page-size-select"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={150}>150</option>
                <option value={200}>200</option>
                <option value={250}>250</option>
              </select>
            </div>
          </div>

          <div className="vin-pagination-btns" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="vin-page-nav-icon-btn"
              disabled={currentPage === 1}
              onClick={() => setCurrentPage(1)}
              title="First Page"
              aria-label="First page"
            >
              <ChevronsLeft size={16} />
            </button>

            <button
              type="button"
              className="vin-page-nav-icon-btn"
              disabled={currentPage === 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              title="Previous Page"
              aria-label="Previous page"
            >
              <ChevronLeft size={16} />
            </button>

            <div className="vin-page-numbers">
              {getPaginationItems(currentPage, totalPages).map((item, idx) => {
                if (item === '...') {
                  return (
                    <span key={`dots-${idx}`} className="vin-page-ellipsis">
                      …
                    </span>
                  );
                }
                const pageNum = Number(item);
                return (
                  <button
                    key={pageNum}
                    type="button"
                    className={`vin-page-num-btn ${pageNum === currentPage ? 'active' : ''}`}
                    onClick={() => setCurrentPage(pageNum)}
                  >
                    {pageNum}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="vin-page-nav-icon-btn"
              disabled={currentPage === totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              title="Next Page"
              aria-label="Next page"
            >
              <ChevronRight size={16} />
            </button>

            <button
              type="button"
              className="vin-page-nav-icon-btn"
              disabled={currentPage === totalPages}
              onClick={() => setCurrentPage(totalPages)}
              title="Last Page"
              aria-label="Last page"
            >
              <ChevronsRight size={16} />
            </button>
          </div>
        </div>
      )}

      {/* ── Attendance Detail Modal ── */}
      {selectedRecord && (
        <div className="vin-admin-modal-overlay" onClick={closeRoundDetails}>
          <div
            className="vin-admin-modal-card"
            style={{ maxWidth: 700 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="vin-admin-modal-header">
              <div>
                <h3 className="vin-admin-modal-title">Verification Round Details</h3>
                <p style={{ margin: '2px 0 0', fontSize: '.82rem', color: '#64748b' }}>
                  {selectedRecord.center} • {selectedRecord.room}
                </p>
              </div>
              <button
                type="button"
                className="vin-admin-modal-close"
                onClick={closeRoundDetails}
              >
                <X size={18} />
              </button>
            </div>

            <div className="vin-monitoring-round-summary">
              <div style={{ padding: '14px 16px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                <span style={{ fontSize: '.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                  Attendance Summary
                </span>
                <div style={{ fontWeight: 800, color: '#0f172a' }}>{selectedRecord.checked} present</div>
                <div style={{ fontSize: '.78rem', color: '#64748b' }}>
                  Absent: {selectedRecord.absentCount || 0} · Late: {selectedRecord.lateCount || 0}
                </div>
              </div>

              <div style={{ padding: '14px 16px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                <span style={{ fontSize: '.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                  Household Status
                </span>
                <div style={{ marginTop: 2 }}>{getStatusBadge(selectedRecord.status)}</div>
              </div>

              <div style={{ padding: '14px 16px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                <span style={{ fontSize: '.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                  Checked By
                </span>
                <div style={{ fontWeight: 700, color: '#0f172a' }}>
                  {selectedRecord.checkedBy || 'Not recorded'}
                </div>
              </div>

              <div style={{ padding: '14px 16px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                <span style={{ fontSize: '.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                  Inspection Time
                </span>
                <div style={{ fontWeight: 700, color: '#0f172a' }}>{selectedRecord.time}</div>
              </div>
            </div>

            {selectedHousehold && (
              <section className="vin-household-review-section vin-monitoring-household-profile">
                <h4 className="vin-household-review-members-title">
                  Household Profile
                </h4>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                    <div className="vin-admin-hh-avatar-wrap" style={{ width: 44, height: 44, flexShrink: 0 }}>
                      <Users size={21} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ display: 'block', color: '#0f172a', overflowWrap: 'anywhere' }}>
                        {selectedRecord.householdHead}
                      </strong>
                      <span style={{ fontSize: '.8rem', color: '#64748b' }}>
                        Household Head · {selectedHousehold.familyCount || selectedRecord.totalCount} Members
                      </span>
                      <span style={{ display: 'block', fontSize: '.78rem', color: '#64748b' }}>
                        {selectedRecord.householdCode}
                      </span>
                    </div>
                  </div>
                  <span style={{
                    flexShrink: 0,
                    padding: '5px 10px',
                    borderRadius: 9999,
                    background: selectedRecord.reliefReceived ? '#f3e8ff' : '#f1f5f9',
                    color: selectedRecord.reliefReceived ? '#6b21a8' : '#64748b',
                    fontSize: '.75rem',
                    fontWeight: 700,
                  }}>
                    {selectedRecord.reliefReceived ? 'Relief Received' : 'No Relief Recorded'}
                  </span>
                </div>
                <HouseholdReviewDetails details={householdDetailRows} />
                {isLoadingHouseholdDetails && (
                  <p className="vin-household-review-empty" role="status">
                    Loading family member details…
                  </p>
                )}
                {householdDetailsError && (
                  <p className="vin-household-review-empty" role="alert">
                    {householdDetailsError}
                  </p>
                )}
              </section>
            )}

            <h4 className="vin-monitoring-attendance-title">
              Family Members & Attendance ({attendanceEntries.length})
            </h4>

            <div className="vin-household-review-members vin-monitoring-attendance-list">
              {attendanceEntries.length > 0 ? (
                attendanceEntries.map((m, idx) => {
                  const memName = typeof m === 'string' ? m : m.name;
                  const memStatus = typeof m === 'string' ? 'Accounted For' : (m.status || 'Accounted For');
                  const checkInTime = m.check_in_time;
                  const memberProfile = m.member_id
                    ? selectedHouseholdMembers.find((member) => (
                        typeof member !== 'string' && member.id === m.member_id
                      )) || selectedHouseholdMembers.find((member) => (
                        typeof member !== 'string' &&
                        normalizeMemberName(member.name) === normalizeMemberName(memName)
                      ))
                    : selectedHouseholdMembers.find((member) => (
                        typeof member !== 'string' &&
                        normalizeMemberName(member.name) === normalizeMemberName(memName)
                      ));
                  const roomId = m.room_id || memberProfile?.roomId || null;
                  const roomName = m.room_name ||
                    getCenterRoomName(
                      centers,
                      selectedRecord.centerId || selectedRecord.household?.centerId,
                      roomId
                    ) ||
                    (!roomId ? selectedRecord.room : null) ||
                    'Unassigned';
                  const personProfile = memberProfile && typeof memberProfile !== 'string'
                    ? memberProfile
                    : m.isHead
                      ? {
                          age: selectedHousehold?.age,
                          sex: selectedHousehold?.sex,
                          relationship: 'Head',
                          occupation: selectedHousehold?.headOccupation,
                          vulnerabilities: selectedHousehold?.vulnerabilities,
                          roomName,
                        }
                      : null;
                  const memberDetails = personProfile
                    ? getHouseholdPersonDetails({
                        ...personProfile,
                        roomName,
                      }, {
                        includeVulnerabilities: true,
                        includeHouseholdCharacteristics: true,
                        household: selectedHousehold,
                      })
                    : [];

                  let badgeColor = '#6b21a8';
                  let badgeBg = '#f3e8ff';
                  if (memStatus === 'Late') {
                    badgeColor = '#b45309';
                    badgeBg = '#fef3c7';
                  } else if (memStatus === 'Absent') {
                    badgeColor = '#b91c1c';
                    badgeBg = '#fee2e2';
                  } else if (memStatus === 'Not Recorded' || memStatus === 'Pending') {
                    badgeColor = '#64748b';
                    badgeBg = '#f1f5f9';
                  }

                  return (
                    <article className="vin-household-review-member" key={m.member_id || `${memName}-${idx}`}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ fontSize: '.88rem', color: '#0f172a' }}>{memName}</strong>
                          {m.isHead && (
                            <span style={{ marginLeft: 8, color: '#6b21a8', fontSize: '.72rem', fontWeight: 700 }}>
                              Head
                            </span>
                          )}
                          {memberDetails.length === 0 && (
                            <div style={{ fontSize: '.75rem', color: '#475569', marginTop: 2 }}>
                              Room: {roomName}
                            </div>
                          )}
                          {checkInTime && (
                            <div style={{ fontSize: '.75rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                              <Clock size={12} /> Checked in: {checkInTime}
                            </div>
                          )}
                        </div>
                        <span
                          style={{
                            flexShrink: 0,
                            fontSize: '.75rem',
                            fontWeight: 700,
                            padding: '3px 8px',
                            borderRadius: 9999,
                            backgroundColor: badgeBg,
                            color: badgeColor,
                          }}
                        >
                          {memStatus}
                        </span>
                      </div>
                      {memberDetails.length > 0 && (
                        <HouseholdReviewDetails details={memberDetails} />
                      )}
                    </article>
                  );
                })
              ) : (
                <div style={{ padding: 12, textAlign: 'center', color: '#64748b', fontSize: '.85rem' }}>
                  No member attendance breakdown recorded.
                </div>
              )}
            </div>

            {selectedRecord.remarks && (
              <div style={{ marginTop: 14, padding: '12px 16px', background: '#fef3c7', borderRadius: 10, fontSize: '.84rem', color: '#92400e', margin: '14px 24px 0' }}>
                <strong>Remarks:</strong> {selectedRecord.remarks}
              </div>
            )}

            <div style={{ marginTop: 0, padding: '16px 24px', borderTop: '1px solid #f1f5f9', textAlign: 'right' }}>
              <button
                type="button"
                className="vin-btn-secondary"
                onClick={closeRoundDetails}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Mobile-Style Filter Modal ── */}
      {showFilterModal && (
        <AdminFilterModal
          key={filterScope}
          isOpen={showFilterModal}
          title="Filter Evacuee Monitoring"
          statusOptions={STATUSES.map((s) => ({ id: s, label: s }))}
          statusValue={filterStatus}
          centerValue={filterCenter}
          defaultCenterValue={defaultFilterCenter}
          roomValue={filterRoom}
          centersList={centers}
          resultCount={filtered.length}
          onApply={({ status, center, room }) => {
            updateMonitoringFilters({ status, center, room });
            setCurrentPage(1);
          }}
          onClose={() => setShowFilterModal(false)}
        />
      )}

      {/* ── Print Monitor Log Modal ── */}
      <PrintMonitorLogModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        selectedEvent={selectedEvent}
        centers={centers}
        monitoringRecords={monitoringRecords}
        initialCenter={filterCenter !== 'All Centers' ? filterCenter : ''}
      />
    </div>
  );
}
