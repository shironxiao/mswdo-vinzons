import { useState, useMemo, useContext, useEffect, useRef } from 'react';
import {
  CheckCircle2, Clock, Building, ChevronLeft, ChevronRight,
  ChevronsLeft, ChevronsRight,
  AlertTriangle, House, Users, XCircle, Eye, Printer
} from 'lucide-react';
import './AdminFeatures.css';
import './AdminHousehold.css';
import {
  getCenterRoomName,
  useEvacuationCenters,
  isCenterMatch,
} from '../../lib/evacuationCenters.js';
import {
  getEventRoomPlacementsWithHouseholdFallback,
  useEventRoomPlacements,
  useHouseholds,
} from '../../lib/householdService.js';
import {
  fetchHouseholdMonitoringLogSummaries,
  fetchMonitoringLogDetails,
  useMonitoringLogs,
} from '../../lib/monitoringService.js';
import { AdminFilterModal, AdminFilterBar } from '../../components/AdminFilterModal.jsx';
import { PrintMonitorLogModal } from '../../components/PrintMonitorLogModal.jsx';
import { EventContext } from '../../context/eventContext.js';
import AdminSearchInput from '../../components/AdminSearchInput.jsx';
import { useAdminCenterFilter } from '../../hooks/useAdminCenterFilter.js';
import { useRegisterAdminRefresh } from '../../hooks/useRegisterAdminRefresh.js';
import { ADMIN_POLLING_INTERVAL_MS } from '../../lib/adminRefreshConfig.js';

const STATUSES = ['All Status', 'Present', 'For Follow-up', 'Transferred', 'Decamped', 'Returned Home', 'Absent', 'Not Monitored'];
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

