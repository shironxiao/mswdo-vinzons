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
  const pullStartRef = useRef(null);
  const refreshingRef = useRef(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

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
        const hhLocal = await db.households.where('centerId').equals(activeCenterId).count();
        const stubsLocal = await db.households.where('centerId').equals(activeCenterId).filter((household) => Boolean(household.stubIssued)).count();
        const monLocal = await db.monitoring_logs.where('centerId').equals(activeCenterId).count();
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

      householdsQuery = householdsQuery.eq('center_id', activeCenterId);
      stubsQuery = stubsQuery.eq('center_id', activeCenterId);
      monQuery = monQuery.eq('center_id', activeCenterId);

      const [householdsRes, stubsRes, monRes] = await Promise.all([householdsQuery, stubsQuery, monQuery]);
      const metricError = householdsRes.error || stubsRes.error || monRes.error;
      if (metricError) throw metricError;

      setMetrics({
        householdsCount: householdsRes.count ?? 0,
        stubsCount: stubsRes.count ?? 0,
        monitoringCount: monRes.count ?? 0,
        loading: false,
      });
    } catch (err) {
      console.warn('Error loading dashboard scoped metrics, falling back to Dexie:', err);
      try {
        const hhLocal = await db.households.where('centerId').equals(activeCenterId).count();
        const stubsLocal = await db.households.where('centerId').equals(activeCenterId).filter((household) => Boolean(household.stubIssued)).count();
        const monLocal = await db.monitoring_logs.where('centerId').equals(activeCenterId).count();
        setMetrics({
          householdsCount: hhLocal,
          stubsCount: stubsLocal,
          monitoringCount: monLocal,
          loading: false,
        });
      } catch {
        setMetrics((prev) => ({ ...prev, loading: false }));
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
        const localHHs = activeCenterId
          ? await db.households.where('centerId').equals(activeCenterId).toArray()
          : [];
        const localActivities = localHHs
          .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0))
          .slice(0, 15)
          .map((h) => ({
            id: `hh-${h.id}`,
            path: '/mobile/households',
            type: h.room && h.room !== 'Unassigned' ? 'Assigned to Center' : 'Household Registered',
            title: `${h.headName || h.name || 'Household'} Family`,
            sub: h.room && h.room !== 'Unassigned'
              ? `${h.room} • ${h.center || 'Assigned Center'}`
              : `${h.purok || ''}, ${h.barangay || ''}`,
            timestamp: h.updatedAt || h.createdAt || new Date().toISOString(),
            badge: h.stubIssued ? 'Stub Issued' : (h.room && h.room !== 'Unassigned' ? 'Assigned' : 'Registered'),
            badgeVariant: h.room && h.room !== 'Unassigned' ? 'mint' : 'purple',
            icon: Home,
            iconColor: '#7c3aed',
            iconBgClass: 'purple',
          }));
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
          household:households ( id, head_name ),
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

      (placementsResult.data || []).forEach((placement) => {
        if (!placement.check_in_at) return;
        const { center, room } = getCenterAndRoom(placement, centers);
        const title = placement.household?.head_name || 'Household';
        const isDecamped = placement.status === 'Decamped';
        activities.push({
          id: `placement-${placement.id}`,
          path: '/mobile/households',
          type: isDecamped ? 'Decamped from Center' : 'Assigned to Center',
          title: `${title} & Family`,
          sub: `${room} • ${center}`,
          timestamp: isDecamped ? (placement.check_out_at || placement.check_in_at) : placement.check_in_at,
          badge: isDecamped ? 'Decamped' : 'Assigned',
          badgeVariant: isDecamped ? 'blue' : 'mint',
          icon: MapPin,
          iconColor: isDecamped ? '#0284c7' : '#6b21a8',
          iconBgClass: isDecamped ? 'blue' : 'mint',
        });
      });

      (monitoringResult.data || []).forEach((log) => {
        const { center, room } = getCenterAndRoom(log, centers);
        const status = log.household_status || 'Recorded';
        activities.push({
          id: `monitoring-${log.id}`,
          path: '/mobile/monitor',
          type: 'Attendance Check',
          title: `${log.household?.head_name || 'Household'} Family`,
          sub: `${center} • ${log.present_count || 0}/${log.total_members || 0} Present • ${room}`,
          timestamp: log.created_at,
          badge: status,
          badgeVariant: 'blue',
          icon: Activity,
          iconColor: '#0284c7',
          iconBgClass: 'blue',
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
        const localHHs = activeCenterId
          ? await db.households.where('centerId').equals(activeCenterId).toArray()
          : [];
        if (localHHs.length > 0) {
          const localActivities = localHHs
            .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0))
            .slice(0, 10)
            .map((h) => {
              const isAssigned = Boolean(h.room && h.room !== 'Unassigned');
              return {
                id: `hh-${h.id}`,
                path: '/mobile/households',
                type: isAssigned ? 'Assigned to Center' : 'Household Registered',
                title: `${h.headName || h.name || 'Household'} Family`,
                sub: isAssigned
                  ? `${h.room} • ${h.center || 'Assigned Center'}`
                  : `${h.purok || ''}, ${h.barangay || ''}`,
                timestamp: h.updatedAt || h.createdAt || new Date().toISOString(),
                badge: h.stubIssued ? 'Stub Issued' : (isAssigned ? 'Assigned' : 'Registered'),
                badgeVariant: isAssigned ? 'mint' : 'purple',
                icon: Home,
                iconColor: '#7c3aed',
                iconBgClass: isAssigned ? 'mint' : 'purple',
              };
            });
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

    window.addEventListener('vinzons-households-changed', scheduleRefresh);

    return () => {
      activityRequestSequence.current += 1;
      window.clearTimeout(initialFetch);
      window.clearTimeout(refreshTimeout);
      window.removeEventListener('vinzons-households-changed', scheduleRefresh);
      supabase.removeChannel(channel);
    };
  }, [fetchRecentActivities, loadScopedMetrics, activeCenterId]);

  const handleLoadMore = () => {
    setVisibleCount((prev) => prev + PAGE_SIZE);
  };

  const refreshDashboard = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshing(true);
    try {
      await Promise.all([fetchRecentActivities(), loadScopedMetrics()]);
    } finally {
      refreshingRef.current = false;
      setIsRefreshing(false);
    }
  }, [fetchRecentActivities, loadScopedMetrics]);

  const handleTouchStart = (event) => {
    if (isRefreshing || event.target.closest?.('button, input, textarea, select, [role="button"]')) {
      pullStartRef.current = null;
      return;
    }
    const scrollContainer = event.currentTarget.closest('.vin-mobile-content');
    const touch = event.touches[0];
    if (!scrollContainer || scrollContainer.scrollTop > 0 || !touch) {
      pullStartRef.current = null;
      return;
    }
    pullStartRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (event) => {
    const start = pullStartRef.current;
    pullStartRef.current = null;
    if (!start || isRefreshing) return;
    const touch = event.changedTouches[0];
    const scrollContainer = event.currentTarget.closest('.vin-mobile-content');
    if (!touch || !scrollContainer || scrollContainer.scrollTop > 0) return;
    const deltaY = touch.clientY - start.y;
    const deltaX = touch.clientX - start.x;
    if (deltaY >= 72 && deltaY > Math.abs(deltaX) * 1.25) {
      refreshDashboard();
    }
  };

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
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={() => { pullStartRef.current = null; }}
    >
      {/* Header */}
      <header className="vin-mob-header">
        <div className="vin-mob-header-info">
          <h1 className="vin-mob-title">Dashboard</h1>
          <p className="vin-mob-subtitle">MSWDO Vinzons evacuee operations overview</p>
        </div>
        <button
          type="button"
          className="vin-mob-refresh-btn"
          onClick={refreshDashboard}
          disabled={isRefreshing}
          aria-label="Refresh dashboard"
        >
          <RefreshCw size={17} aria-hidden="true" />
          <span>{isRefreshing ? 'Refreshing' : 'Refresh'}</span>
        </button>
      </header>
      {isRefreshing && <span className="vin-mob-refresh-status" role="status">Refreshing dashboard data…</span>}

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
          <div className="vin-mob-metric-val">{metrics.householdsCount}</div>
          <div className="vin-mob-metric-lbl">{assignedCenterObj ? 'Station Families' : 'Households'}</div>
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
          <div className="vin-mob-metric-val">{metrics.stubsCount}</div>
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
          <div className="vin-mob-metric-val">{metrics.monitoringCount}</div>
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
