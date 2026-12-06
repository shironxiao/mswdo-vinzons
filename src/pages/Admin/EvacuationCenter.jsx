import { useState, useMemo, useContext } from 'react';
import {
  MapPin, Plus, X, ChevronLeft, ChevronRight,
  Building, Edit3, DoorOpen, Save, Info,
  Trash2, ChevronDown, ChevronUp,
} from 'lucide-react';
import './EvacuationCenter.css';
import './AdminFeatures.css';
import {
  useEvacuationCenters,
  createEvacuationCenter,
  deleteEvacuationCenter,
  updateEvacuationCenter,
} from '../../lib/evacuationCenters.js';
import { AdminFilterModal, AdminFilterBar } from '../../components/AdminFilterModal.jsx';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import {
  getEventRoomPlacementsWithHouseholdFallback,
  getHouseholdRoomOccupancy,
  useEventRoomPlacements,
  useHouseholds,
} from '../../lib/householdService.js';
import { createRoom, updateRoomCapacity, deleteRoom, useRooms } from '../../lib/roomService.js';
import { EventContext } from '../../context/eventContext.js';
import AdminSearchInput from '../../components/AdminSearchInput.jsx';
import { useRegisterAdminRefresh } from '../../hooks/useRegisterAdminRefresh.js';
import { ADMIN_POLLING_INTERVAL_MS } from '../../lib/adminRefreshConfig.js';

function getPaginationItems(currentPage, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }
  if (currentPage <= 4) {
    return [1, 2, 3, 4, 5, '...', totalPages];
  }
  if (currentPage >= totalPages - 3) {
    return [1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, '...', currentPage - 1, currentPage, currentPage + 1, '...', totalPages];
}