function getLatestEventPlacements(placements, eventId) {
  const latestByHousehold = new Map();
  placements
    .filter((placement) => (
      placement.event_id === eventId &&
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

function getMonitoringRoom(centers, placement, household, latestLog) {
  const placementRoom = getCenterRoomName(
    centers,
    placement?.center_id || household?.centerId,
    placement?.room_id
  );
  const fallbackRoom = [latestLog?.room, household?.room].find((room) => (
    String(room || '').trim() &&
    String(room).trim().toLowerCase() !== 'unassigned'
  ));

  return placementRoom || fallbackRoom || 'Unassigned';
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

function getTerminalDisplayStatus(household, latestLog) {
  const storedStatus = String(household?.evacueeStatusRaw || '').trim().toLowerCase();
  const logStatus = String(latestLog?.householdStatus || '').trim().toLowerCase();
  const householdStatus = String(household?.evacueeStatus || '').trim().toLowerCase();
  const householdUpdatedAt = Date.parse(household?.updatedAt || '');
  const logCreatedAt = Date.parse(latestLog?.createdAt || '');

  if (storedStatus === 'returned home' || householdStatus === 'returned home') {
    return 'Returned Home';
  }
  if (
    isTerminalHouseholdStatus(logStatus) &&
    Number.isFinite(logCreatedAt) &&
    (!Number.isFinite(householdUpdatedAt) || logCreatedAt >= householdUpdatedAt)
  ) {
    return logStatus === 'returned home' ? 'Returned Home' : 'Decamped';
  }
  if (storedStatus === 'decamped' || householdStatus === 'decamped') return 'Decamped';
  if (isTerminalHouseholdStatus(logStatus)) {
    return logStatus === 'returned home' ? 'Returned Home' : 'Decamped';
  }
  return null;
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
          member?.is_household_head ||
          String(member?.relationship || member?.relationship_to_head || member?.relationshipToHead || '')
            .trim().toLowerCase() === 'head'
        ),
        roomId: typeof member === 'object' && member ? member.roomId || null : null,
      };
    })
    .filter(Boolean);

  const headName = String(household.name || '').trim();
  if (headName) {
    const normalizedHeadName = headName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const headMember = members.find((member) => member.isHead) ||
      members.find((member) => member.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') === normalizedHeadName);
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
  } = useAdminCenterFilter(centers, { defaultAll: true });
  const { households, refresh: refreshHouseholds } = useHouseholds(centers, {
    fetchAll: true,
    memberDataMode: 'count',
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const { placements, refresh: refreshPlacements } = useEventRoomPlacements(
    selectedEvent?.id,
    { pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS }
  );
  const operationPlacements = useMemo(
    () => getEventRoomPlacementsWithHouseholdFallback(
      placements,
      households,
      selectedEvent
    ),
    [placements, households, selectedEvent]
  );
  const currentOperationPlacements = useMemo(
    () => getLatestEventPlacements(operationPlacements, selectedEvent?.id),
    [operationPlacements, selectedEvent?.id]
  );
  const legacyActiveHouseholds = useMemo(
    () => selectedEvent?.status === 'Active'
      ? getLegacyActiveOperationHouseholds(households, selectedEvent)
      : [],
    [households, selectedEvent]
  );
  const eventCenterIds = useMemo(() => [...new Set([
    ...operationPlacements.map((placement) => placement.center_id),
    ...legacyActiveHouseholds.map((household) => household.centerId),
  ].filter(Boolean))].sort(), [
    operationPlacements,
    legacyActiveHouseholds,
  ]);
  const { logs, refresh: refreshLogs } = useMonitoringLogs(
    centers,
    null,
    eventCenterIds,
    { pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS, includeDetails: false }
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
  const [householdLogSummaries, setHouseholdLogSummaries] = useState([]);
  const [loadingHouseholdLogs, setLoadingHouseholdLogs] = useState(false);
  const [householdLogsError, setHouseholdLogsError] = useState('');
  const [selectedLogDetails, setSelectedLogDetails] = useState(null);
  const [loadingLogDetails, setLoadingLogDetails] = useState(false);
  const [logDetailsError, setLogDetailsError] = useState('');
  const householdLogsRequestId = useRef(0);
  const logDetailsRequestId = useRef(0);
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
  const [pageSize, setPageSize] = useState(5);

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
    const eventPlacements = currentOperationPlacements;
    const placedHouseholdIds = new Set(
      eventPlacements.map((placement) => placement.household_id).filter(Boolean)
    );
    const placedHouseholds = eventPlacements
      .map((placement) => {
        const household = households.find((item) => item.id === placement.household_id);
        if (!household) return null;
        const center = centers.find((item) => item.id === placement.center_id);
        return {
          ...household,
          center: center?.displayName || center?.name || household.center,
          eventPlacement: placement,
        };
      })
      .filter(Boolean);

    if (selectedEvent?.status !== 'Active') return placedHouseholds;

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

    return [...placedHouseholds, ...unplacedActiveHouseholds];
  }, [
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
        return time >= checkedInAt && (
          time <= checkedOutAt || isTerminalHouseholdStatus(log.householdStatus)
        );
      });

      const centerObj = centers.find((c) => c.displayName === h.center || isCenterMatch(h.center, c.displayName, centers));
      const code = centerObj
        ? centerObj.name.replace(/[^a-zA-Z]/g, '').slice(0, 4).toUpperCase()
        : 'EVAC';

      const allMembers = getMonitoringMembers(h);
      const totalCount = Number(h.familyCount) || allMembers.length || 1;
      const terminalStatus = getTerminalDisplayStatus(h, latestLog);
      const room = getMonitoringRoom(centers, placement, h, latestLog);

      if (latestLog) {
        return {
          id: latestLog.id || `LOG-${h.id}`,
          household: h,
          centerId: latestLog.centerId || h.centerId,
          code,
          reliefReceived: Boolean(h.stubIssued),
          center: latestLog.center || h.center || 'Unassigned Center',
          room,
          barangay: h.barangay || 'Unassigned',
          purok: h.purok || 'Unassigned',
          householdHead: latestLog.headName || h.name,
          householdCode: latestLog.householdCode || h.code || `HH-${String(index + 1).padStart(3, '0')}`,
          stubCode: h.stubCode || h.householdCode || latestLog.householdCode || h.code || `HH-${String(index + 1).padStart(3, '0')}`,
          sortTimestamp: latestLog.createdAt || placement.check_in_at || h.createdAt,
          checked: `${latestLog.presentCount}/${latestLog.totalMembers}`,
          presentCount: latestLog.presentCount,
          totalCount: latestLog.totalMembers,
          absentCount: latestLog.absentCount,
          lateCount: latestLog.lateCount,
          checkedBy: latestLog.checkedBy || null,
          monitoringInterval: latestLog.monitoringInterval || 'Not recorded',
          time: latestLog.createdAt
            ? new Date(latestLog.createdAt).toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                hour12: true,
              })
            : 'Today',
          status: terminalStatus || latestLog.householdStatus || 'Present',
          remarks: latestLog.remarks,
          membersAttendance: latestLog.membersAttendance || [],
          rawLog: latestLog,
        };
      }

      // Keep active households visible without implying that they were checked.
      return {
        id: `HH-MON-${h.id || index + 1}`,
        household: h,
        centerId: h.centerId,
        code,
        reliefReceived: Boolean(h.stubIssued),
        center: h.center || 'Unassigned Center',
        room,
        barangay: h.barangay || 'Unassigned',
        purok: h.purok || 'Unassigned',
        householdHead: h.name,
        householdCode: h.code || `HH-${String(index + 1).padStart(3, '0')}`,
        stubCode: h.stubCode || h.householdCode || h.code || `HH-${String(index + 1).padStart(3, '0')}`,
        sortTimestamp: placement.check_in_at || h.createdAt,
        checked: null,
        presentCount: 0,
        totalCount,
        absentCount: 0,
        lateCount: 0,
        checkedBy: null,
        monitoringInterval: null,
        time: 'Not monitored',
        status: terminalStatus || 'Not Monitored',
        remarks: null,
        membersAttendance: [],
        rawLog: null,
      };
    }).filter(Boolean);
  }, [eventHouseholds, logs, centers]);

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
          ['Decamped', 'Returned Home'].includes(household.evacueeStatus) &&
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
        status: getTerminalDisplayStatus(household, latestLog) || 'Decamped',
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
        (filterStatus === 'Transferred' && m.status === 'Transferred') ||
        (filterStatus === 'Decamped' && m.status === 'Decamped') ||
        (filterStatus === 'Returned Home' && String(m.status).trim().toLowerCase() === 'returned home') ||
        (filterStatus === 'Absent' && m.status === 'Absent') ||
        (filterStatus === 'Not Monitored' && m.status === 'Not Monitored');

      const query = search.trim().toLowerCase();
      const matchSearch = !query || [
        m.householdHead,
        m.householdCode,
        m.center,
        m.room,
        m.checkedBy,
      ].some((value) => String(value || '').toLowerCase().includes(query));

      return matchSearch && matchCenter && matchRoom && matchStatus;
    }).sort((a, b) => (
      (Date.parse(b.sortTimestamp || '') || 0) -
      (Date.parse(a.sortTimestamp || '') || 0)
    ));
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
    if (!['All Status', 'Decamped'].includes(filterStatus)) return 0;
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
      return household.status === 'Decamped' && matchCenter && matchRoom && matchSearch;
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
    const requestId = ++householdLogsRequestId.current;
    logDetailsRequestId.current += 1;
    setSelectedRecord(record);
    setHouseholdLogSummaries([]);
    setLoadingHouseholdLogs(true);
    setHouseholdLogsError('');
    setSelectedLogDetails(null);
    setLoadingLogDetails(false);
    setLogDetailsError('');

    try {
      const placement = record.household?.eventPlacement;
      const summaries = await fetchHouseholdMonitoringLogSummaries(
        record.household?.id,
        {
          startAt: placement?.check_in_at || null,
          centersList: centers,
        }
      );
      if (requestId === householdLogsRequestId.current) {
        setHouseholdLogSummaries(summaries);
      }
    } catch (error) {
      if (requestId === householdLogsRequestId.current) {
        console.error('Could not load household monitoring log summaries:', error);
        setHouseholdLogsError(error.message || 'Could not load this household’s monitoring logs.');
      }
    } finally {
      if (requestId === householdLogsRequestId.current) {
        setLoadingHouseholdLogs(false);
      }
    }
  };

  const openMonitoringLogDetails = async (log) => {
    const requestId = ++logDetailsRequestId.current;
    setSelectedLogDetails(log);
    setLoadingLogDetails(true);
    setLogDetailsError('');

    try {
      const details = await fetchMonitoringLogDetails(log.id, centers);
      if (requestId === logDetailsRequestId.current) {
        setSelectedLogDetails(details);
      }
    } catch (error) {
      if (requestId === logDetailsRequestId.current) {
        console.error('Could not load monitoring log details:', error);
        setLogDetailsError(error.message || 'Could not load this monitoring log.');
      }
    } finally {
      if (requestId === logDetailsRequestId.current) {
        setLoadingLogDetails(false);
      }
    }
  };

  const returnToHouseholdLogs = () => {
    logDetailsRequestId.current += 1;
    setSelectedLogDetails(null);
    setLoadingLogDetails(false);
    setLogDetailsError('');
  };

  const closeRoundDetails = () => {
    householdLogsRequestId.current += 1;
    logDetailsRequestId.current += 1;
    setSelectedRecord(null);
    setHouseholdLogSummaries([]);
    setLoadingHouseholdLogs(false);
    setHouseholdLogsError('');
    setSelectedLogDetails(null);
    setLoadingLogDetails(false);
    setLogDetailsError('');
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
    if (status === 'Decamped') {
      return (
        <span className="vin-status-tag absent">
          <AlertTriangle size={13} style={{ marginRight: '4px' }} />
          Decamped
        </span>
      );
    }
    if (String(status || '').trim().toLowerCase() === 'returned home') {
      return (
        <span className="vin-status-tag transferred">
          <House size={13} style={{ marginRight: '4px' }} />
          Returned Home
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

  const loggedMemberAttendance = Array.isArray(selectedLogDetails?.membersAttendance)
    ? selectedLogDetails.membersAttendance
        .map((member) => (
          typeof member === 'string'
            ? { name: member, status: 'Not Recorded' }
            : member
        ))
        .filter((member) => member && member.name)
    : [];
  const householdMembersForAttendance = getMonitoringMembers(selectedRecord?.household || {});
  const normalizeMemberName = (name) => String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
  const loggedAttendanceById = new Map(
    loggedMemberAttendance
      .filter((member) => member.member_id)
      .map((member) => [member.member_id, member])
  );
  const attendanceByName = new Map();
  loggedMemberAttendance.forEach((member) => {
    const key = normalizeMemberName(member.name);
    if (!key) return;
    const entries = attendanceByName.get(key) || [];
    entries.push(member);
    attendanceByName.set(key, entries);
  });
  const matchedAttendance = new Set();
  const memberAttendanceEntries = householdMembersForAttendance.map((member) => {
    const nameMatches = attendanceByName.get(normalizeMemberName(member.name)) || [];
    const loggedMember = (member.id && loggedAttendanceById.get(member.id)) ||
      nameMatches.find((entry) => !matchedAttendance.has(entry));
    if (loggedMember) matchedAttendance.add(loggedMember);

    const roomId = loggedMember?.room_id || member.roomId || selectedRecord?.household?.roomId || null;
    return {
      ...loggedMember,
      member_id: loggedMember?.member_id || member.id || member.key,
      name: member.name,
      room_id: roomId,
      room_name: loggedMember?.room_name ||
        getCenterRoomName(
          centers,
          selectedLogDetails?.centerId || selectedRecord?.household?.centerId,
          roomId
        ) ||
        (!roomId ? selectedLogDetails?.room || selectedRecord?.room : null) ||
        'Unassigned',
      status: loggedMember?.status || 'Not Recorded',
      check_in_time: loggedMember?.check_in_time || null,
    };
  });
  memberAttendanceEntries.push(
    ...loggedMemberAttendance
      .filter((member) => !matchedAttendance.has(member))
      .map((member) => ({
        ...member,
        room_name: member.room_name ||
          getCenterRoomName(centers, selectedLogDetails?.centerId, member.room_id) ||
          (!member.room_id ? selectedLogDetails?.room || selectedRecord?.room : null) ||
          'Unassigned',
        status: member.status || 'Not Recorded',
      }))
  );

  return (
    <div className="vin-feature-page">
      <header className="vin-feature-header">
        <div className="vin-feature-header-left">
          <span className="vin-feature-eyebrow">DAILY VERIFICATION & HEADCOUNT</span>
          <h1 className="vin-feature-title">Evacuee Monitoring</h1>
          <p className="vin-feature-desc">
            Track presence for {selectedEvent?.event_name || 'the selected operation'}.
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
                <tr
                  key={item.id}
                  className="vin-monitoring-clickable-row"
                  tabIndex={0}
                  aria-label={`Open monitoring log details for ${item.householdHead}`}
                  onClick={() => openRoundDetails(item)}
                  onKeyDown={(event) => {
                    if (
                      event.target === event.currentTarget &&
                      (event.key === 'Enter' || event.key === ' ')
                    ) {
                      event.preventDefault();
                      openRoundDetails(item);
                    }
                  }}
                >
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
                    </div>
                  </td>
                  <td style={{ fontWeight: 700, color: '#6b21a8' }}>
                    {item.rawLog ? `${item.checked} present` : 'Not monitored'}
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
                      onClick={(event) => {
                        event.stopPropagation();
                        openRoundDetails(item);
                      }}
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
                <option value={5}>5</option>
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

      {/* ── Household Monitoring Logs Modal ── */}
      {selectedRecord && (
        <div className="vin-admin-modal-overlay" onClick={closeRoundDetails}>
          <div
            className="vin-admin-modal-card"
            style={{ maxWidth: 700 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="vin-admin-modal-header">
              <div>
                <h3 className="vin-admin-modal-title">
                  {selectedLogDetails ? 'Monitoring Log Details' : 'Monitoring Logs'}
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: '.82rem', color: '#64748b' }}>
                  {selectedRecord.householdHead} · {selectedRecord.center} • {selectedRecord.room}
                </p>
              </div>
            </div>

            {!selectedLogDetails ? (
              <section
                aria-busy={loadingHouseholdLogs}
                style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                {loadingHouseholdLogs && (
                  <p role="status" style={{ margin: 0, padding: 12, color: '#64748b', fontSize: '.86rem' }}>
                    Loading monitoring logs…
                  </p>
                )}
                {householdLogsError && (
                  <div role="alert" style={{ padding: 12, color: '#b91c1c', background: '#fef2f2', borderRadius: 10 }}>
                    <p style={{ margin: '0 0 8px' }}>{householdLogsError}</p>
                    <button type="button" className="vin-btn-secondary" onClick={() => openRoundDetails(selectedRecord)}>
                      Retry
                    </button>
                  </div>
                )}
                {!loadingHouseholdLogs && !householdLogsError && householdLogSummaries.length === 0 && (
                  <p role="status" style={{ margin: 0, padding: 12, color: '#64748b', fontSize: '.86rem' }}>
                    No monitoring logs were recorded for this household during this placement.
                  </p>
                )}
                {householdLogSummaries.map((log) => (
                  <button
                    key={log.id}
                    type="button"
                    onClick={() => openMonitoringLogDetails(log)}
                    aria-label={`View details for monitoring log at ${log.createdAt ? new Date(log.createdAt).toLocaleString() : 'unknown time'}`}
                    style={{
                      width: '100%',
                      minHeight: 56,
                      padding: '10px 12px',
                      background: '#ffffff',
                      border: '1px solid #e2e8f0',
                      borderRadius: 10,
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ color: '#0f172a', fontSize: '.86rem' }}>
                        {log.createdAt
                          ? new Date(log.createdAt).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                            hour12: true,
                          })
                          : 'Recorded'}
                      </strong>
                      <span style={{
                        flexShrink: 0,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: ['Present', 'Complete', 'Recorded'].includes(log.householdStatus) ? '#f0fdf4' : '#fef3c7',
                        border: `1px solid ${['Present', 'Complete', 'Recorded'].includes(log.householdStatus) ? '#bbf7d0' : '#fde68a'}`,
                        color: ['Present', 'Complete', 'Recorded'].includes(log.householdStatus) ? '#15803d' : '#92400e',
                        fontSize: '.72rem',
                        fontWeight: 700,
                      }}>
                        {log.householdStatus || 'Not Recorded'}
                      </span>
                    </span>
                    <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, color: '#64748b', fontSize: '.78rem' }}>
                      <span>{log.presentCount}/{log.totalMembers} present • Tap to view details</span>
                      <ChevronRight size={15} aria-hidden="true" />
                    </span>
                  </button>
                ))}
              </section>
            ) : (
              <>
                <section style={{ padding: '16px 20px 0' }}>
                  <button
                    type="button"
                    className="vin-btn-secondary"
                    onClick={returnToHouseholdLogs}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 40 }}
                  >
                    <ChevronLeft size={16} /> Back to logs
                  </button>
                  <div className="vin-monitoring-round-summary" style={{ marginTop: 12 }}>
                    <div style={{ padding: '14px 16px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                      <span style={{ fontSize: '.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                        Attendance Summary
                      </span>
                      <div style={{ fontWeight: 800, color: '#0f172a' }}>
                        {selectedLogDetails.presentCount}/{selectedLogDetails.totalMembers} present
                      </div>
                      <div style={{ fontSize: '.78rem', color: '#64748b' }}>
                        Absent: {selectedLogDetails.absentCount || 0} · Late: {selectedLogDetails.lateCount || 0}
                      </div>
                    </div>
                    <div style={{ padding: '14px 16px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                      <span style={{ fontSize: '.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                        Household Status
                      </span>
                      <div style={{ marginTop: 2 }}>{getStatusBadge(selectedLogDetails.householdStatus)}</div>
                    </div>
                    <div style={{ padding: '14px 16px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                      <span style={{ fontSize: '.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                        Checked By
                      </span>
                      <div style={{ fontWeight: 700, color: '#0f172a' }}>
                        {selectedLogDetails.checkedBy || 'Not recorded'}
                      </div>
                    </div>
                    <div style={{ padding: '14px 16px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                      <span style={{ fontSize: '.72rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                        Inspection Time
                      </span>
                      <div style={{ fontWeight: 700, color: '#0f172a' }}>
                        {selectedLogDetails.createdAt
                          ? new Date(selectedLogDetails.createdAt).toLocaleString()
                          : 'Not recorded'}
                      </div>
                    </div>
                  </div>
                </section>

                <section aria-busy={loadingLogDetails} style={{ padding: '18px 24px' }}>
                  {loadingLogDetails ? (
                    <p role="status" style={{ margin: 0, color: '#64748b', fontSize: '.88rem' }}>
                      Loading member attendance details…
                    </p>
                  ) : logDetailsError ? (
                    <div role="alert" style={{ color: '#b91c1c', fontSize: '.88rem' }}>
                      <p style={{ margin: '0 0 8px' }}>{logDetailsError}</p>
                      <button type="button" className="vin-btn-secondary" onClick={() => openMonitoringLogDetails(selectedLogDetails)}>
                        Retry
                      </button>
                    </div>
                  ) : (
                    <>
                      <h4 style={{
                        margin: '0 0 8px',
                        color: '#64748b',
                        fontSize: '.72rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                      }}>
                        Member Attendance Breakdown
                      </h4>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {memberAttendanceEntries.length > 0 ? (
                          memberAttendanceEntries.map((member, index) => {
                            const memberStatus = member.status || 'Not Recorded';
                            const normalizedStatus = memberStatus.toLowerCase();
                            const roomName = member.room_name ||
                              getCenterRoomName(centers, selectedLogDetails.centerId, member.room_id) ||
                              (!member.room_id ? selectedLogDetails.room : null) ||
                              'Unassigned';
                            const badgeColors = normalizedStatus === 'absent'
                              ? { backgroundColor: '#fef2f2', color: '#dc2626' }
                              : normalizedStatus === 'late'
                                ? { backgroundColor: '#fef3c7', color: '#d97706' }
                                : ['decamped', 'returned home', 'not recorded', 'pending'].includes(normalizedStatus)
                                  ? { backgroundColor: '#f1f5f9', color: '#475569' }
                                  : { backgroundColor: '#f3e8ff', color: '#6b21a8' };
                            const statusLabel = normalizedStatus === 'accounted for' ? 'Present' : memberStatus;

                            return (
                              <div
                                key={member.member_id || `${member.name}-${index}`}
                                style={{
                                  padding: '10px 12px',
                                  borderRadius: 10,
                                  backgroundColor: '#fff',
                                  border: '1px solid #e2e8f0',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 12,
                                }}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontWeight: 700, fontSize: '.88rem', color: '#0f172a', overflowWrap: 'anywhere' }}>
                                    {member.name}
                                  </div>
                                  <div style={{ fontSize: '.75rem', color: '#475569', marginTop: 2 }}>
                                    Room: {roomName}
                                  </div>
                                  <div style={{ fontSize: '.75rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                                    <Clock size={12} />
                                    <span>{member.check_in_time || 'Time not recorded'}</span>
                                  </div>
                                </div>
                                <span style={{
                                  flexShrink: 0,
                                  fontSize: '.75rem',
                                  fontWeight: 700,
                                  padding: '3px 8px',
                                  borderRadius: 6,
                                  ...badgeColors,
                                }}>
                                  {statusLabel}
                                </span>
                              </div>
                            );
                          })
                        ) : (
                          <div style={{ padding: 10, color: '#64748b', fontSize: '.84rem' }}>
                            No individual member breakdown recorded for this monitoring log.
                          </div>
                        )}
                      </div>
                      <div style={{ marginTop: 12, padding: '12px 14px', background: '#f8fafc', borderRadius: 10 }}>
                        <div style={{ color: '#64748b', fontSize: '.72rem', textTransform: 'uppercase', fontWeight: 700 }}>
                          Remarks
                        </div>
                        <div style={{ marginTop: 4, color: selectedLogDetails.remarks ? '#334155' : '#64748b', fontSize: '.88rem' }}>
                          {selectedLogDetails.remarks || 'No remarks recorded.'}
                        </div>
                      </div>
                    </>
                  )}
                </section>
              </>
            )}

            <div style={{ padding: '0 20px 16px', textAlign: 'right' }}>
              <button type="button" className="vin-btn-secondary" onClick={closeRoundDetails}>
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
