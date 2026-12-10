import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Home,
  Building,
  Ticket,
  Activity,
  ChevronRight,
  MapPin,
  RefreshCw,
  Layers,
  Users,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useMobileCenter } from '../../context/MobileCenterContext.jsx';
import { supabase } from '../../lib/supabase.js';
import { db, isOnline } from '../../lib/offlineDb.js';
import { useMobilePullToRefresh } from '../../hooks/useMobilePullToRefresh.js';
import './MobileCommon.css';

// Number of activities shown initially and per "See More" click
const PAGE_SIZE = 5;
// How many rows we pull per source per fetch
const FETCH_BATCH = 30;

function formatActivityTime(timestamp) {
  const elapsedMinutes = Math.floor((Date.now() - new Date(timestamp).getTime()) / 60000);
  if (!Number.isFinite(elapsedMinutes)) return 'Recently';
  if (elapsedMinutes < 1) return 'Just now';
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours}h ago`;
  return `${Math.floor(elapsedHours / 24)}d ago`;
}

function getCenterAndRoom(row, centers) {
  const center = centers.find((item) => item.id === row.center_id);
  return {
    center: center?.displayName || center?.name || row.center?.name || 'Unassigned Center',
    room: row.room?.room_name || 'Room not assigned',
  };
}

function isCurrentEvacueeHousehold(household) {
  const status = String(
    household?.evacueeStatusRaw || household?.evacueeStatus || household?.status || ''
  ).trim().toLowerCase();
  return ['active', 'present', 'for follow-up', 'transferred'].includes(status);
}

async function loadOfflineDashboardActivities(centerId, centers) {
  const [households, monitoringEntries, reliefStubs] = await Promise.all([
    db.households.where('centerId').equals(centerId).toArray(),
    db.monitoring_logs.where('centerId').equals(centerId).toArray().catch(() => []),
    db.relief_goods_stubs.toArray().catch(() => []),
  ]);
  const householdsById = new Map(households.map((household) => [String(household.id), household]));
  const center = centers.find((item) => item.id === centerId);
  const centerName = center?.displayName || center?.name || 'Assigned Center';
  const getRoomName = (roomId, fallback = '') =>
    center?.rooms?.find((room) => room.id === roomId || room.dbId === roomId)?.name || fallback || 'Room not assigned';
  const activities = [];

  households.forEach((household) => {
    const status = String(household.evacueeStatusRaw || household.evacueeStatus || '').trim().toLowerCase();
    const isReturnedHome = status === 'returned home';
    const isDecamped = status === 'decamped';
    const isAssigned = Boolean(household.roomId && household.room && household.room !== 'Unassigned') && !isReturnedHome && !isDecamped;
    const timestamp = household.updatedAt || household.createdAt;
    if (!timestamp) return;
    activities.push({
      id: `offline-household-${household.id}-${timestamp}`,
      path: '/mobile/households',
      type: isReturnedHome ? 'Returned Home' : isDecamped ? 'Decamped from Center' : isAssigned ? 'Assigned to Center' : 'Household Registered',
      title: `${household.headName || household.name || 'Household'} Family`,
      sub: isAssigned
        ? `${household.room} • ${household.center || centerName}`
        : `${household.purok || ''}${household.purok && household.barangay ? ', ' : ''}${household.barangay || ''}`,
      timestamp,
      badge: isReturnedHome ? 'Returned Home' : isDecamped ? 'Decamped' : household.stubIssued ? 'Stub Issued' : isAssigned ? 'Assigned' : 'Updated',
      badgeVariant: isReturnedHome || isAssigned ? 'mint' : isDecamped ? 'blue' : household.stubIssued ? 'green' : 'purple',
      icon: isDecamped ? MapPin : Home,
      iconColor: isReturnedHome ? '#16a34a' : isDecamped ? '#0284c7' : '#7c3aed',
      iconBgClass: isReturnedHome ? 'green' : isDecamped ? 'blue' : isAssigned ? 'mint' : 'purple',
    });
  });

  monitoringEntries.forEach((entry) => {
    const log = entry.raw || entry;
    const householdId = entry.householdId || log.householdId || log.household_id;
    const household = householdsById.get(String(householdId));
    const status = log.householdStatus || log.household_status || 'Recorded';
    const isReturnedHome = String(status).trim().toLowerCase() === 'returned home';
    const presentCount = Number(log.presentCount ?? log.present_count) || 0;
    const totalMembers = Number(log.totalMembers ?? log.total_members) || 0;
    const timestamp = entry.createdAt || log.createdAt || log.created_at;
    if (!timestamp) return;
    activities.push({
      id: `offline-monitoring-${entry.id}`,
      path: '/mobile/monitor',
      type: isReturnedHome ? 'Returned Home' : 'Attendance Check',
      title: `${household?.headName || household?.name || log.household?.head_name || 'Household'} Family`,
      sub: isReturnedHome
        ? `${centerName} • Returned Home • ${getRoomName(entry.roomId || log.room_id, household?.room)}`
        : `${centerName} • ${presentCount}/${totalMembers} Present • ${getRoomName(entry.roomId || log.room_id, household?.room)}`,
      timestamp,
      badge: status,
      badgeVariant: isReturnedHome ? 'mint' : 'blue',
      icon: isReturnedHome ? Home : Activity,
      iconColor: isReturnedHome ? '#16a34a' : '#0284c7',
      iconBgClass: isReturnedHome ? 'green' : 'blue',
    });
  });

  reliefStubs
    .filter((stub) => stub.stub_issued && householdsById.has(String(stub.household_id)))
    .forEach((stub) => {
      const household = householdsById.get(String(stub.household_id));
      const timestamp = stub.stub_issued_at || stub.created_at;
      if (!timestamp) return;
      activities.push({
        id: `offline-relief-${stub.id}`,
        path: '/mobile/households',
        type: 'Relief Stub Issued',
        title: `${household.headName || household.name || 'Household'} • ${stub.stub_code || 'Relief Stub'}`,
        sub: `${household.room && household.room !== 'Unassigned' ? household.room : getRoomName(household.roomId)} • ${household.center || centerName}`,
        timestamp,
        badge: 'Issued',
        badgeVariant: 'green',
        icon: Ticket,
        iconColor: '#7c3aed',
        iconBgClass: 'green',
      });
    });

  return activities.sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp));
}

export default function MobileDashboard() {
  const navigate = useNavigate();
  const {
    centers,
    assignedCenter,
    assignedCenterId,
    assignedCenterObj,
    hasSelectedCenter,
    openCenterPicker,
  } = useMobileCenter();

  // If no center has been selected yet, route to the center selection panel
  useEffect(() => {
    if (!hasSelectedCenter) {
      navigate('/mobile/select-center', { replace: true });
    }
  }, [hasSelectedCenter, navigate]);

  const [activityState, setActivityState] = useState({
    scopeKey: null,
    activities: [],
    loading: true,
    error: false,
  });
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const activityRequestSequence = useRef(0);
  const metricsRequestSequence = useRef(0);

  // Fast, lightweight counts queried directly via Supabase HEAD requests
  const [metrics, setMetrics] = useState({
    householdsCount: 0,
    stubsCount: 0,
    monitoringCount: 0,
    loading: true,
  });

  const activeCenterId = assignedCenterObj?.id || assignedCenterId || null;
  const activityScopeKey = activeCenterId || `unresolved:${assignedCenter || 'none'}`;
  const recentActivities = activityState.scopeKey === activityScopeKey ? activityState.activities : [];
  const activityLoading = activityState.scopeKey === activityScopeKey ? activityState.loading : true;
  const activityError = activityState.scopeKey === activityScopeKey ? activityState.error : false;

  // Load lightweight exact HEAD counts scoped to the assigned center, with Dexie fallback
  const loadScopedMetrics = useCallback(async () => {
    const requestId = ++metricsRequestSequence.current;
    setMetrics((previous) => ({ ...previous, loading: true }));
    if (!activeCenterId) {
      setMetrics({
        householdsCount: 0,
        stubsCount: 0,
        monitoringCount: 0,
        loading: false,
      });
      return;
    }

    // If offline, directly read from local Dexie database
    if (!isOnline()) {
      try {
        const centerHouseholds = await db.households.where('centerId').equals(activeCenterId).toArray();
        const hhLocal = centerHouseholds.filter(isCurrentEvacueeHousehold).length;
        const stubsLocal = await db.households.where('centerId').equals(activeCenterId).filter((household) => Boolean(household.stubIssued)).count();
        const monLocal = await db.monitoring_logs.where('centerId').equals(activeCenterId).count();
        if (requestId !== metricsRequestSequence.current) return;
        setMetrics({
          householdsCount: hhLocal,
          stubsCount: stubsLocal,
          monitoringCount: monLocal,
          loading: false,
        });
        return;
      } catch (e) {
        console.warn('Dexie offline metrics error:', e);
      }
    }

    try {
      let householdsQuery = supabase.from('households').select('id', { count: 'exact', head: true });
      let stubsQuery = supabase.from('households').select('id', { count: 'exact', head: true }).eq('stub_issued', true);
      let monQuery = supabase.from('monitoring_logs').select('id', { count: 'exact', head: true });

      householdsQuery = householdsQuery
        .eq('center_id', activeCenterId)
        .in('evacuee_status', ['Active', 'Present', 'For Follow-up', 'Transferred']);
      stubsQuery = stubsQuery.eq('center_id', activeCenterId);
      monQuery = monQuery.eq('center_id', activeCenterId);

      const [householdsRes, stubsRes, monRes] = await Promise.all([householdsQuery, stubsQuery, monQuery]);
      const metricError = householdsRes.error || stubsRes.error || monRes.error;
      if (metricError) throw metricError;

      if (requestId !== metricsRequestSequence.current) return;
      setMetrics({
        householdsCount: householdsRes.count ?? 0,
        stubsCount: stubsRes.count ?? 0,
        monitoringCount: monRes.count ?? 0,
        loading: false,
      });
    } catch (err) {
      console.warn('Error loading dashboard scoped metrics, falling back to Dexie:', err);
      try {
        const centerHouseholds = await db.households.where('centerId').equals(activeCenterId).toArray();
        const hhLocal = centerHouseholds.filter(isCurrentEvacueeHousehold).length;
        const stubsLocal = await db.households.where('centerId').equals(activeCenterId).filter((household) => Boolean(household.stubIssued)).count();
        const monLocal = await db.monitoring_logs.where('centerId').equals(activeCenterId).count();
        if (requestId !== metricsRequestSequence.current) return;
        setMetrics({
          householdsCount: hhLocal,
          stubsCount: stubsLocal,
          monitoringCount: monLocal,
          loading: false,
        });
      } catch {
        if (requestId === metricsRequestSequence.current) {
          setMetrics((prev) => ({ ...prev, loading: false }));
        }
      }
    }
  }, [activeCenterId]);

  // Fetch recent activities filtered by assigned center
  const fetchRecentActivities = useCallback(async () => {
    const requestId = ++activityRequestSequence.current;
    setActivityState((previous) => ({
      scopeKey: activityScopeKey,
      activities: previous.scopeKey === activityScopeKey ? previous.activities : [],
      loading: previous.scopeKey === activityScopeKey ? previous.loading : true,
      error: false,
    }));

    if (!hasSelectedCenter || !activeCenterId) {
      setActivityState({
        scopeKey: activityScopeKey,
        activities: [],
        loading: false,
        error: false,
      });
      return;
    }

    if (!isOnline()) {
      try {
        const localActivities = await loadOfflineDashboardActivities(activeCenterId, centers);
        if (requestId === activityRequestSequence.current) {
          setActivityState({
            scopeKey: activityScopeKey,
            activities: localActivities,
            loading: false,
            error: false,
          });
        }
        return;
      } catch {}
    }

    try {
      let hhQuery = supabase
        .from('households')
        .select(`
          id,
          head_name,
          center_id,
          stub_code,
          stub_issued,
          stub_issued_at,
          created_at,
          updated_at,
          center:evacuation_centers!households_center_id_fkey ( id, name, location ),
          room:rooms ( id, room_name ),
          members:household_members ( id )
        `)
        .order('updated_at', { ascending: false })
        .limit(FETCH_BATCH);

      let monQuery = supabase
        .from('monitoring_logs')
        .select(`
          id,
          household_id,
          center_id,
          household_status,
          total_members,
          present_count,
          created_at,
          household:households ( id, head_name ),
          center:evacuation_centers ( id, name, location ),
          room:rooms ( id, room_name )
        `)
        .order('created_at', { ascending: false })
        .limit(FETCH_BATCH);

      let placeQuery = supabase
        .from('room_placements')
        .select(`
          id,
          household_id,
          center_id,
          room_id,
          status,
          check_in_at,
          check_out_at,
          household:households ( id, head_name, evacuee_status ),
          center:evacuation_centers ( id, name, location ),
          room:rooms ( id, room_name )
        `)
        .order('check_in_at', { ascending: false })
        .limit(FETCH_BATCH);

      hhQuery = hhQuery.eq('center_id', activeCenterId);
      monQuery = monQuery.eq('center_id', activeCenterId);
      placeQuery = placeQuery.eq('center_id', activeCenterId);

      const [householdsResult, monitoringResult, placementsResult] = await Promise.all([
        hhQuery,
        monQuery,
        placeQuery,
      ]);

      if (requestId !== activityRequestSequence.current) return;
      const activityQueryError =
        householdsResult.error || monitoringResult.error || placementsResult.error;
      if (activityQueryError) throw activityQueryError;

      const activities = [];
      (householdsResult.data || []).forEach((household) => {
        const { center, room } = getCenterAndRoom(household, centers);
        const title = household.head_name || 'Household';
        const members = household.members || [];
        const familyCount = members.length > 0 ? members.length : 1;

        if (household.created_at) {
          activities.push({
            id: `household-${household.id}`,
            path: '/mobile/households',
            type: 'Household Registered',
            title: `${title} & Family`,
            sub: `${room} • ${center}`,
            timestamp: household.created_at,
            badge: `${familyCount} Members`,
            badgeVariant: 'green',
            icon: Home,
            iconColor: '#7c3aed',
            iconBgClass: 'green',
          });
        }

        if (household.stub_issued && household.stub_issued_at) {
          activities.push({
            id: `stub-${household.id}`,
            path: '/mobile/households',
            type: 'Relief Stub Issued',
            title: `${title} • ${household.stub_code || 'Stub'}`,
            sub: `${room} • ${center}`,
            timestamp: household.stub_issued_at,
            badge: 'Issued',
            badgeVariant: 'green',
            icon: Ticket,
            iconColor: '#7c3aed',
            iconBgClass: 'green',
          });
        }
      });

      const latestPlacementByHousehold = new Map();
      (placementsResult.data || []).forEach((placement) => {
        if (!latestPlacementByHousehold.has(placement.household_id)) {
          latestPlacementByHousehold.set(placement.household_id, placement);
        }
      });

      const matchedReturnedHomeLogIds = new Set();
      (placementsResult.data || []).forEach((placement) => {
        if (!placement.check_in_at) return;
        const { center, room } = getCenterAndRoom(placement, centers);
        const title = placement.household?.head_name || 'Household';
        const isDecamped = placement.status === 'Decamped';
        const checkOutAt = Date.parse(placement.check_out_at || '');
        const isLatestPlacement =
          latestPlacementByHousehold.get(placement.household_id)?.id === placement.id;
        const returnedHomeLog = isDecamped
          ? (monitoringResult.data || []).find((log) => {
            const logCreatedAt = Date.parse(log.created_at || '');
            return log.household_id === placement.household_id &&
              log.center_id === placement.center_id &&
              log.household_status === 'Returned Home' &&
              Number.isFinite(checkOutAt) &&
              logCreatedAt >= checkOutAt &&
              logCreatedAt - checkOutAt <= 5 * 60 * 1000;
          })
          : null;
        const isReturnedHome = Boolean(returnedHomeLog) || (
          isDecamped &&
          isLatestPlacement &&
          String(placement.household?.evacuee_status || '').trim().toLowerCase() === 'returned home'
        );
        if (returnedHomeLog) {
          matchedReturnedHomeLogIds.add(returnedHomeLog.id);
        }
        if (returnedHomeLog) return;

        activities.push({
          id: `placement-${placement.id}`,
          path: '/mobile/households',
          type: isReturnedHome ? 'Returned Home' : isDecamped ? 'Decamped from Center' : 'Assigned to Center',
          title: `${title} & Family`,
          sub: `${room} • ${center}`,
          timestamp: isDecamped ? (placement.check_out_at || placement.check_in_at) : placement.check_in_at,
          badge: isReturnedHome ? 'Returned Home' : isDecamped ? 'Decamped' : 'Assigned',
          badgeVariant: isReturnedHome ? 'mint' : isDecamped ? 'blue' : 'mint',
          icon: isReturnedHome ? Home : MapPin,
          iconColor: isReturnedHome ? '#16a34a' : isDecamped ? '#0284c7' : '#6b21a8',
          iconBgClass: isReturnedHome ? 'green' : isDecamped ? 'blue' : 'mint',
        });
      });

      (monitoringResult.data || []).forEach((log) => {
        if (matchedReturnedHomeLogIds.has(log.id)) return;
        const { center, room } = getCenterAndRoom(log, centers);
        const status = log.household_status || 'Recorded';
        const isReturnedHome = status === 'Returned Home';
        activities.push({
          id: `monitoring-${log.id}`,
          path: '/mobile/monitor',
          type: isReturnedHome ? 'Returned Home' : 'Attendance Check',
          title: `${log.household?.head_name || 'Household'} Family`,
          sub: isReturnedHome
            ? `${center} • Returned Home • ${room}`
            : `${center} • ${log.present_count || 0}/${log.total_members || 0} Present • ${room}`,
          timestamp: log.created_at,
          badge: status,
          badgeVariant: isReturnedHome ? 'mint' : 'blue',
          icon: isReturnedHome ? Home : Activity,
          iconColor: isReturnedHome ? '#16a34a' : '#0284c7',
          iconBgClass: isReturnedHome ? 'green' : 'blue',
        });
      });

      activities.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
      setActivityState({
        scopeKey: activityScopeKey,
        activities,
        loading: false,
        error: false,
      });
    } catch (err) {
      if (requestId !== activityRequestSequence.current) return;
      console.warn('Could not fetch recent activities from cloud, checking Dexie:', err);
      try {
        const localActivities = await loadOfflineDashboardActivities(activeCenterId, centers);
        if (localActivities.length > 0) {
          setActivityState({
            scopeKey: activityScopeKey,
            activities: localActivities,
            loading: false,
            error: false,
          });
          return;
        }
      } catch {}

      setActivityState((previous) => ({
        scopeKey: activityScopeKey,
        activities: previous.scopeKey === activityScopeKey ? previous.activities : [],
        loading: false,
        error: true,
      }));
    }
  }, [activeCenterId, activityScopeKey, centers, hasSelectedCenter]);

  useEffect(() => {
    let refreshTimeout;
    const initialFetch = window.setTimeout(() => {
      fetchRecentActivities();
      loadScopedMetrics();
    }, 0);
    if (!activeCenterId) {
      return () => {
        activityRequestSequence.current += 1;
        window.clearTimeout(initialFetch);
      };
    }

    const scheduleRefresh = () => {
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      refreshTimeout = window.setTimeout(() => {
        fetchRecentActivities();
        loadScopedMetrics();
      }, 300);
    };

    const householdChanges = {
      event: '*',
      schema: 'public',
      table: 'households',
      filter: `center_id=eq.${activeCenterId}`,
    };
    const monitoringChanges = {
      event: '*',
      schema: 'public',
      table: 'monitoring_logs',
      filter: `center_id=eq.${activeCenterId}`,
    };
    const placementChanges = {
      event: '*',
      schema: 'public',
      table: 'room_placements',
      filter: `center_id=eq.${activeCenterId}`,
    };

    const channel = supabase
      .channel(`mobile-dash-${activeCenterId}`)
      .on('postgres_changes', householdChanges, scheduleRefresh)
      .on('postgres_changes', monitoringChanges, scheduleRefresh)
      .on('postgres_changes', placementChanges, scheduleRefresh)
      .subscribe();

    const localChangeEvents = [
      'vinzons-households-changed',
      'vinzons-monitoring-logs-updated',
      'vinzons-relief-history-updated',
    ];
    localChangeEvents.forEach((eventName) => window.addEventListener(eventName, scheduleRefresh));

    return () => {
      activityRequestSequence.current += 1;
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      localChangeEvents.forEach((eventName) => window.removeEventListener(eventName, scheduleRefresh));
      supabase.removeChannel(channel);
    };
  }, [fetchRecentActivities, loadScopedMetrics, activeCenterId]);

  const handleLoadMore = () => {
    setVisibleCount((prev) => prev + PAGE_SIZE);
  };

  const refreshDashboard = useCallback(async () => {
    await Promise.all([fetchRecentActivities(), loadScopedMetrics()]);
  }, [fetchRecentActivities, loadScopedMetrics]);
  const { isRefreshing, pullToRefreshProps } = useMobilePullToRefresh(refreshDashboard);

  const visibleActivities = recentActivities.slice(0, visibleCount);
  const hasMore = recentActivities.length > visibleCount;

  // Active Station details for the Center card
  const centerCardDetails = useMemo(() => {
    if (assignedCenterObj) {
      const roomCount = assignedCenterObj.rooms?.length || assignedCenterObj.total_rooms || 1;
      const cap = assignedCenterObj.capacity || (roomCount * 25);
      return {
        value: `${roomCount} ${roomCount === 1 ? 'Room' : 'Rooms'}`,
        label: `Capacity: ${cap} pers.`,
      };
    }
    return {
      value: '—',
      label: 'Center not selected',
    };
  }, [assignedCenterObj]);

  return (
    <div
      className="vin-mob-page"
      {...pullToRefreshProps}
    >
      {/* Header */}
      <header className="vin-mob-header">
        <div className="vin-mob-header-info">
          <h1 className="vin-mob-title">Dashboard</h1>
          <p className="vin-mob-subtitle">MSWDO Vinzons evacuee operations overview</p>
        </div>
      </header>
      {/* Active Evacuation Center Station Banner */}
      <div className="vin-mob-station-card">
        <div className="vin-mob-station-card-left">
          <span className="vin-mob-station-badge">Current Station</span>
          <h2 className="vin-mob-station-title">
            {assignedCenterObj?.displayName || assignedCenter || 'Select a center'}
          </h2>
          <p className="vin-mob-station-sub">
            <MapPin size={12} />
            <span>{assignedCenterObj?.location || 'Evacuation center'}</span>
            {assignedCenterObj?.total_rooms ? (
              <span>• {assignedCenterObj.total_rooms} Rooms</span>
            ) : null}
            {assignedCenterObj?.capacity ? (
              <span>• Cap: {assignedCenterObj.capacity} pers.</span>
            ) : null}
          </p>
        </div>
        <button
          type="button"
          className="vin-mob-station-switch-btn"
          onClick={openCenterPicker}
          title="Switch Evacuation Center"
        >
          Switch
        </button>
      </div>

      {/* 2x2 Scoped Dynamic Metric Cards Grid */}
      <div className="vin-mob-metrics-grid">
        <div
          className="vin-mob-metric-card"
          onClick={() => navigate('/mobile/monitor')}
          role="button"
          tabIndex={0}
          style={{ cursor: 'pointer' }}
          title="View Station Families in Monitor"
        >
          <div className="vin-mob-icon-box green"><Home size={22} /></div>
          <div className="vin-mob-metric-val">{metrics.loading ? '…' : metrics.householdsCount}</div>
          <div className="vin-mob-metric-lbl">{assignedCenterObj ? 'Active Families' : 'Active Households'}</div>
        </div>

        {/* Card 2: Center Rooms & Capacity */}
        <div
          className="vin-mob-metric-card"
          onClick={() => navigate('/mobile/centers')}
          style={{ cursor: 'pointer' }}
          title="View Evacuation Centers"
        >
          <div className="vin-mob-icon-box blue">
            <Building size={22} />
          </div>
          <div className="vin-mob-metric-val">{centerCardDetails.value}</div>
          <div className="vin-mob-metric-lbl">{centerCardDetails.label}</div>
        </div>

        <div
          className="vin-mob-metric-card"
          onClick={() => navigate('/mobile/monitor')}
          role="button"
          tabIndex={0}
          style={{ cursor: 'pointer' }}
          title="View Issued Stubs in Monitor"
        >
          <div className="vin-mob-icon-box yellow"><Ticket size={22} /></div>
          <div className="vin-mob-metric-val">{metrics.loading ? '…' : metrics.stubsCount}</div>
          <div className="vin-mob-metric-lbl">Stubs Issued</div>
        </div>

        {/* Card 4: Attendance Checks in this Station */}
        <div
          className="vin-mob-metric-card"
          onClick={() => navigate('/mobile/monitor')}
          style={{ cursor: 'pointer' }}
          title="View Evacuee Monitoring"
        >
          <div className="vin-mob-icon-box mint">
            <Activity size={22} />
          </div>
          <div className="vin-mob-metric-val">{metrics.loading ? '…' : metrics.monitoringCount}</div>
          <div className="vin-mob-metric-lbl">Attendance Logs</div>
        </div>
      </div>

      {/* ── Recent Activity Section (Scoped Timeline Feed) ── */}
      <div className="vin-mob-section-head">
        <h2 className="vin-mob-section-title">Recent Activity</h2>
        <span className="vin-mob-section-sub">
          {assignedCenterObj ? `Station: ${assignedCenterObj.displayName || assignedCenter}` : 'Select a center'}
        </span>
      </div>

      <div className="vin-mob-activity-feed">
        {activityLoading && recentActivities.length === 0 && (
          <p className="vin-mob-section-sub" role="status">Loading station activity...</p>
        )}
        {!activityLoading && activityError && recentActivities.length === 0 && (
          <p className="vin-mob-section-sub" role="alert">Could not load recent activity. Please try again later.</p>
        )}
        {!activityLoading && !activityError && recentActivities.length === 0 && (
          <p className="vin-mob-section-sub">
            No recent activity recorded yet for {assignedCenterObj?.displayName || assignedCenter || 'this center'}.
          </p>
        )}
        {visibleActivities.map((act) => {
          const IconComponent = act.icon;
          return (
            <div
              key={act.id}
              className="vin-mob-activity-item"
              onClick={() => navigate(act.path)}
              role="button"
              tabIndex={0}
              title={`Go to ${act.type}`}
            >
              <div className="vin-mob-activity-left">
                <div className={`vin-mob-activity-icon ${act.iconBgClass}`}>
                  <IconComponent size={20} color={act.iconColor} />
                </div>
                <div className="vin-mob-activity-info">
                  <div className="vin-mob-activity-header">
                    <span className="vin-mob-activity-type">{act.type}</span>
                    <span className="vin-mob-activity-time">• {formatActivityTime(act.timestamp)}</span>
                  </div>
                  <span className="vin-mob-activity-title">{act.title}</span>
                  <span className="vin-mob-activity-sub">{act.sub}</span>
                </div>
              </div>

              <div className="vin-mob-activity-right">
                <span className={`vin-mob-activity-badge ${act.badgeVariant}`}>
                  {act.badge}
                </span>
                <ChevronRight size={18} className="vin-mob-activity-arrow" />
              </div>
            </div>
          );
        })}

        {hasMore && (
          <button
            type="button"
            className="vin-mob-load-more-btn"
            onClick={handleLoadMore}
          >
            <RefreshCw size={16} />
            See {Math.min(PAGE_SIZE, recentActivities.length - visibleCount)} more
          </button>
        )}
      </div>
    </div>
  );
}