export default function EvacuationCenter() {
  const { selectedEvent } = useContext(EventContext);
  const {
    centers: dbCenters,
    loading: centersLoading,
    error: centersError,
    isUsingCachedData,
    refetch,
  } = useEvacuationCenters({
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const { households, refresh: refreshHouseholds } = useHouseholds(dbCenters, {
    fetchAll: true,
    memberDataMode: 'room',
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const { rooms: databaseRooms, refresh: refreshRooms } = useRooms(dbCenters, {
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const { placements, refresh: refreshPlacements } = useEventRoomPlacements(
    selectedEvent?.id,
    { pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS }
  );
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('All Status');
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 5;

  useRegisterAdminRefresh(async () => {
    await Promise.all([
      refetch(),
      refreshHouseholds(),
      refreshRooms(),
      refreshPlacements(),
    ]);
  });

  const [selectedCenter, setSelectedCenter] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [centerCreateError, setCenterCreateError] = useState('');
  const [formData, setFormData] = useState({
    name: '',
    location: '',
  });
  const [roomCountInput, setRoomCountInput] = useState('3');
  const [capacityPerRoomInput, setCapacityPerRoomInput] = useState('30');
  const [roomsList, setRoomsList] = useState([
    { id: '1', name: 'Room 1', capacity: 30 },
    { id: '2', name: 'Room 2', capacity: 30 },
    { id: '3', name: 'Room 3', capacity: 30 },
  ]);
  const [showRoomCustomize, setShowRoomCustomize] = useState(false);

  const getCode = (name = '') => {
    return name
      .replace(/[^a-zA-Z\s]/g, '')
      .split(' ')
      .filter(Boolean)
      .slice(0, 3)
      .map((w) => w[0].toUpperCase())
      .join('');
  };

  const getCenterStatus = (center) => {
    const totalCap = center.capacity || (center.total_rooms * 25);
    const totalOcc = (center.rooms || []).reduce((sum, r) => sum + (r.occupied || 0), 0);
    if (totalOcc === 0) return 'Empty';
    if (totalOcc >= totalCap) return 'Occupied';
    return 'Available';
  };

  const centers = useMemo(() => {
    const activePlacements = getEventRoomPlacementsWithHouseholdFallback(
      placements,
      households,
      selectedEvent
    ).filter((placement) => placement.status === 'Evacuated');

    return dbCenters.map((center) => {
      const rooms = (center.rooms || []).map((room) => {
        const databaseRoom = databaseRooms.find((item) =>
          item.centerId === center.id &&
          (item.roomName === room.id || item.roomName === room.name)
        );
        const occupied = databaseRoom
          ? activePlacements
              .filter((placement) => placement.center_id === center.id)
              .reduce((sum, placement) => {
                const household = households.find((item) => item.id === placement.household_id);
                return sum + getHouseholdRoomOccupancy(
                  household,
                  databaseRoom.id,
                  room.name || room.id,
                  placement.room_id,
                  placement.room?.room_name || placement.room_name || household?.room
                );
              }, 0)
          : 0;
        return {
          ...room,
          databaseRoomId: databaseRoom?.id,
          capacity: databaseRoom?.capacity || room.capacity,
          occupied,
        };
      });
      return {
        ...center,
        capacity: rooms.reduce((sum, room) => sum + (Number(room.capacity) || 0), 0),
        rooms,
      };
    });
  }, [dbCenters, databaseRooms, households, placements, selectedEvent?.id, selectedEvent?.status]);
  const selectedCenterData = selectedCenter
    ? centers.find((center) => center.id === selectedCenter.id) || selectedCenter
    : null;

  /* Filter and dynamic alphabetical sorting */
  const filtered = useMemo(() => {
    return centers
      .filter((center) => {
        const q = search.trim().toLowerCase();
        const matchSearch =
          !q ||
          (center.name && center.name.toLowerCase().includes(q)) ||
          (center.displayName && center.displayName.toLowerCase().includes(q)) ||
          (center.location && center.location.toLowerCase().includes(q));

        const status = getCenterStatus(center);
        const matchStatus =
          filterStatus === 'All Status' ||
          (filterStatus === 'Available' && status === 'Available') ||
          (filterStatus === 'Occupied' && status === 'Occupied') ||
          (filterStatus === 'Empty' && status === 'Empty');

        return matchSearch && matchStatus;
      })
      .sort((a, b) =>
        (a.displayName || a.name || '').localeCompare(
          b.displayName || b.name || '',
          undefined,
          { sensitivity: 'base', numeric: true }
        )
      );
  }, [centers, search, filterStatus]);

  const totalPages = Math.ceil(filtered.length / pageSize) || 1;
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedCenters = filtered.slice(startIndex, startIndex + pageSize);

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleRoomCountChange = (val) => {
    setRoomCountInput(val);
    const count = parseInt(val, 10);
    if (!isNaN(count) && count >= 1 && count <= 100) {
      const cap = parseInt(capacityPerRoomInput, 10) || 30;
      setRoomsList((prev) => {
        const next = [];
        for (let i = 1; i <= count; i++) {
          const existing = prev[i - 1];
          next.push({
            id: String(i),
            name: existing?.name || `Room ${i}`,
            capacity: existing?.capacity || cap,
          });
        }
        return next;
      });
    }
  };

  const handleCapacityPerRoomChange = (val) => {
    setCapacityPerRoomInput(val);
    const cap = parseInt(val, 10);
    if (!isNaN(cap) && cap >= 1) {
      setRoomsList((prev) =>
        prev.map((r) => ({
          ...r,
          capacity: cap,
        }))
      );
    }
  };

  const handleRoomNameChange = (index, newName) => {
    setRoomsList((prev) =>
      prev.map((r, i) => (i === index ? { ...r, name: newName } : r))
    );
  };

  const handleIndividualCapacityChange = (index, newCap) => {
    const val = parseInt(newCap, 10);
    setRoomsList((prev) =>
      prev.map((r, i) => (i === index ? { ...r, capacity: isNaN(val) ? '' : val } : r))
    );
  };

  const handleAddOneRoom = () => {
    const nextNum = roomsList.length + 1;
    const cap = parseInt(capacityPerRoomInput, 10) || 30;
    const nextList = [
      ...roomsList,
      { id: String(nextNum), name: `Room ${nextNum}`, capacity: cap },
    ];
    setRoomsList(nextList);
    setRoomCountInput(String(nextList.length));
  };

  const handleRemoveRoom = (index) => {
    if (roomsList.length <= 1) return;
    const nextList = roomsList.filter((_, i) => i !== index);
    setRoomsList(nextList);
    setRoomCountInput(String(nextList.length));
  };

  const totalCalculatedCapacity = roomsList.reduce(
    (sum, r) => sum + (Number(r.capacity) || 0),
    0
  );

  const handleAddCenter = async (e) => {
    e.preventDefault();
    if (!formData.name.trim()) return;

    for (const r of roomsList) {
      const c = Number(r.capacity);
      if (!Number.isInteger(c) || c < 1) {
        setCenterCreateError(`Please enter a valid capacity for all rooms.`);
        return;
      }
    }

    setCenterCreateError('');
    try {
      await createEvacuationCenter({
        name: formData.name.trim(),
        location: formData.location.trim(),
        total_rooms: roomsList.length,
        capacity: totalCalculatedCapacity,
        rooms: roomsList,
      });
      await refetch();
      setFormData({ name: '', location: '' });
      setRoomCountInput('3');
      setCapacityPerRoomInput('30');
      setRoomsList([
        { id: '1', name: 'Room 1', capacity: 30 },
        { id: '2', name: 'Room 2', capacity: 30 },
        { id: '3', name: 'Room 3', capacity: 30 },
      ]);
      setShowRoomCustomize(false);
      setIsModalOpen(false);
      setCurrentPage(1);
    } catch (err) {
      console.error('Could not create evacuation center and rooms:', err);
      setCenterCreateError(err.message || 'Could not save this evacuation center. Please try again.');
    }
  };

  return (
    <div className="vin-evac-page">
      {/* Header section */}
      <header className="vin-evac-header">
        <div className="vin-evac-header-text">
          <span className="vin-evac-eyebrow">OPERATION REGISTRY</span>
          <h1 className="vin-evac-title">Evacuation Centers</h1>
          <p className="vin-evac-desc">
            Live room capacity based on active placements for {selectedEvent?.event_name || 'the selected operation'}.
          </p>
        </div>

        <button
          type="button"
          className="vin-add-center-btn"
          onClick={() => setIsModalOpen(true)}
        >
          <Plus size={18} strokeWidth={2.5} />
          <span>Add Center</span>
        </button>
      </header>

      {/* Filter and Search Toolbar */}
      <div className="vin-feature-toolbar" style={{ marginTop: -8 }}>
        <AdminSearchInput
          placeholder="Search by center name or location..."
          value={search}
          onChange={(value) => {
            setSearch(value);
            setCurrentPage(1);
          }}
        />

        <AdminFilterBar
          hasActiveFilters={filterStatus !== 'All Status'}
          onOpenFilters={() => setShowFilterModal(true)}
          activeChips={[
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
        />
      </div>

      {centersError && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 16,
            padding: '12px 16px',
            border: '1px solid #fecaca',
            borderRadius: 10,
            background: '#fef2f2',
            color: '#7f1d1d',
          }}
        >
          <span>
            {isUsingCachedData
              ? 'Could not reach Supabase. Showing saved center data, which may be outdated.'
              : `Could not load current evacuation-center data: ${centersError.message || 'Unknown Supabase error.'}`}
          </span>
          <button
            type="button"
            onClick={() => { void refetch(); }}
            disabled={centersLoading}
            style={{
              minHeight: 44,
              padding: '8px 14px',
              border: '1px solid #b91c1c',
              borderRadius: 8,
              background: '#fff',
              color: '#7f1d1d',
              fontWeight: 600,
              cursor: centersLoading ? 'wait' : 'pointer',
              flexShrink: 0,
            }}
          >
            {centersLoading ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      )}

      {/* Grid of Evacuation Center Cards */}
      <div className="vin-centers-grid">
        {paginatedCenters.map((center) => {
          const status = getCenterStatus(center);
          const totalCap = center.capacity || (center.total_rooms * 25);
          const totalOcc = (center.rooms || []).reduce((sum, r) => sum + (r.occupied || 0), 0);

          let badgeCls = 'available';
          if (status === 'Occupied') badgeCls = 'occupied';
          else if (status === 'Empty') badgeCls = 'empty';

          return (
            <div key={center.id} className="vin-center-card">
              {/* Top Badges */}
              <div className="vin-card-badges">
                <span className="vin-code-badge">{getCode(center.displayName || center.name)}</span>
                <span className={`vin-active-pill ${badgeCls}`}>
                  <span className="vin-active-dot" />
                  {status}
                </span>
              </div>

              {/* Name & Location */}
              <h2 className="vin-center-name">{center.displayName || center.name}</h2>
              <div className="vin-center-location">
                <MapPin size={14} className="vin-loc-icon" />
                <span>{center.location}</span>
              </div>

              {/* Statistics */}
              <div className="vin-center-stats">
                <div className="vin-stat-block">
                  <span className="vin-stat-number">{center.total_rooms}</span>
                  <span className="vin-stat-label">Total Rooms</span>
                </div>
                <div className="vin-stat-block">
                  <span className="vin-stat-number">{totalCap}</span>
                  <span className="vin-stat-label">Capacity</span>
                </div>
                <div className="vin-stat-block">
                  <span className="vin-stat-number">{totalOcc}</span>
                  <span className="vin-stat-label">Occupants</span>
                </div>
              </div>

              {/* View Details Button */}
              <button
                type="button"
                className="vin-view-btn"
                onClick={() => setSelectedCenter(center)}
              >
                View center details &gt;
              </button>
            </div>
          );
        })}

        {paginatedCenters.length === 0 && !centersLoading && !centersError && (
          <div style={{ gridColumn: '1 / -1', padding: '48px 24px', textAlign: 'center', background: '#fff', borderRadius: '16px', border: '1px solid #e2e8f0', color: '#64748b' }}>
            {centers.length === 0
              ? 'No evacuation centers are currently saved in this Supabase project.'
              : 'No evacuation centers match the current search or filters.'}
          </div>
        )}
        {paginatedCenters.length === 0 && centersLoading && (
          <div
            role="status"
            style={{
              gridColumn: '1 / -1',
              padding: '48px 24px',
              textAlign: 'center',
              background: '#fff',
              borderRadius: 16,
              border: '1px solid #e2e8f0',
              color: '#64748b',
            }}
          >
            Loading evacuation centers…
          </div>
        )}
      </div>

      {/* Pagination Controls */}
      {filtered.length > 0 && (
        <div className="vin-admin-pagination">
          <span className="vin-pagination-info">
            Showing <strong>{startIndex + 1}</strong>–<strong>{Math.min(startIndex + pageSize, filtered.length)}</strong> of <strong>{filtered.length}</strong> evacuation centers
          </span>

          <div className="vin-pagination-btns">
            <button
              type="button"
              className="vin-page-nav-btn"
              disabled={currentPage === 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              aria-label="Previous page"
            >
              <ChevronLeft size={16} />
              <span>Previous</span>
            </button>

            <div className="vin-page-numbers">
              {getPaginationItems(currentPage, totalPages).map((item, index) => {
                if (item === '...') {
                  return (
                    <span key={`dots-${index}`} className="vin-page-ellipsis" aria-hidden="true">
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
                    aria-current={pageNum === currentPage ? 'page' : undefined}
                    onClick={() => setCurrentPage(pageNum)}
                  >
                    {pageNum}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="vin-page-nav-btn"
              disabled={currentPage === totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              aria-label="Next page"
            >
              <span>Next</span>
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Add Center Modal (Direct Supabase Sync) */}
      {isModalOpen && (
        <div className="vin-modal-overlay" onClick={() => setIsModalOpen(false)}>
          <div className="vin-modal-content vin-modal-content-wide" onClick={(e) => e.stopPropagation()}>
            <div className="vin-modal-header">
              <div>
                <h2 className="vin-modal-title">Add Evacuation Center</h2>
                <span style={{ fontSize: '0.8rem', color: '#64748b' }}>
                  Easily configure facility details, room count &amp; capacities
                </span>
              </div>
              <button
                type="button"
                className="vin-modal-close"
                onClick={() => setIsModalOpen(false)}
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleAddCenter}>
              <div className="vin-form-group">
                <label className="vin-form-label">Center Name</label>
                <input
                  type="text"
                  name="name"
                  placeholder="e.g. Vinzons Sports Complex"
                  className="vin-form-input"
                  value={formData.name}
                  onChange={handleInputChange}
                  required
                />
              </div>

              <div className="vin-form-group">
                <label className="vin-form-label">Location / Barangay</label>
                <input
                  type="text"
                  name="location"
                  placeholder="e.g. Brgy. Sto. Domingo, Vinzons"
                  className="vin-form-input"
                  value={formData.location}
                  onChange={handleInputChange}
                  required
                />
              </div>

              {/* Number of Rooms and Capacity per Room */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div className="vin-form-group">
                  <label className="vin-form-label">Number of Rooms</label>
                  <input
                    type="number"
                    min="1"
                    max="100"
                    placeholder="3"
                    className="vin-form-input"
                    value={roomCountInput}
                    onChange={(e) => handleRoomCountChange(e.target.value)}
                    required
                  />
                </div>
                <div className="vin-form-group">
                  <label className="vin-form-label">Capacity per Room (Persons)</label>
                  <input
                    type="number"
                    min="1"
                    placeholder="30"
                    className="vin-form-input"
                    value={capacityPerRoomInput}
                    onChange={(e) => handleCapacityPerRoomChange(e.target.value)}
                    required
                  />
                </div>
              </div>

              {/* Live Calculation Summary Card */}
              <div className="vin-calc-summary-card">
                <div className="vin-calc-summary-left">
                  <span className="vin-calc-summary-title">Total Center Capacity</span>
                  <span className="vin-calc-summary-formula">
                    {roomsList.length} room{roomsList.length !== 1 ? 's' : ''} &times; ~{Math.round(totalCalculatedCapacity / Math.max(1, roomsList.length))} capacity
                  </span>
                </div>
                <div>
                  <div className="vin-calc-summary-total">
                    {totalCalculatedCapacity} <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>persons</span>
                  </div>
                  <div className="vin-calc-summary-sub">Automatic calculation</div>
                </div>
              </div>

              {/* Toggle to customize room names / individual capacities */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <button
                  type="button"
                  className="vin-room-toggle-btn"
                  onClick={() => setShowRoomCustomize(!showRoomCustomize)}
                >
                  <DoorOpen size={15} />
                  <span>{showRoomCustomize ? 'Hide Room Customization' : 'Customize Room Names & Capacities'}</span>
                  {showRoomCustomize ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {showRoomCustomize && (
                  <button
                    type="button"
                    className="vin-room-toggle-btn"
                    onClick={handleAddOneRoom}
                    style={{ color: '#7c3aed' }}
                  >
                    <Plus size={14} />
                    <span>Add Room</span>
                  </button>
                )}
              </div>

              {/* Collapsible Individual Room List */}
              {showRoomCustomize && (
                <div className="vin-add-rooms-list">
                  {roomsList.map((room, idx) => (
                    <div key={idx} className="vin-add-room-item-row">
                      <div className="vin-add-room-item-badge">
                        <DoorOpen size={13} color="#7c3aed" />
                        <span>Room {idx + 1}</span>
                      </div>
                      <input
                        type="text"
                        className="vin-add-room-item-name"
                        placeholder={`Room ${idx + 1}`}
                        value={room.name}
                        onChange={(e) => handleRoomNameChange(idx, e.target.value)}
                      />
                      <div className="vin-add-room-item-cap-box">
                        <span>Cap:</span>
                        <input
                          type="number"
                          min="1"
                          className="vin-add-room-item-cap"
                          value={room.capacity}
                          onChange={(e) => handleIndividualCapacityChange(idx, e.target.value)}
                          required
                        />
                      </div>
                      {roomsList.length > 1 && (
                        <button
                          type="button"
                          className="vin-add-room-item-del"
                          onClick={() => handleRemoveRoom(idx)}
                          title="Remove this room"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {centerCreateError && (
                <p role="alert" style={{ color: '#b91c1c', fontSize: '.85rem' }}>
                  {centerCreateError}
                </p>
              )}

              <div className="vin-modal-actions">
                <button
                  type="button"
                  className="vin-btn-cancel"
                  onClick={() => setIsModalOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="vin-btn-submit">
                  Save Evacuation Center
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* ── Mobile-Style Filter Modal ── */}
      <AdminFilterModal
        isOpen={showFilterModal}
        title="Filter Centers"
        hideCenter={true}
        statusOptions={[
          { id: 'All Status', label: 'All Status' },
          { id: 'Available', label: 'Available' },
          { id: 'Occupied', label: 'Occupied' },
          { id: 'Empty', label: 'Empty' },
        ]}
        statusValue={filterStatus}
        resultCount={filtered.length}
        onApply={({ status }) => {
          setFilterStatus(status);
          setCurrentPage(1);
        }}
        onClose={() => setShowFilterModal(false)}
      />

      {/* ── Center Details & Room Renaming Pop-up Modal ── */}
      {selectedCenter && (
        <CenterDetailsModal
          center={selectedCenterData}
          databaseRooms={databaseRooms}
          centersList={dbCenters}
          onClose={() => setSelectedCenter(null)}
          onSaveSuccess={async () => {
            if (refetch) await refetch();
            await refreshRooms();
          }}
          onDeleteSuccess={async () => {
            if (refetch) await refetch();
            await refreshRooms();
          }}
        />
      )}
    </div>
  );
}

/* ──────────────────────────────────────────────
   Center Details & Room Management Modal
   ────────────────────────────────────────────── */
function CenterDetailsModal({
  center,
  databaseRooms,
  centersList,
  onClose,
  onSaveSuccess,
  onDeleteSuccess,
}) {
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'edit'
  const [isSaving, setIsSaving] = useState(false);
  const [isDeletingCenter, setIsDeletingCenter] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showSaveSuccess, setShowSaveSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [form, setForm] = useState({
    name: center.displayName || center.name || '',
    location: center.location || '',
    total_rooms: String(center.total_rooms || (center.rooms || []).length || 1),
  });

  const [roomCapacities, setRoomCapacities] = useState(() => {
    const map = {};
    (center.rooms || []).forEach((room) => {
      map[room.id] = String(room.capacity || 25);
    });
    return map;
  });

  const [roomNames, setRoomNames] = useState(() => {
    const map = {};
    (center.rooms || []).forEach((r) => {
      map[r.id] = r.name || r.id;
    });
    return map;
  });

  const [batchCount, setBatchCount] = useState('1');
  const [batchCap, setBatchCap] = useState('30');
  const [deletingRoomId, setDeletingRoomId] = useState(null); // roomId string being confirmed

  const roomCountNum = Math.max(1, Number(form.total_rooms) || 1);
  const currentRoomIds = Array.from({ length: roomCountNum }, (_, i) => `Room ${i + 1}`);

  const getRoomCapacity = (roomId, index) => (
    Number(roomCapacities[roomId]) || center.rooms?.[index]?.capacity || 25
  );
  const totalCap = currentRoomIds.reduce(
    (sum, roomId, index) => sum + getRoomCapacity(roomId, index),
    0
  );
  const totalOcc = (center.rooms || []).reduce((sum, r) => sum + (r.occupied || 0), 0);
  const availableSlots = Math.max(0, totalCap - totalOcc);
  const occPct = totalCap > 0 ? Math.min(100, Math.round((totalOcc / totalCap) * 100)) : 0;

  const handleBatchAddRooms = () => {
    const count = parseInt(batchCount, 10);
    const cap = parseInt(batchCap, 10);
    if (isNaN(count) || count < 1 || isNaN(cap) || cap < 1) return;

    let nextNumber = roomCountNum;
    const newNames = { ...roomNames };
    const newCaps = { ...roomCapacities };

    for (let i = 0; i < count; i++) {
      nextNumber += 1;
      const roomId = `Room ${nextNumber}`;
      newNames[roomId] = roomId;
      newCaps[roomId] = String(cap);
    }

    setForm((prev) => ({ ...prev, total_rooms: String(nextNumber) }));
    setRoomNames(newNames);
    setRoomCapacities(newCaps);
  };

  const handleRoomNameChange = (roomId, newName) => {
    setRoomNames((prev) => ({
      ...prev,
      [roomId]: newName,
    }));
  };

  const handleRoomCapacityChange = (roomId, value) => {
    setRoomCapacities((prev) => ({
      ...prev,
      [roomId]: value,
    }));
  };

  // Remove a room row from the edit form; if it exists in DB, delete it too
  const handleDeleteRoom = async (roomId, index) => {
    if (roomCountNum <= 1) return; // keep at least 1 room

    // Check if this room exists in the database
    const databaseRoom = databaseRooms.find((item) => (
      item.centerId === center.id &&
      (item.roomName === roomId || item.roomName === roomNames[roomId])
    ));

    const roomOcc = center.rooms?.[index]?.occupied || 0;
    if (roomOcc > 0) {
      setErrorMsg(`Cannot delete "${roomNames[roomId] || roomId}" — it still has ${roomOcc} evacuee(s). Please transfer them first.`);
      return;
    }

    setIsSaving(true);
    setErrorMsg('');
    try {
      if (databaseRoom) {
        await deleteRoom(databaseRoom.id, {
          centerId: center.id,
          roomCapacity: databaseRoom.capacity,
        });
      }

      // Remove from local form state — rebuild room IDs, names, capacities
      const newTotal = roomCountNum - 1;
      const newNames = {};
      const newCaps = {};
      let newIdx = 1;
      for (let i = 0; i < roomCountNum; i++) {
        if (i === index) continue;
        const oldId = `Room ${i + 1}`;
        const newId = `Room ${newIdx}`;
        newNames[newId] = roomNames[oldId] || oldId;
        newCaps[newId] = roomCapacities[oldId] || String(getRoomCapacity(oldId, i));
        newIdx++;
      }
      setRoomNames(newNames);
      setRoomCapacities(newCaps);
      setForm((prev) => ({ ...prev, total_rooms: String(newTotal) }));
      if (onSaveSuccess) await onSaveSuccess();
    } catch (err) {
      console.error('Failed to delete room:', err);
      setErrorMsg('Failed to delete room. Please try again.');
    } finally {
      setIsSaving(false);
      setDeletingRoomId(null);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setIsSaving(true);
    setErrorMsg('');

    try {
      await Promise.all(currentRoomIds.map(async (roomId, index) => {
        const capacity = Number(roomCapacities[roomId] ?? getRoomCapacity(roomId, index));
        if (!Number.isInteger(capacity) || capacity < 1) {
          throw new Error(`Enter a valid capacity for ${roomId}.`);
        }

        const room = center.rooms?.[index];
        const databaseRoom = databaseRooms.find((item) => (
          item.id === room?.databaseRoomId ||
          (
            item.centerId === center.id &&
            (item.roomName === roomId || item.roomName === roomNames[roomId])
          )
        ));

        if (databaseRoom) {
          await updateRoomCapacity(databaseRoom.id, capacity);
        } else {
          await createRoom({
            centerId: center.id,
            roomName: roomId,
            capacity,
          }, centersList);
        }
      }));

      await updateEvacuationCenter(center.id, {
        name: form.name,
        location: form.location,
        total_rooms: roomCountNum,
        capacity: totalCap,
        room_names: roomNames,
        room_capacities: Object.fromEntries(currentRoomIds.map((roomId, index) => [
          roomId,
          getRoomCapacity(roomId, index),
        ])),
      });

      if (onSaveSuccess) {
        await onSaveSuccess();
      }
      setShowSaveSuccess(true);
    } catch (err) {
      console.error('Failed to update center:', err);
      setErrorMsg('Failed to save changes. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteCenter = async () => {
    if (isDeletingCenter) return;
    setIsDeletingCenter(true);
    setErrorMsg('');
    try {
      await deleteEvacuationCenter(center.id);
      setShowDeleteConfirm(false);
      if (onDeleteSuccess) await onDeleteSuccess();
      onClose();
    } catch (err) {
      console.error('Failed to delete evacuation center:', err);
      setErrorMsg(err.message || 'Failed to delete evacuation center. Please try again.');
      setShowDeleteConfirm(false);
    } finally {
      setIsDeletingCenter(false);
    }
  };

  return (
    <>
      <div className="vin-modal-overlay" onClick={onClose}>
        <div className="vin-center-details-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="vin-center-details-header">
          <div>
            <span className="vin-center-modal-eyebrow">FACILITY DETAILS &amp; ROOM MANAGEMENT</span>
            <h2 className="vin-center-modal-name">
              <Building size={20} color="#7c3aed" />
              <span>{center.displayName || center.name}</span>
            </h2>
            <div className="vin-center-modal-location">
              <MapPin size={14} color="#64748b" />
              <span>{center.location}</span>
            </div>
          </div>
          <button type="button" className="vin-modal-close" onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="vin-center-modal-tabs">
          <button
            type="button"
            className={`vin-center-tab-btn ${activeTab === 'overview' ? 'active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            <Info size={16} />
            <span>Center Overview</span>
          </button>
          <button
            type="button"
            className={`vin-center-tab-btn ${activeTab === 'edit' ? 'active' : ''}`}
            onClick={() => setActiveTab('edit')}
          >
            <Edit3 size={16} />
            <span>Edit Center &amp; Rooms</span>
          </button>
        </div>

        {/* Tab 1: Overview */}
        {activeTab === 'overview' && (
          <div className="vin-center-modal-body">
            {errorMsg && (
              <div role="alert" className="vin-center-delete-error">
                {errorMsg}
              </div>
            )}

            {/* Stats Grid */}
            <div className="vin-center-stats-grid">
              <div className="vin-center-stat-box">
                <span className="vin-center-stat-val">{center.total_rooms}</span>
                <span className="vin-center-stat-lbl">Total Rooms</span>
              </div>
              <div className="vin-center-stat-box">
                <span className="vin-center-stat-val">{totalCap}</span>
                <span className="vin-center-stat-lbl">Max Capacity</span>
              </div>
              <div className="vin-center-stat-box">
                <span className="vin-center-stat-val" style={{ color: '#6b21a8' }}>{totalOcc}</span>
                <span className="vin-center-stat-lbl">Current Occupants</span>
              </div>
              <div className="vin-center-stat-box">
                <span className="vin-center-stat-val" style={{ color: availableSlots > 0 ? '#2563eb' : '#dc2626' }}>
                  {availableSlots}
                </span>
                <span className="vin-center-stat-lbl">Slots Available</span>
              </div>
            </div>

            {/* Occupancy Bar */}
            <div className="vin-occupancy-card">
              <div className="vin-occupancy-head">
                <span className="vin-occupancy-title">Occupancy Status</span>
                <span className="vin-occupancy-pct">{occPct}% Filled ({totalOcc} / {totalCap} persons)</span>
              </div>
              <div className="vin-occupancy-track">
                <div
                  className="vin-occupancy-fill"
                  style={{
                    width: `${occPct}%`,
                    backgroundColor: occPct >= 100 ? '#dc2626' : occPct >= 75 ? '#eab308' : '#7c3aed',
                  }}
                />
              </div>
            </div>

            {/* Designated Rooms List */}
            <div className="vin-rooms-list-card">
              <div className="vin-rooms-list-head">
                <h3 className="vin-rooms-list-title">
                  <DoorOpen size={18} color="#7c3aed" />
                  <span>Designated Rooms &amp; Capacities ({currentRoomIds.length})</span>
                </h3>
              </div>

              <div className="vin-rooms-grid">
                {(center.rooms || []).map((room, idx) => {
                  const rName = roomNames[room.id] || room.name || room.id;
                  const isFull = (room.occupied || 0) >= (room.capacity || 25);
                  return (
                    <div key={room.id || idx} className="vin-room-card-item">
                      <div className="vin-room-card-top">
                        <span className="vin-room-key-tag">{room.id}</span>
                        <span className={`vin-status-tag ${isFull ? 'pending' : 'active'}`} style={{ margin: 0 }}>
                          {isFull ? 'Full' : 'Available'}
                        </span>
                      </div>
                      {rName !== room.id && (
                        <div className="vin-room-display-name">{rName}</div>
                      )}
                      <div className="vin-room-meta-info">
                        <span>Capacity: <strong>{room.capacity || 25}</strong></span>
                        <span>Occupants: <strong>{room.occupied || 0}</strong></span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Edit Center & Rooms */}
        {activeTab === 'edit' && (
          <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
            <div className="vin-center-modal-body">
              {errorMsg && (
                <div style={{ padding: '10px 14px', background: '#fee2e2', color: '#b91c1c', borderRadius: 8, fontSize: '0.85rem' }}>
                  {errorMsg}
                </div>
              )}
              {/* General Info Fields */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 14 }}>
                <div className="vin-form-group" style={{ margin: 0 }}>
                  <label className="vin-form-label">Center Name</label>
                  <input
                    type="text"
                    className="vin-form-input"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g. Vinzons Central Elementary School"
                    required
                  />
                </div>

                <div className="vin-form-group" style={{ margin: 0 }}>
                  <label className="vin-form-label">Location / Barangay</label>
                  <input
                    type="text"
                    className="vin-form-input"
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    placeholder="e.g. Brgy. Poblacion I, Vinzons"
                    required
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                  <div className="vin-form-group" style={{ margin: 0 }}>
                    <label className="vin-form-label">Total Rooms</label>
                    <input
                      type="number"
                      className="vin-form-input"
                      value={form.total_rooms}
                      readOnly
                      aria-describedby="room-count-hint"
                    />
                    <small id="room-count-hint" className="vin-room-count-hint">
                      Use Add Room below to increase the room count.
                    </small>
                  </div>
                  <div className="vin-form-group" style={{ margin: 0 }}>
                    <label className="vin-form-label">Total Capacity (Persons)</label>
                    <div className="vin-form-input vin-capacity-total" aria-live="polite">
                      {totalCap}
                    </div>
                  </div>
                </div>
              </div>

              {/* Room Names and Capacity List */}
              <div className="vin-renaming-box">
                <div className="vin-room-editor-header">
                  <div className="vin-renaming-header">
                    <h4 className="vin-renaming-title">
                      <DoorOpen size={16} color="#7c3aed" />
                      <span>Room Names &amp; Capacities</span>
                    </h4>
                    <p className="vin-renaming-desc">
                      Set each room&apos;s designation and maximum number of persons. Total capacity is calculated from these values.
                    </p>
                  </div>
                </div>

                {/* Quick Add Rooms Toolbar */}
                <div className="vin-batch-add-bar">
                  <div className="vin-batch-add-left">
                    <div className="vin-batch-add-label">
                      <DoorOpen size={15} color="#7c3aed" />
                      <span>Quick Add:</span>
                    </div>
                    <div className="vin-batch-add-field">
                      <label htmlFor="vin-batch-rooms">Rooms:</label>
                      <input
                        id="vin-batch-rooms"
                        type="number"
                        min="1"
                        max="50"
                        className="vin-batch-add-input"
                        value={batchCount}
                        onChange={(e) => setBatchCount(e.target.value)}
                      />
                    </div>
                    <div className="vin-batch-add-field">
                      <label htmlFor="vin-batch-cap">Capacity:</label>
                      <input
                        id="vin-batch-cap"
                        type="number"
                        min="1"
                        className="vin-batch-add-input"
                        value={batchCap}
                        onChange={(e) => setBatchCap(e.target.value)}
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    className="vin-batch-add-btn"
                    onClick={handleBatchAddRooms}
                    disabled={isSaving}
                  >
                    <Plus size={14} />
                    <span>Add {batchCount || 1} Room{batchCount === '1' ? '' : 's'}</span>
                  </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {currentRoomIds.map((roomId, idx) => {
                    const currentOcc = center.rooms?.[idx]?.occupied || 0;
                    const isConfirmingDelete = deletingRoomId === roomId;
                    return (
                      <div key={roomId} className="vin-room-rename-row">
                        <div className="vin-room-badge-col">
                          <DoorOpen size={14} color="#64748b" />
                          <span>{roomId}</span>
                        </div>
                        <input
                          type="text"
                          className="vin-room-rename-input"
                          placeholder={`Custom name for ${roomId}...`}
                          value={roomNames[roomId] !== undefined ? roomNames[roomId] : roomId}
                          onChange={(e) => handleRoomNameChange(roomId, e.target.value)}
                        />
                        <label className="vin-room-capacity-col">
                          <span>Capacity</span>
                          <input
                            type="number"
                            min="1"
                            className="vin-room-capacity-input"
                            value={roomCapacities[roomId] ?? String(getRoomCapacity(roomId, idx))}
                            onChange={(e) => handleRoomCapacityChange(roomId, e.target.value)}
                            required
                          />
                        </label>
                        <div className="vin-room-occ-col">
                          {currentOcc} occupied
                        </div>
                        {/* Delete button */}
                        {roomCountNum > 1 && (
                          isConfirmingDelete ? (
                            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                              <button
                                type="button"
                                className="vin-room-del-confirm-btn"
                                onClick={() => handleDeleteRoom(roomId, idx)}
                                disabled={isSaving}
                                title="Confirm delete"
                              >
                                Yes
                              </button>
                              <button
                                type="button"
                                className="vin-room-del-cancel-btn"
                                onClick={() => setDeletingRoomId(null)}
                                disabled={isSaving}
                              >
                                No
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="vin-room-del-btn"
                              onClick={() => setDeletingRoomId(roomId)}
                              disabled={isSaving || currentOcc > 0}
                              title={currentOcc > 0 ? `Cannot delete — ${currentOcc} evacuee(s) inside` : `Delete ${roomNames[roomId] || roomId}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Bottom Form Actions */}
            <div className="vin-center-modal-footer">
              <button
                type="button"
                className="vin-btn-cancel"
                onClick={onClose}
                disabled={isSaving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="vin-btn-submit"
                disabled={isSaving}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <Save size={16} />
                <span>{isSaving ? 'Saving Changes...' : 'Save Changes'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Footer for Overview tab */}
        {activeTab === 'overview' && (
          <div className="vin-center-modal-footer">
            <button
              type="button"
              className="vin-btn-delete-center"
              onClick={() => {
                setErrorMsg('');
                setShowDeleteConfirm(true);
              }}
              disabled={isDeletingCenter}
            >
              <Trash2 size={15} />
              <span>Delete Center</span>
            </button>
            <button
              type="button"
              className="vin-btn-switch-edit"
              onClick={() => setActiveTab('edit')}
            >
              <Edit3 size={15} />
              <span>Edit Center &amp; Rooms</span>
            </button>
          </div>
        )}
        </div>
      </div>
      <ConfirmModal
        isOpen={showDeleteConfirm}
        title="Delete evacuation center?"
        message={`Are you sure you want to permanently delete ${center.displayName || center.name}? This cannot be undone. Related records are not deleted automatically and may prevent deletion.`}
        confirmLabel={isDeletingCenter ? 'Deleting...' : 'Delete Center'}
        cancelLabel="Keep Center"
        variant="danger"
        onConfirm={handleDeleteCenter}
        onCancel={() => {
          if (!isDeletingCenter) setShowDeleteConfirm(false);
        }}
      />
      <ConfirmModal
        isOpen={showSaveSuccess}
        title="Changes saved"
        message={`${center.displayName || center.name} and its room details were updated successfully.`}
        confirmLabel="Done"
        showCancelButton={false}
        variant="success"
        onConfirm={() => {
          setShowSaveSuccess(false);
          onClose();
        }}
        onCancel={() => {
          setShowSaveSuccess(false);
          onClose();
        }}
      />
    </>
  );
}
