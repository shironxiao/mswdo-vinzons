import { useContext, useMemo } from 'react';
import {
  Home,
  Users,
  Building,
  Package,
  ArrowUpRight,
  Gift,
  CheckCircle2,
  MapPin,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import './Dashboard.css';
import { EventContext } from '../../context/eventContext.js';
import { useEvacuationCenters } from '../../lib/evacuationCenters.js';
import {
  normalizeHousehold,
  useEventRoomPlacements,
  useHouseholds,
} from '../../lib/householdService.js';
import { useRooms } from '../../lib/roomService.js';
import { useMonitoringLogs } from '../../lib/monitoringService.js';
import { useRegisterAdminRefresh } from '../../hooks/useRegisterAdminRefresh.js';

const DASHBOARD_PREVIEW_LIMIT = 5;

function isLogForPlacement(log, placement) {
  if (log.householdId !== placement.household_id || !log.createdAt) return false;
  const loggedAt = new Date(log.createdAt).getTime();
  const checkedInAt = placement.check_in_at ? new Date(placement.check_in_at).getTime() : 0;
  const checkedOutAt = placement.check_out_at ? new Date(placement.check_out_at).getTime() : Infinity;
  return loggedAt >= checkedInAt && loggedAt <= checkedOutAt;
}

function formatTime(date) {
  return date
    ? new Date(date).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : 'No checks yet';
}

export default function Dashboard() {
  const { selectedEvent, isReadOnly } = useContext(EventContext);
  const { centers, refetch: refreshCenters } = useEvacuationCenters({ pollingIntervalMs: 0 });
  const { households, refresh: refreshHouseholds } = useHouseholds(centers, {
    fetchAll: true,
    memberDataMode: 'count',
    evacueeStatus: 'Active',
    progressiveLoading: false,
    pollingIntervalMs: 0,
  });
  const { rooms, refresh: refreshRooms } = useRooms(centers, { pollingIntervalMs: 0 });
  const { placements, refresh: refreshPlacements } = useEventRoomPlacements(selectedEvent?.id, { pollingIntervalMs: 0 });
  const eventCenterIds = useMemo(() => [...new Set([
    ...placements
      .filter((placement) => placement.event_id === selectedEvent?.id)
      .map((placement) => placement.center_id),
    ...(selectedEvent?.status === 'Active'
      ? households.filter((household) => household.evacueeStatus === 'Active').map((household) => household.centerId)
      : []),
  ].filter(Boolean))].sort(), [placements, households, selectedEvent?.id, selectedEvent?.status]);
  const { logs, refresh: refreshLogs } = useMonitoringLogs(centers, null, eventCenterIds, { pollingIntervalMs: 0 });

  useRegisterAdminRefresh(async () => {
    await Promise.all([
      refreshCenters(),
      refreshHouseholds(),
      refreshRooms(),
      refreshPlacements(),
      refreshLogs(),
    ]);
  });

  const eventPlacements = useMemo(() => {
    const selectedPlacements = placements.filter((placement) => (
      placement.event_id === selectedEvent?.id &&
      (isReadOnly || placement.status === 'Evacuated')
    ));
    if (isReadOnly || selectedEvent?.status !== 'Active') return selectedPlacements;

    const placedHouseholdIds = new Set(selectedPlacements.map((placement) => placement.household_id));
    const unplacedActiveHouseholds = households
      .filter((household) => (
        household.evacueeStatus === 'Active' &&
        household.centerId &&
        !placedHouseholdIds.has(household.id)
      ))
      .map((household) => ({
        household_id: household.id,
        center_id: household.centerId,
        room_id: household.roomId,
        event_id: selectedEvent.id,
        status: 'Evacuated',
        check_in_at: household.createdAt,
        check_out_at: null,
      }));

    return [...selectedPlacements, ...unplacedActiveHouseholds];
  }, [placements, selectedEvent, isReadOnly, households]);
  const householdsById = useMemo(() => {
    const byId = new Map();
    placements.forEach((placement) => {
      const household = normalizeHousehold(placement.household, centers);
      if (household) byId.set(household.id, household);
    });
    households.forEach((household) => byId.set(household.id, household));
    return byId;
  }, [placements, centers, households]);
  const eventHouseholds = useMemo(() => eventPlacements.map((placement) => {
    const household = householdsById.get(placement.household_id);
    return household ? { ...household, placement } : null;
  }).filter(Boolean), [eventPlacements, householdsById]);

  const recentLogs = useMemo(() => {
    const placementsByHousehold = new Map();
    eventPlacements.forEach((placement) => {
      const householdPlacements = placementsByHousehold.get(placement.household_id) || [];
      householdPlacements.push(placement);
      placementsByHousehold.set(placement.household_id, householdPlacements);
    });

    return logs
      .filter((log) => (
        placementsByHousehold.get(log.householdId)?.some((placement) => isLogForPlacement(log, placement))
      ))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [logs, eventPlacements]);

  const centerSummaries = useMemo(() => {
    const placementByCenter = new Map();
    const latestLogByHousehold = new Map();
    recentLogs.forEach((log) => {
      if (!latestLogByHousehold.has(log.householdId)) {
        latestLogByHousehold.set(log.householdId, log);
      }
    });

    eventHouseholds.forEach((household) => {
      const centerId = household.placement.center_id;
      const summary = placementByCenter.get(centerId) || {
        centerId,
        households: [],
        people: 0,
      };
      summary.households.push(household);
      summary.people += household.familyCount || 1;
      placementByCenter.set(centerId, summary);
    });

    return [...placementByCenter.values()].map((summary) => {
      const center = centers.find((item) => item.id === summary.centerId);
      const checkedHouseholdIds = new Set();
      let latestLog = null;
      summary.households.forEach((household) => {
        const householdLog = latestLogByHousehold.get(household.id);
        if (householdLog) {
          checkedHouseholdIds.add(household.id);
          if (!latestLog || new Date(householdLog.createdAt) > new Date(latestLog.createdAt)) {
            latestLog = householdLog;
          }
        }
      });
      return {
        ...summary,
        name: center?.displayName || center?.name || 'Evacuation Center',
        location: center?.location || '',
        checkedHouseholds: checkedHouseholdIds.size,
        status: checkedHouseholdIds.size >= summary.households.length ? 'Complete' : 'In progress',
        latestLog,
      };
    }).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
    );
  }, [eventHouseholds, centers, recentLogs]);

  const totalPeople = eventHouseholds.reduce((sum, household) => sum + (household.familyCount || 1), 0);
  const occupiedRoomIds = new Set(eventPlacements.map((placement) => placement.room_id).filter(Boolean));
  const totalRooms = rooms.length || centers.reduce((sum, center) => sum + (center.total_rooms || 0), 0);
  const issuedStubs = eventHouseholds.filter((household) => household.stubIssued).length;
  const visibleRecentLogs = recentLogs.slice(
    0,
    Math.max(0, DASHBOARD_PREVIEW_LIMIT - (issuedStubs > 0 ? 1 : 0))
  );
  const occupancyPercent = totalRooms ? Math.round((occupiedRoomIds.size / totalRooms) * 100) : 0;

  return (
    <div className="vin-dashboard">
      <header className="vin-dash-header">
        <span className="vin-dash-date">
          {selectedEvent?.status === 'Active' ? 'ACTIVE OPERATION' : 'HISTORICAL OPERATION'}
        </span>
        <h1 className="vin-dash-title">{selectedEvent?.event_name || 'MSWDO-Vinzons Command Center'}</h1>
        <p className="vin-dash-desc">
          {isReadOnly ? 'Historical data is shown in read-only mode.' : 'Live evacuation status and monitoring for the selected operation.'}
        </p>
      </header>

      <section className="vin-metrics-grid">
        <Link to="/admin/evacuation-center" className="vin-metric-card">
          <div className="vin-metric-top"><div className="vin-metric-icon-box icon-box-green"><Home size={19} /></div><ArrowUpRight className="vin-metric-arrow" size={17} /></div>
          <div className="vin-metric-value">{centerSummaries.length}</div>
          <div className="vin-metric-label">Centers with evacuees</div>
          <div className="vin-metric-divider" />
          <div className="vin-metric-footer">{centers.length} registered centers</div>
        </Link>
        <Link to="/admin/household" className="vin-metric-card">
          <div className="vin-metric-top"><div className="vin-metric-icon-box icon-box-amber"><Users size={19} /></div><ArrowUpRight className="vin-metric-arrow" size={17} /></div>
          <div className="vin-metric-value">{totalPeople}</div>
          <div className="vin-metric-label">Individual evacuees</div>
          <div className="vin-metric-divider" />
          <div className="vin-metric-footer">{eventHouseholds.length} families in this operation</div>
        </Link>
        <Link to="/admin/room-placement" className="vin-metric-card">
          <div className="vin-metric-top"><div className="vin-metric-icon-box icon-box-blue"><Building size={19} /></div><ArrowUpRight className="vin-metric-arrow" size={17} /></div>
          <div className="vin-metric-value">{occupiedRoomIds.size} / {totalRooms}</div>
          <div className="vin-metric-label">Occupied rooms</div>
          <div className="vin-metric-divider" />
          <div className="vin-metric-footer">{occupancyPercent}% room occupancy</div>
        </Link>
        <Link to="/admin/relief-goods-stubs" className="vin-metric-card">
          <div className="vin-metric-top"><div className="vin-metric-icon-box icon-box-orange"><Package size={19} /></div><ArrowUpRight className="vin-metric-arrow" size={17} /></div>
          <div className="vin-metric-value">{issuedStubs}</div>
          <div className="vin-metric-label">Relief stubs issued</div>
          <div className="vin-metric-divider" />
          <div className="vin-metric-footer">{eventHouseholds.length} families checked in</div>
        </Link>
      </section>

      <section className="vin-dash-bottom-grid">
        <div className="vin-card">
          <div className="vin-card-header">
            <div>
              <span className="vin-card-eyebrow">DAILY CHECKS</span>
              <h2 className="vin-card-title">Evacuee monitoring</h2>
            </div>
            <Link to="/admin/evacuee-monitoring" className="vin-card-link">
              See more <ArrowUpRight size={14} />
            </Link>
          </div>

          <div className="vin-table-list">
            {centerSummaries.length === 0 ? (
              <div className="vin-table-row">
                <div className="vin-row-info">No families are recorded for this operation yet.</div>
              </div>
            ) : centerSummaries.slice(0, DASHBOARD_PREVIEW_LIMIT).map((center) => (
              <Link
                to="/admin/evacuee-monitoring"
                className="vin-table-row vin-dashboard-row-link"
                key={center.centerId}
                aria-label={`View evacuee monitoring for ${center.name}`}
              >
                <div className="vin-row-left">
                  <div className="vin-badge-code">{center.name.replace(/[^a-z]/gi, '').slice(0, 4).toUpperCase()}</div>
                  <div className="vin-row-info">
                    <div className="vin-row-name">{center.name}</div>
                    <div className="vin-row-sub">
                      {center.people} people checked in • {center.checkedHouseholds}/{center.households.length} families monitored
                    </div>
                  </div>
                </div>
                <div className="vin-row-right">
                  <span className={`vin-status-pill ${center.status === 'Complete' ? 'complete' : ''}`}>{center.status}</span>
                  <span className="vin-row-time">{formatTime(center.latestLog?.createdAt)}</span>
                </div>
              </Link>
            ))}
          </div>
        </div>

        <div className="vin-card">
          <div className="vin-card-header">
            <div>
              <span className="vin-card-eyebrow">ACTIVITY LOG</span>
              <h2 className="vin-card-title">Recent monitoring rounds</h2>
            </div>
            <Link to="/admin/evacuee-monitoring" className="vin-card-link">
              See more <ArrowUpRight size={14} />
            </Link>
          </div>
          <div className="vin-activity-list">
            {recentLogs.length === 0 ? (
              <div className="vin-activity-item">
                <div className="vin-activity-icon icon-box-green"><MapPin size={18} /></div>
                <div className="vin-activity-details">
                  <div className="vin-activity-title">No monitoring rounds yet</div>
                  <div className="vin-activity-sub">Rounds for this operation will appear here.</div>
                </div>
              </div>
            ) : visibleRecentLogs.map((log) => (
              <Link
                to="/admin/evacuee-monitoring"
                className="vin-activity-item vin-dashboard-activity-link"
                key={log.id}
                aria-label={`View monitoring details for ${log.headName}`}
              >
                <div className="vin-activity-icon icon-box-green"><CheckCircle2 size={18} /></div>
                <div className="vin-activity-details">
                  <div className="vin-activity-title">Monitoring round recorded</div>
                  <div className="vin-activity-sub">
                    {log.center} • {log.headName} • {formatTime(log.createdAt)}
                  </div>
                </div>
              </Link>
            ))}
            {issuedStubs > 0 && (
              <Link
                to="/admin/relief-goods-stubs"
                className="vin-activity-item vin-dashboard-activity-link"
                aria-label="View relief goods stub distribution"
              >
                <div className="vin-activity-icon icon-box-amber"><Gift size={18} /></div>
                <div className="vin-activity-details">
                  <div className="vin-activity-title">Relief stubs issued</div>
                  <div className="vin-activity-sub">{issuedStubs} of {eventHouseholds.length} families</div>
                </div>
              </Link>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
