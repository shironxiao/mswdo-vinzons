import { useState, useMemo, useContext, useEffect } from 'react';
import { Building, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CircleCheck, Clock3, History, PackageCheck, PackageOpen, Printer, X } from 'lucide-react';
import './AdminFeatures.css';
import { PrintStubModal } from '../../components/PrintStubModal.jsx';
import {
  getCenterRoomName,
  useEvacuationCenters,
  isCenterMatch,
} from '../../lib/evacuationCenters.js';
import {
  getEventReliefStubRecords,
  getAllReliefStubs,
  getHouseholdReliefHistory,
  issueHouseholdStub,
  useEventRoomPlacements,
  useHouseholds,
} from '../../lib/householdService.js';
import { AdminFilterModal, AdminFilterBar } from '../../components/AdminFilterModal.jsx';
import { EventContext } from '../../context/eventContext.js';
import AdminSearchInput from '../../components/AdminSearchInput.jsx';
import { supabase } from '../../lib/supabase.js';
import { useAdminCenterFilter } from '../../hooks/useAdminCenterFilter.js';
import { useRegisterAdminRefresh } from '../../hooks/useRegisterAdminRefresh.js';
import { ADMIN_POLLING_INTERVAL_MS } from '../../lib/adminRefreshConfig.js';

const STATUSES = ['All Status', 'Issued', 'Pending'];
const RELIEF_CACHE_TTL_MS = 30_000;
let cachedAllStubRecords = { records: [], updatedAt: 0 };
const eventStubRecordsCache = new Map();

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

function upsertReliefStubRecord(records, nextRecord) {
  const recordIndex = records.findIndex((record) => (
    record.household_id === nextRecord.household_id &&
    record.event_id === nextRecord.event_id
  ));

  if (recordIndex === -1) return [...records, nextRecord];
  return records.map((record, index) => (
    index === recordIndex ? nextRecord : record
  ));
}

export default function ReliefGoodsStubs() {
  const { selectedEvent, isReadOnly } = useContext(EventContext);
  const selectedEventId = selectedEvent?.id;
  const { centers, refetch: refreshCenters } = useEvacuationCenters({
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const { filterCenter, setFilterCenter, defaultFilterCenter } = useAdminCenterFilter(centers);
  const { households, refresh: refreshHouseholds } = useHouseholds(centers, {
    fetchAll: true,
    memberDataMode: 'count',
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const { placements, refresh: refreshPlacements } = useEventRoomPlacements(
    selectedEvent?.id,
    { pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS }
  );
  const [filterRoom, setFilterRoom] = useState('All Rooms');
  const [filterStatus, setFilterStatus] = useState('All Status');
  const [search, setSearch] = useState('');
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [stubRecordState, setStubRecordState] = useState(() => {
    const cached = eventStubRecordsCache.get(selectedEventId);
    return { eventId: selectedEventId || null, records: cached?.records || [] };
  });
  const [stubErrorState, setStubErrorState] = useState({ eventId: null, message: '' });
  const [issuingHouseholdId, setIssuingHouseholdId] = useState(null);
  const [allStubsRecords, setAllStubsRecords] = useState(cachedAllStubRecords.records);
  const [selectedHistoryHousehold, setSelectedHistoryHousehold] = useState(null);
  const [householdReliefHistory, setHouseholdReliefHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [pageSize, setPageSize] = useState(5);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);

  const cachedEventStubRecords = eventStubRecordsCache.get(selectedEventId);
  const stubRecords = useMemo(
    () => stubRecordState.eventId === selectedEventId
      ? stubRecordState.records
      : cachedEventStubRecords?.records || [],
    [stubRecordState, selectedEventId, cachedEventStubRecords]
  );
  const stubError = stubErrorState.eventId === selectedEventId
    ? stubErrorState.message
    : '';

  useRegisterAdminRefresh(async () => {
    const requests = [getAllReliefStubs()];
    if (selectedEventId && selectedEventId !== 'default-active-event') {
      requests.push(getEventReliefStubRecords(selectedEventId));
    }

    const [allStubs, eventStubs] = await Promise.all(requests);
    cachedAllStubRecords = { records: allStubs, updatedAt: Date.now() };
    setAllStubsRecords(allStubs);
    if (eventStubs) {
      eventStubRecordsCache.set(selectedEventId, {
        records: eventStubs,
        updatedAt: Date.now(),
      });
      setStubRecordState({ eventId: selectedEventId, records: eventStubs });
      setStubErrorState({ eventId: selectedEventId, message: '' });
    }
    await Promise.all([
      refreshCenters(),
      refreshHouseholds(),
      refreshPlacements(),
    ]);
  });

  useEffect(() => {
    if (!stubRecordState.eventId) return;
    eventStubRecordsCache.set(stubRecordState.eventId, {
      records: stubRecordState.records,
      updatedAt: Date.now(),
    });
  }, [stubRecordState]);

  useEffect(() => {
    let isMounted = true;
    const fetchAllStubs = (force = false) => {
      if (
        !force &&
        cachedAllStubRecords.updatedAt &&
        Date.now() - cachedAllStubRecords.updatedAt < RELIEF_CACHE_TTL_MS
      ) {
        return;
      }
      getAllReliefStubs().then((stubs) => {
        cachedAllStubRecords = { records: stubs, updatedAt: Date.now() };
        if (isMounted) setAllStubsRecords(stubs);
      }).catch((error) => {
        console.error('Could not fetch relief stub records:', error);
      });
    };
    fetchAllStubs();

    const channelAll = supabase
      .channel('relief-stubs-global-count')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'relief_goods_stubs' },
        () => fetchAllStubs(true)
      )
      .subscribe();

    return () => {
      isMounted = false;
      supabase.removeChannel(channelAll);
    };
  }, []);

  useEffect(() => {
    if (!selectedEventId || selectedEventId === 'default-active-event') return undefined;

    let isSubscribed = true;
    const cached = eventStubRecordsCache.get(selectedEventId);

    const loadStubRecords = (force = false) => {
      if (
        !force &&
        cached?.updatedAt &&
        Date.now() - cached.updatedAt < RELIEF_CACHE_TTL_MS
      ) {
        return;
      }
      getEventReliefStubRecords(selectedEventId)
        .then((records) => {
          if (!isSubscribed) return;
          eventStubRecordsCache.set(selectedEventId, { records, updatedAt: Date.now() });
          setStubRecordState({ eventId: selectedEventId, records });
          setStubErrorState({ eventId: selectedEventId, message: '' });
        })
        .catch((error) => {
          if (!isSubscribed) return;
          setStubErrorState({
            eventId: selectedEventId,
            message: error.message || 'Could not load relief stub records.',
          });
        });
    };

    loadStubRecords();
    const channel = supabase
      .channel(`relief-stubs-${selectedEventId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'relief_goods_stubs',
          filter: `event_id=eq.${selectedEventId}`,
        },
        () => loadStubRecords(true)
      )
      .subscribe();

    return () => {
      isSubscribed = false;
      supabase.removeChannel(channel);
    };
  }, [selectedEventId]);

  const eventHouseholds = useMemo(() => {
    const latestPlacementsByHousehold = new Map();
    placements
      .filter((placement) => (
        placement.event_id === selectedEvent?.id &&
        placement.household_id
      ))
      .sort((left, right) => (
        (Date.parse(right.check_in_at || '') || 0) -
        (Date.parse(left.check_in_at || '') || 0)
      ))
      .forEach((placement) => {
        if (!latestPlacementsByHousehold.has(placement.household_id)) {
          latestPlacementsByHousehold.set(placement.household_id, placement);
        }
      });

    const placedHouseholds = [...latestPlacementsByHousehold.values()]
      .map((placement) => {
        const household = households.find((item) => item.id === placement.household_id);
        return household ? { ...household, placement } : null;
      })
      .filter(Boolean);

    const placedIds = new Set(placedHouseholds.map((household) => household.id));
    const directHouseholds = selectedEvent?.status === 'Active'
      ? households
        .filter((household) => (
          household.evacueeStatus === 'Active' &&
          household.centerId &&
          household.roomId &&
          household.room &&
          household.room.trim().toLowerCase() !== 'unassigned' &&
          !placedIds.has(household.id)
        ))
        .map((household) => ({
          ...household,
          placement: {
            event_id: selectedEvent.id,
            center_id: household.centerId,
            room_id: household.roomId,
            status: 'Evacuated',
            check_in_at: household.createdAt,
            check_out_at: null,
          },
        }))
      : [];

    const knownHouseholdIds = new Set([
      ...placedIds,
      ...directHouseholds.map((household) => household.id),
    ]);
    const householdsWithStubHistoryById = new Map();
    stubRecords.forEach((record) => {
      if (knownHouseholdIds.has(record.household_id)) return;
      knownHouseholdIds.add(record.household_id);
      const household = households.find((item) => item.id === record.household_id);
      if (!household) return;
      const historicalPlacement = placements.find((placement) => (
        placement.event_id === selectedEvent?.id &&
        placement.household_id === household.id
      ));
      householdsWithStubHistoryById.set(household.id, {
        ...household,
        placement: historicalPlacement || {
          event_id: selectedEvent?.id,
          center_id: household.centerId,
          room_id: household.roomId,
          status: household.evacueeStatus,
          check_in_at: household.createdAt,
          check_out_at: null,
        },
      });
    });
    const householdsWithStubHistory = [...householdsWithStubHistoryById.values()];

    return [...placedHouseholds, ...directHouseholds, ...householdsWithStubHistory];
  }, [placements, selectedEvent, households, stubRecords]);

  const reliefCountsByHousehold = useMemo(() => {
    const map = new Map();
    allStubsRecords.forEach((record) => {
      if (record.stub_issued) {
        map.set(record.household_id, (map.get(record.household_id) || 0) + 1);
      }
    });
    return map;
  }, [allStubsRecords]);

  const householdRows = useMemo(() => {
    const recordsByHousehold = new Map(
      stubRecords.map((record) => [record.household_id, record])
    );

    return eventHouseholds.map((household) => {
      const stubRecord = recordsByHousehold.get(household.id);
      const placementCenterId = household.placement?.center_id || household.centerId;
      const center = centers.find((item) => item.id === placementCenterId);
      const placedRoomName = getCenterRoomName(
        centers,
        placementCenterId,
        household.placement?.room_id
      );
      const currentRoomName = String(household.room || '').trim();
      return {
        ...household,
        centerName: center?.displayName || household.center || 'Unassigned Center',
        roomName: placedRoomName || (
          currentRoomName && currentRoomName.toLowerCase() !== 'unassigned'
            ? currentRoomName
            : 'Unassigned'
        ),
        stubCode: household.stubCode || stubRecord?.stub_code || '—',
        stubIssued: stubRecord
          ? Boolean(stubRecord.stub_issued)
          : Boolean(household.stubIssued),
        stubIssuedAt: stubRecord?.stub_issued_at || household.stubIssuedAt,
      };
    });
  }, [eventHouseholds, centers, stubRecords]);

  const filtered = useMemo(() => {
    return householdRows.filter((household) => {
      const matchCenter =
        filterCenter === 'All Centers' ||
        household.centerName === filterCenter ||
        isCenterMatch(household.centerName, filterCenter, centers);

      const matchRoom =
        filterRoom === 'All Rooms' ||
        household.roomName === filterRoom;

      const matchStatus =
        filterStatus === 'All Status' ||
        (filterStatus === 'Issued' && household.stubIssued) ||
        (filterStatus === 'Pending' && !household.stubIssued);

      const query = search.trim().toLowerCase();
      const matchSearch = !query || [
        household.name,
        household.householdCode,
        household.stubCode,
        household.centerName,
        household.roomName,
      ]
        .some((value) => String(value || '').toLowerCase().includes(query));

      return matchSearch && matchCenter && matchRoom && matchStatus;
    }).sort((a, b) =>
      (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true })
    );
  }, [householdRows, filterCenter, filterRoom, filterStatus, centers, search]);

  const totalPages = Math.ceil(filtered.length / pageSize) || 1;
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedHouseholds = filtered.slice(startIndex, startIndex + pageSize);

  const handleOpenHistory = async (household) => {
    setSelectedHistoryHousehold(household);
    setLoadingHistory(true);
    setHouseholdReliefHistory([]);
    setHistoryError('');
    try {
      const history = await getHouseholdReliefHistory(household.id);
      // If history is empty but current household is already marked as issued, synthesize current entry
      if (history.length === 0 && household.stubIssued) {
        history.push({
          stubCode: household.stubCode || '—',
          stubIssued: true,
          stubIssuedAt: household.stubIssuedAt || new Date().toISOString(),
          eventName: selectedEvent?.event_name || 'Operation Assistance',
          eventType: selectedEvent?.event_type || 'Disaster Event',
          centerName: household.centerName,
          roomName: household.roomName,
        });
      }
      setHouseholdReliefHistory(history);
    } catch (err) {
      console.warn('Error loading history:', err);
      setHouseholdReliefHistory([]);
      setHistoryError(err.message || 'Could not load relief assistance history.');
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleIssueStub = async (household) => {
    if (
      isReadOnly ||
      !selectedEventId ||
      selectedEventId === 'default-active-event' ||
      household.evacueeStatus !== 'Active' ||
      household.stubIssued
    ) return;
    setIssuingHouseholdId(household.id);
    setStubErrorState({ eventId: selectedEventId, message: '' });

    try {
      const result = await issueHouseholdStub(household.id, selectedEventId);
      const issuedRecord = {
        household_id: household.id,
        event_id: selectedEventId,
        stub_code: result.stub_code || household.stubCode,
        stub_issued: true,
        stub_issued_at: result.issuedAt || new Date().toISOString(),
      };
      const updatedEventRecords = upsertReliefStubRecord(stubRecords, issuedRecord);
      const updatedAllRecords = upsertReliefStubRecord(allStubsRecords, issuedRecord);

      setStubRecordState({ eventId: selectedEventId, records: updatedEventRecords });
      setAllStubsRecords(updatedAllRecords);
    } catch (error) {
      setStubErrorState({
        eventId: selectedEventId,
        message: error.message || 'Could not issue the relief stub.',
      });
    } finally {
      setIssuingHouseholdId(null);
    }
  };

  const formatIssuedAt = (date) => (
    date ? new Date(date).toLocaleString() : '—'
  );

  return (
    <div className="vin-feature-page">
      <header className="vin-feature-header">
        <div className="vin-feature-header-left">
          <span className="vin-feature-eyebrow">RELIEF DISTRIBUTION & ASSISTANCE</span>
          <h1 className="vin-feature-title">Relief Goods Stubs</h1>
          <p className="vin-feature-desc">
            Issue and track relief stubs for {selectedEvent?.event_name || 'the selected operation'}.
          </p>
        </div>
      </header>
      {isReadOnly && (
        <div role="status" style={{ padding: '10px 12px', borderRadius: 8, background: '#fffbeb', color: '#92400e', fontSize: '.84rem' }}>
          {selectedEvent
            ? 'Historical event selected — relief issuance is read-only.'
            : 'No active operation is selected — select an active operation to issue relief stubs.'}
        </div>
      )}
      {stubError && (
        <div role="alert" style={{ padding: '10px 12px', borderRadius: 8, background: '#fef2f2', color: '#b91c1c', fontSize: '.84rem' }}>
          {stubError}
        </div>
      )}

      <div className="vin-feature-content-card">
        <div className="vin-feature-toolbar">
          <AdminSearchInput
            placeholder="Search by household, stub, center, or room..."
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
                  setFilterCenter('All Centers');
                  setCurrentPage(1);
                },
              },
              filterRoom !== 'All Rooms' && {
                key: 'room',
                label: 'Room',
                value: filterRoom,
                onRemove: () => {
                  setFilterRoom('All Rooms');
                  setCurrentPage(1);
                },
              },
              filterStatus !== 'All Status' && {
                key: 'status',
                label: 'Status',
                value: filterStatus,
                onRemove: () => {
                  setFilterStatus('All Status');
                  setCurrentPage(1);
                },
              },
            ]}
          >
            <button
              type="button"
              className="vin-admin-print-all-btn"
              onClick={() => setIsPrintModalOpen(true)}
              title="Print relief goods QR stubs"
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
              <span>Print Stubs</span>
            </button>
          </AdminFilterBar>
        </div>

        <div
          className="vin-feature-table-wrap"
          role="region"
          aria-label="Relief goods stub records"
          tabIndex={0}
        >
        <table className="vin-feature-table vin-relief-stubs-table">
          <thead>
            <tr>
              <th>HOUSEHOLD</th>
              <th>CENTER</th>
              <th>ROOM</th>
              <th>HOUSEHOLD SIZE</th>
              <th>STUB CODE</th>
              <th>STATUS</th>
              <th>RELIEF RECEIVED</th>
              <th>ISSUED AT</th>
              <th>ACTION</th>
            </tr>
          </thead>
          <tbody>
            {paginatedHouseholds.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '40px', color: '#94a3b8' }}>
                  No households match the current operation and filters.
                </td>
              </tr>
            ) : (
              paginatedHouseholds.map((household) => (
                <tr key={household.id}>
                  <td>
                    <div style={{ fontWeight: 700, color: '#0f172a' }}>{household.name}</div>
                    <small style={{ color: '#64748b' }}>{household.householdCode}</small>
                  </td>
                  <td style={{ fontWeight: 600 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <Building size={15} color="#2563eb" />
                      {household.centerName}
                    </span>
                  </td>
                  <td style={{ fontWeight: 600, color: '#475569' }}>{household.roomName}</td>
                  <td>{household.familyCount} persons</td>
                  <td style={{ fontWeight: 600 }}>{household.stubCode}</td>
                  <td>
                    <span className={`vin-status-tag ${household.stubIssued ? 'active' : 'pending'}`}>
                      {household.stubIssued ? 'Issued' : 'Pending'}
                    </span>
                  </td>
                  <td>
                    {(() => {
                      const count = Math.max(
                        reliefCountsByHousehold.get(household.id) || 0,
                        household.stubIssued ? 1 : 0
                      );
                      return count > 0 ? (
                        <button
                          type="button"
                          className="vin-relief-history-badge-btn"
                          onClick={() => handleOpenHistory(household)}
                          title="Click to view complete relief history"
                        >
                          <History size={13} />
                          <span>{count} {count === 1 ? 'Pack' : 'Packs'}</span>
                        </button>
                      ) : (
                        <span className="vin-relief-count-zero" title="No relief issued yet">
                          0 Received
                        </span>
                      );
                    })()}
                  </td>
                  <td>
                    {household.stubIssuedAt ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Clock3 size={14} color="#64748b" />
                        {formatIssuedAt(household.stubIssuedAt)}
                      </span>
                    ) : '—'}
                  </td>
                  <td>
                    <div className="vin-relief-stub-actions">
                      {household.stubIssued ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#15803d', fontWeight: 700 }}>
                          <CircleCheck size={16} />
                          Issued
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="vin-btn-submit"
                          onClick={() => handleIssueStub(household)}
                          disabled={
                            isReadOnly ||
                            issuingHouseholdId === household.id ||
                            !selectedEventId ||
                            selectedEventId === 'default-active-event' ||
                            household.evacueeStatus !== 'Active'
                          }
                          title={
                            isReadOnly
                              ? selectedEvent
                                ? 'Relief stubs can only be issued in the active operation.'
                                : 'Select an active operation before issuing relief stubs.'
                              : household.evacueeStatus !== 'Active'
                                ? 'Relief stubs can only be issued to active households.'
                              : 'Issue a relief stub for this household.'
                          }
                          aria-label={`Issue relief stub for ${household.name}`}
                        >
                          {issuingHouseholdId === household.id ? 'Issuing…' : 'Issue stub'}
                        </button>
                      )}

                      <button
                        type="button"
                        className="vin-btn-view-relief-history"
                        onClick={() => handleOpenHistory(household)}
                        title="View relief assistance history"
                        aria-label={`View relief assistance history for ${household.name}`}
                      >
                        <History size={14} />
                        <span>History</span>
                      </button>

                    </div>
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

      {/* ── Household Relief Assistance History Modal ── */}
      {selectedHistoryHousehold && (
        <div
          className="vin-history-modal-overlay"
          onClick={() => setSelectedHistoryHousehold(null)}
        >
          <div
            className="vin-history-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="vin-history-modal-header">
              <div className="vin-history-modal-title-group">
                <h2 className="vin-history-modal-title">
                  <PackageCheck size={22} color="#7c3aed" />
                  Relief Assistance History
                </h2>
                <p className="vin-history-modal-subtitle">
                  Historical log of relief goods, stubs, and assistance issued to this household.
                </p>
              </div>
              <button
                type="button"
                className="vin-history-modal-close-btn"
                onClick={() => setSelectedHistoryHousehold(null)}
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="vin-history-modal-body">
              {/* Profile & Total Stat Card */}
              <div className="vin-history-summary-grid">
                <div className="vin-history-hh-details">
                  <span className="vin-history-hh-name">
                    {selectedHistoryHousehold.name}
                  </span>
                  <div className="vin-history-hh-meta">
                    <span><strong>Code:</strong> {selectedHistoryHousehold.householdCode}</span>
                    <span>•</span>
                    <span><strong>Center:</strong> {selectedHistoryHousehold.centerName}</span>
                    <span>•</span>
                    <span><strong>Room:</strong> {selectedHistoryHousehold.roomName}</span>
                    <span>•</span>
                    <span><strong>Family Size:</strong> {selectedHistoryHousehold.familyCount} members</span>
                  </div>
                </div>

                <div className="vin-history-stat-badge">
                  <span className="vin-history-stat-count">
                    {householdReliefHistory.filter((h) => h.stubIssued).length}
                  </span>
                  <span className="vin-history-stat-label">Relief Received</span>
                </div>
              </div>

              {/* History Table or Empty State */}
              {loadingHistory ? (
                <div style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
                  Loading relief distribution history…
                </div>
              ) : historyError ? (
                <div role="alert" style={{ textAlign: 'center', padding: '24px', color: '#b91c1c' }}>
                  {historyError}
                </div>
              ) : householdReliefHistory.length === 0 ? (
                <div className="vin-history-empty">
                  <PackageOpen size={36} color="#94a3b8" />
                  <p style={{ margin: 0, fontWeight: 700, color: '#334155' }}>
                    No Relief Goods Issued Yet
                  </p>
                  <small style={{ color: '#64748b' }}>
                    This household has not received any relief goods stubs in recorded operations.
                  </small>
                </div>
              ) : (
                <div className="vin-history-table-wrap">
                  <table className="vin-history-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>DISASTER OPERATION</th>
                        <th>EVACUATION CENTER / ROOM</th>
                        <th>STUB CODE</th>
                        <th>DATE & TIME ISSUED</th>
                        <th>STATUS</th>
                      </tr>
                    </thead>
                    <tbody>
                      {householdReliefHistory.map((item, idx) => (
                        <tr key={item.stubCode + idx}>
                          <td style={{ fontWeight: 700, color: '#6d28d9' }}>
                            #{householdReliefHistory.length - idx}
                          </td>
                          <td>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>
                              {item.eventName}
                            </div>
                            <small style={{ color: '#64748b' }}>{item.eventType}</small>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600, color: '#334155' }}>
                              {item.centerName}
                            </div>
                            <small style={{ color: '#64748b' }}>{item.roomName}</small>
                          </td>
                          <td style={{ fontWeight: 700, color: '#0f172a' }}>
                            {item.stubCode}
                          </td>
                          <td>
                            {item.stubIssuedAt ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#475569' }}>
                                <Clock3 size={13} color="#64748b" />
                                {formatIssuedAt(item.stubIssuedAt)}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>
                            <span className={`vin-status-tag ${item.stubIssued ? 'active' : 'pending'}`}>
                              {item.stubIssued ? (
                                <>
                                  <CircleCheck size={13} />
                                  Issued
                                </>
                              ) : (
                                'Pending'
                              )}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="vin-history-modal-footer">
              <button
                type="button"
                className="vin-btn-cancel"
                onClick={() => setSelectedHistoryHousehold(null)}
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
          isOpen={showFilterModal}
          title="Filter Relief Stubs"
          statusOptions={STATUSES.map((s) => ({ id: s, label: s }))}
          statusValue={filterStatus}
          centerValue={filterCenter}
          defaultCenterValue={defaultFilterCenter}
          roomValue={filterRoom}
          centersList={centers}
          resultCount={filtered.length}
          onApply={({ status, center, room }) => {
            setFilterStatus(status);
            setFilterCenter(center);
            setFilterRoom(room);
            setCurrentPage(1);
          }}
          onClose={() => setShowFilterModal(false)}
        />
      )}

      {/* ── PRINT RELIEF STUBS MODAL ── */}
      {isPrintModalOpen && (
        <PrintStubModal
          isOpen={isPrintModalOpen}
          onClose={() => setIsPrintModalOpen(false)}
          selectedEvent={selectedEvent}
          centers={centers}
        />
      )}
    </div>
  );
}
