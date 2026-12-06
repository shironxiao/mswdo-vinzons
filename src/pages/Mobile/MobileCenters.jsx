import { useState, useMemo } from 'react';
import {
  Search, Building, MapPin, Plus, X, ChevronRight,
  ChevronLeft, SlidersHorizontal, ChevronDown,
  DoorOpen, Check, Trash2, AlertTriangle,
} from 'lucide-react';
import './MobileCommon.css';
import './MobileSubpages.css';
import './MobileCenters.css';
import { createEvacuationCenter } from '../../lib/evacuationCenters';
import { useMobileCenter } from '../../context/MobileCenterContext.jsx';
import {
  getEventRoomPlacementsWithHouseholdFallback,
  getHouseholdRoomOccupancy,
  useEventRoomPlacements,
  useHouseholds,
} from '../../lib/householdService.js';
import { useActiveEvent } from '../../lib/evacuationEventService.js';
import { CenterSelectSheet, RoomSelectSheet } from '../../components/CenterSelectSheet';
import { createRoom, updateRoomCapacity, deleteRoom } from '../../lib/roomService.js';
import { supabase } from '../../lib/supabase.js';
import { isOnline } from '../../lib/offlineDb.js';
import { useMobilePullToRefresh } from '../../hooks/useMobilePullToRefresh.js';

/* ──────────────────────────────────────────────
   Helpers
   ────────────────────────────────────────────── */
function roomColorClass(room) {
  if (room.occupied === 0) return 'room-gray';
  if (room.occupied >= room.capacity) return 'room-red';
  return 'room-green';
}

function roomLabel(room) {
  if (room.occupied === 0) return 'Empty';
  if (room.occupied >= room.capacity) return 'Full';
  return 'Occupied';
}

/** Returns overall center fill level for tile color */
function centerColorClass(center) {
  const totalCap = center.rooms.reduce((a, r) => a + r.capacity, 0);
  const totalOcc = center.rooms.reduce((a, r) => a + r.occupied, 0);
  if (totalOcc === 0) return 'ctr-tile--empty';
  if (totalOcc >= totalCap) return 'ctr-tile--occupied';
  return 'ctr-tile--available';
}

function centerStatusLabel(center) {
  const totalCap = center.rooms.reduce((a, r) => a + r.capacity, 0);
  const totalOcc = center.rooms.reduce((a, r) => a + r.occupied, 0);
  if (totalOcc === 0) return 'Empty';
  if (totalOcc >= totalCap) return 'Occupied';
  return 'Available';
}

/* ──────────────────────────────────────────────
   Room Detail Sheet with Add Room & Edit Capacity
   ────────────────────────────────────────────── */
function RoomsSheet({ center, centersList, onClose, onRefresh }) {
  const { assignedCenter, assignedCenterId, assignedCenterObj, setAssignedCenter } = useMobileCenter();
  const isCurrentStation =
    (center.id && (center.id === assignedCenterObj?.id || center.id === assignedCenterId)) ||
    center.name === assignedCenter ||
    center.fullName === assignedCenter;

  const [showAddRoom, setShowAddRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomCapacity, setNewRoomCapacity] = useState('30');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [roomError, setRoomError] = useState('');
  const [roomSuccess, setRoomSuccess] = useState('');

  // Editing existing room capacity
  const [editingRoom, setEditingRoom] = useState(null);
  const [editCapacity, setEditCapacity] = useState('');
  const [isUpdatingCap, setIsUpdatingCap] = useState(false);

  // Deleting a room
  const [deletingRoom, setDeletingRoom] = useState(null); // room object pending confirmation
  const [isDeletingRoom, setIsDeletingRoom] = useState(false);

  const totalOcc = (center.rooms || []).reduce((a, r) => a + r.occupied, 0);
  const totalCap = (center.rooms || []).reduce((a, r) => a + (Number(r.capacity) || 0), 0);

  const handleOpenAdd = () => {
    const nextNum = (center.rooms || []).length + 1;
    setNewRoomName(`Room ${nextNum}`);
    setNewRoomCapacity('30');
    setRoomError('');
    setRoomSuccess('');
    setShowAddRoom(true);
  };

  const handleSaveRoom = async (e) => {
    e.preventDefault();
    if (!newRoomName.trim()) {
      setRoomError('Please enter a room name.');
      return;
    }
    const cap = parseInt(newRoomCapacity, 10);
    if (isNaN(cap) || cap < 1) {
      setRoomError('Capacity must be at least 1 person.');
      return;
    }

    setIsSubmitting(true);
    setRoomError('');
    setRoomSuccess('');

    try {
      await createRoom(
        {
          centerId: center.id,
          center: center.fullName || center.name,
          roomName: newRoomName.trim(),
          capacity: cap,
        },
        centersList
      );

      // Update center counts if center has id
      if (center.id) {
        try {
          const currentRooms = center.rooms?.length || 0;
          const currentCap = center.rooms?.reduce((sum, r) => sum + (Number(r.capacity) || 0), 0) || 0;
          await supabase
            .from('evacuation_centers')
            .update({
              total_rooms: currentRooms + 1,
              capacity: currentCap + cap,
            })
            .eq('id', center.id);
        } catch (updateErr) {
          console.warn('Could not update center totals:', updateErr);
        }
      }

      setRoomSuccess(`Added "${newRoomName.trim()}" (Capacity: ${cap} persons)!`);
      setShowAddRoom(false);
      setNewRoomName('');
      setNewRoomCapacity('30');

      if (onRefresh) {
        await onRefresh();
      }

      setTimeout(() => setRoomSuccess(''), 4000);
    } catch (err) {
      console.error('Error creating room:', err);
      setRoomError(err.message || 'Failed to add room. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenEditRoom = (room) => {
    setEditingRoom(room);
    setEditCapacity(String(room.capacity || 25));
    setRoomError('');
  };

  const handleUpdateRoomCapacity = async (e) => {
    e.preventDefault();
    if (!editingRoom) return;

    const cap = parseInt(editCapacity, 10);
    if (isNaN(cap) || cap < 1) {
      setRoomError('Capacity must be at least 1 person.');
      return;
    }

    setIsUpdatingCap(true);
    setRoomError('');

    try {
      if (editingRoom.dbId) {
        await updateRoomCapacity(editingRoom.dbId, cap);
      } else {
        await supabase
          .from('rooms')
          .update({ capacity_individuals: cap })
          .match({ center_id: center.id, room_name: editingRoom.id });
      }

      setRoomSuccess(`Updated capacity for ${editingRoom.name || editingRoom.id} to ${cap}!`);
      setEditingRoom(null);

      if (onRefresh) {
        await onRefresh();
      }

      setTimeout(() => setRoomSuccess(''), 4000);
    } catch (err) {
      console.error('Failed to update capacity:', err);
      setRoomError(err.message || 'Failed to update capacity.');
    } finally {
      setIsUpdatingCap(false);
    }
  };

  const handleDeleteRoom = async () => {
    if (!deletingRoom) return;
    if ((deletingRoom.occupied || 0) > 0) {
      setRoomError(`Cannot delete — ${deletingRoom.occupied} evacuee(s) are inside this room. Transfer them first.`);
      setDeletingRoom(null);
      return;
    }

    setIsDeletingRoom(true);
    setRoomError('');
    try {
      const dbId = deletingRoom.dbId;
      if (dbId) {
        await deleteRoom(dbId, {
          centerId: center.id,
          roomCapacity: deletingRoom.capacity,
        });
      } else {
        // Fall back: delete by center_id + room_name
        await supabase
          .from('rooms')
          .delete()
          .match({ center_id: center.id, room_name: deletingRoom.id });
        // Best-effort update center totals
        if (center.id) {
          const currentRooms = center.rooms?.length || 1;
          const currentCap = center.rooms?.reduce((sum, r) => sum + (Number(r.capacity) || 0), 0) || 0;
          await supabase
            .from('evacuation_centers')
            .update({
              total_rooms: Math.max(0, currentRooms - 1),
              capacity: Math.max(0, currentCap - (Number(deletingRoom.capacity) || 0)),
            })
            .eq('id', center.id);
        }
      }

      setRoomSuccess(`Deleted "${deletingRoom.name || deletingRoom.id}" successfully.`);
      setDeletingRoom(null);
      if (onRefresh) await onRefresh();
      setTimeout(() => setRoomSuccess(''), 4000);
    } catch (err) {
      console.error('Error deleting room:', err);
      setRoomError(err.message || 'Failed to delete room. Please try again.');
    } finally {
      setIsDeletingRoom(false);
    }
  };

  return (
    <div className="vin-mob-sheet-overlay" onClick={onClose}>
      <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()}>
        <div className="vin-mob-sheet-header">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <h2 className="vin-mob-sheet-title">{center.fullName}</h2>
              {isCurrentStation && (
                <span className="vin-ctr-station-star-tag" style={{ marginLeft: 0 }}>
                  Active Station
                </span>
              )}
            </div>
            <span style={{ fontSize: '.78rem', color: '#64748b' }}>
              <MapPin size={12} style={{ display: 'inline', marginRight: 3 }} />
              {center.location}
            </span>
          </div>
          <button type="button" className="vin-mob-sheet-close" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {/* Summary row with Evacuees, Capacity, Rooms, Status */}
        <div className="vin-ctr-summary-row" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
          <div className="vin-ctr-summary-item">
            <span className="vin-mob-field-label">EVACUEES</span>
            <div>{totalOcc}</div>
          </div>
          <div className="vin-ctr-summary-item">
            <span className="vin-mob-field-label">CAPACITY</span>
            <div>{totalCap}</div>
          </div>
          <div className="vin-ctr-summary-item">
            <span className="vin-mob-field-label">ROOMS</span>
            <div>{center.rooms.length}</div>
          </div>
          <div className="vin-ctr-summary-item">
            <span className="vin-mob-field-label">STATUS</span>
            <div className={center.status === 'Active' ? 'vin-ctr-status-active' : ''}>{center.status}</div>
          </div>
        </div>

        {/* Success Feedback Alert */}
        {roomSuccess && (
          <div style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            color: '#166534',
            fontSize: '0.84rem',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            marginBottom: 10,
          }}>
            <Check size={16} />
            <span>{roomSuccess}</span>
          </div>
        )}

        {/* Rooms Header with Add Room Button (Only for Selected Center) */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 0 8px' }}>
          <span className="vin-mob-input-label" style={{ margin: 0 }}>
            ROOMS ({center.rooms.length})
          </span>
          {isCurrentStation ? (
            <button
              type="button"
              className="vin-ctr-add-room-btn"
              onClick={handleOpenAdd}
            >
              <Plus size={15} />
              <span>Add Room</span>
            </button>
          ) : (
            <button
              type="button"
              className="vin-ctr-select-station-quick-btn"
              onClick={() => setAssignedCenter(center.fullName || center.name, center.id)}
              title="Select this center as your station to add rooms"
            >
              <span>Select as Station to Add Room</span>
            </button>
          )}
        </div>

        {/* Add Room Collapsible Form */}
        {showAddRoom && (
          <form onSubmit={handleSaveRoom} className="vin-ctr-add-room-card">
            <div className="vin-ctr-add-room-title">
              <DoorOpen size={16} color="#7c3aed" />
              <span>Add New Room with Capacity</span>
            </div>
            <div className="vin-ctr-add-room-grid">
              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">ROOM NAME</label>
                <input
                  type="text"
                  className="vin-mob-select"
                  placeholder="e.g. Room 6, Clinic, Grade 1"
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">CAPACITY (PERSONS)</label>
                <input
                  type="number"
                  min="1"
                  className="vin-mob-select"
                  placeholder="30"
                  value={newRoomCapacity}
                  onChange={(e) => setNewRoomCapacity(e.target.value)}
                  required
                />
              </div>
            </div>
            {roomError && (
              <div style={{ color: '#b91c1c', fontSize: '0.8rem', fontWeight: 600 }}>
                {roomError}
              </div>
            )}
            <div className="vin-ctr-add-room-actions">
              <button
                type="button"
                className="vin-ctr-add-room-cancel"
                onClick={() => setShowAddRoom(false)}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="vin-ctr-add-room-save"
                disabled={isSubmitting}
              >
                <Plus size={14} />
                <span>{isSubmitting ? 'Saving...' : 'Save Room'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Legend */}
        <div className="vin-ctr-legend" style={{ padding: '0 0 10px' }}>
          <span className="vin-ctr-dot green" /> Occupied
          <span className="vin-ctr-dot red" /> Full
          <span className="vin-ctr-dot gray" /> Empty
        </div>

        {/* Room grid */}
        <div className="vin-ctr-room-grid">
          {center.rooms.map((room) => (
            <div
              key={room.id}
              className={`vin-ctr-room-tile ${roomColorClass(room)}`}
              style={{ cursor: isCurrentStation ? 'pointer' : 'default', position: 'relative' }}
            >
              <div
                className="vin-ctr-room-tile-inner"
                onClick={() => { if (isCurrentStation) handleOpenEditRoom(room); }}
                title={isCurrentStation ? 'Tap to adjust capacity' : undefined}
              >
                <div className="vin-ctr-room-id">{room.name || room.id}</div>
                <div className="vin-ctr-room-occ">{room.occupied} / {room.capacity}</div>
                <div className="vin-ctr-room-cap-hint">Cap: {room.capacity}</div>
                <div className="vin-ctr-room-label">{roomLabel(room)}</div>
              </div>
            </div>
          ))}
        </div>
        {isCurrentStation ? (
          <div style={{ fontSize: '0.74rem', color: '#64748b', textAlign: 'center', marginTop: 10 }}>
            Tip: Tap any room to adjust capacity · tap 🗑 to delete
          </div>
        ) : (
          <div style={{ fontSize: '0.74rem', color: '#94a3b8', textAlign: 'center', marginTop: 10 }}>
            Select this center as your active station to add or edit rooms.
          </div>
        )}

        {/* Delete Room Confirmation Dialog */}
        {deletingRoom && (
          <div className="vin-mob-sheet-overlay" style={{ zIndex: 100 }} onClick={() => setDeletingRoom(null)}>
            <div className="vin-mob-sheet-content" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
              <div className="vin-mob-sheet-header">
                <h3 className="vin-mob-sheet-title" style={{ fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <AlertTriangle size={18} color="#dc2626" />
                  Delete Room?
                </h3>
                <button type="button" className="vin-mob-sheet-close" onClick={() => setDeletingRoom(null)}>
                  <X size={18} />
                </button>
              </div>
              <div style={{ padding: '0 0 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: '12px 14px', fontSize: '0.88rem', color: '#7f1d1d', lineHeight: 1.5 }}>
                  <strong>{deletingRoom.name || deletingRoom.id}</strong> will be permanently removed from this evacuation center.
                  {deletingRoom.occupied > 0 && (
                    <div style={{ marginTop: 6, fontWeight: 700 }}>
                      ⚠ This room has {deletingRoom.occupied} evacuee(s). Please transfer them first.
                    </div>
                  )}
                </div>
                {roomError && (
                  <div style={{ color: '#b91c1c', fontSize: '0.82rem', fontWeight: 600 }}>{roomError}</div>
                )}
                <div style={{ display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    className="vin-ctr-add-room-cancel"
                    style={{ flex: 1, padding: '12px' }}
                    onClick={() => { setDeletingRoom(null); setRoomError(''); }}
                    disabled={isDeletingRoom}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    style={{
                      flex: 1, padding: '12px', background: deletingRoom.occupied > 0 ? '#94a3b8' : '#dc2626',
                      color: '#fff', border: 'none', borderRadius: 10, fontWeight: 700,
                      fontSize: '0.9rem', cursor: deletingRoom.occupied > 0 ? 'not-allowed' : 'pointer',
                    }}
                    onClick={handleDeleteRoom}
                    disabled={isDeletingRoom || deletingRoom.occupied > 0}
                  >
                    {isDeletingRoom ? 'Deleting...' : 'Delete Room'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Edit Room Capacity Modal */}
        {editingRoom && (
          <div className="vin-mob-sheet-overlay" style={{ zIndex: 90 }} onClick={() => setEditingRoom(null)}>
            <div className="vin-mob-sheet-content" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
              <div className="vin-mob-sheet-header">
                <h3 className="vin-mob-sheet-title" style={{ fontSize: '1.15rem' }}>
                  Edit Room Capacity
                </h3>
                <button type="button" className="vin-mob-sheet-close" onClick={() => setEditingRoom(null)}>
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleUpdateRoomCapacity} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: 8, fontSize: '0.88rem' }}>
                  <strong>Room:</strong> {editingRoom.name || editingRoom.id}
                  <br />
                  <strong>Currently Occupied:</strong> {editingRoom.occupied} persons
                </div>

                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">CAPACITY (PERSONS)</label>
                  <input
                    type="number"
                    min={Math.max(1, editingRoom.occupied)}
                    className="vin-mob-select"
                    value={editCapacity}
                    onChange={(e) => setEditCapacity(e.target.value)}
                    required
                    autoFocus
                  />
                  <span style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 2 }}>
                    Set maximum individual capacity for this room
                  </span>
                </div>

                {roomError && (
                  <div style={{ color: '#b91c1c', fontSize: '0.8rem', fontWeight: 600 }}>
                    {roomError}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                  <button
                    type="button"
                    className="vin-ctr-add-room-cancel"
                    style={{ flex: 1, padding: '12px' }}
                    onClick={() => setEditingRoom(null)}
                    disabled={isUpdatingCap}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="vin-ctr-add-room-save"
                    style={{ flex: 1, padding: '12px', justifyContent: 'center' }}
                    disabled={isUpdatingCap}
                  >
                    {isUpdatingCap ? 'Saving...' : 'Update Capacity'}
                  </button>
                </div>

                {center.rooms.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = editingRoom;
                      setEditingRoom(null);
                      setDeletingRoom(target);
                    }}
                    disabled={isUpdatingCap || editingRoom.occupied > 0}
                    title={editingRoom.occupied > 0 ? 'Has occupants — transfer first' : `Delete ${editingRoom.name || editingRoom.id}`}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: 12,
                      border: '1px solid #fecaca',
                      background: editingRoom.occupied > 0 ? '#f8fafc' : '#fef2f2',
                      color: editingRoom.occupied > 0 ? '#94a3b8' : '#dc2626',
                      fontWeight: 700,
                      fontSize: '0.84rem',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      cursor: editingRoom.occupied > 0 ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <Trash2 size={14} />
                    <span>
                      {editingRoom.occupied > 0
                        ? 'Cannot Delete (Room Has Occupants)'
                        : 'Delete Room'}
                    </span>
                  </button>
                )}
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function CenterFilterSheet({
  status,
  center,
  room,
  centers,
  centersList,
  search,
  onApply,
  onClose,
}) {
  const [draftStatus, setDraftStatus] = useState(status);
  const [draftCenter, setDraftCenter] = useState(center);
  const [draftRoom, setDraftRoom] = useState(room);
  const [showCenterPicker, setShowCenterPicker] = useState(false);
  const [showRoomPicker, setShowRoomPicker] = useState(false);
  const options = ['All', 'Available', 'Occupied', 'Empty'];
  const resultCount = centers.filter((center) => {
    const query = search.trim().toLowerCase();
    const matchesSearch = !query || [center.name, center.fullName, center.location]
      .some((value) => (value || '').toLowerCase().includes(query));
    const matchesStatus = draftStatus === 'All' || centerStatusLabel(center) === draftStatus;
    const matchesCenter = draftCenter === 'All Centers' ||
      center.name === draftCenter ||
      center.fullName === draftCenter ||
      center.id === draftCenter;
    const matchesRoom = draftRoom === 'All Rooms' ||
      center.rooms.some((item) => item.name === draftRoom || item.id === draftRoom);
    return matchesSearch && matchesStatus && matchesCenter && matchesRoom;
  }).length;

  const handleReset = () => {
    setDraftStatus('All');
    setDraftCenter('All Centers');
    setDraftRoom('All Rooms');
  };

  return (
    <div className="vin-mob-sheet-overlay" onClick={onClose}>
      <div className="vin-ctr-filter-sheet" onClick={(event) => event.stopPropagation()}>
        <div className="vin-ctr-filter-handle" />
        <div className="vin-ctr-filter-header">
          <span className="vin-ctr-filter-title">Filters</span>
          <button type="button" className="vin-ctr-filter-reset" onClick={handleReset}>
            Reset
          </button>
        </div>
        <div className="vin-ctr-filter-section">
          <div className="vin-ctr-filter-label">Center Status</div>
          <div className="vin-ctr-filter-options">
            {options.map((option) => (
              <button
                key={option}
                type="button"
                className={`vin-ctr-filter-option${draftStatus === option ? ' active' : ''}`}
                onClick={() => setDraftStatus(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
        <div className="vin-ctr-filter-section">
          <div className="vin-ctr-filter-label">Evacuation Center</div>
          <button
            type="button"
            className="vin-ctr-filter-select"
            onClick={() => setShowCenterPicker(true)}
          >
            <span>{draftCenter}</span>
            <ChevronDown size={16} />
          </button>
        </div>
        <div className="vin-ctr-filter-section">
          <div className="vin-ctr-filter-label">Room</div>
          <button
            type="button"
            className="vin-ctr-filter-select"
            onClick={() => setShowRoomPicker(true)}
          >
            <span>{draftRoom}</span>
            <ChevronDown size={16} />
          </button>
        </div>
        <button
          type="button"
          className="vin-ctr-filter-apply"
          onClick={() => {
            onApply(draftStatus, draftCenter, draftRoom);
            onClose();
          }}
        >
          Show {resultCount} result{resultCount === 1 ? '' : 's'}
        </button>
      </div>
      {showCenterPicker && (
        <CenterSelectSheet
          selected={draftCenter}
          centersList={centersList}
          allCentersSub="Show all evacuation centers"
          allCentersLabel="All evacuation centers"
          onSelect={(value) => {
            setDraftCenter(value);
            setDraftRoom('All Rooms');
          }}
          onClose={() => setShowCenterPicker(false)}
        />
      )}
      {showRoomPicker && (
        <RoomSelectSheet
          selected={draftRoom}
          centerName={draftCenter}
          centersList={centersList}
          allRoomsSub="Show all evacuation rooms"
          onSelect={(value) => setDraftRoom(value)}
          onClose={() => setShowRoomPicker(false)}
        />
      )}
    </div>
  );
}

/* ──────────────────────────────────────────────
   MAIN PAGE
   ────────────────────────────────────────────── */
export default function MobileCenters() {
  const {
    centers: dbCenters,
    refreshCenters,
    assignedCenter,
    assignedCenterObj,
    setAssignedCenter,
  } = useMobileCenter();
  const { activeEvent, loading: activeEventLoading } = useActiveEvent();
  // Center room totals must be based on every household assigned to a center.
  // The default hook intentionally loads only the first page for general lists.
  const { households, refresh: refreshHouseholds } = useHouseholds(dbCenters, { fetchAll: true, pollingIntervalMs: 300000 });
  const { placements, refresh: refreshPlacements } = useEventRoomPlacements(
    activeEvent?.id,
    { pollingIntervalMs: 300000 }
  );
  const activeOperationPlacements = useMemo(() => {
    if (activeEventLoading) return [];
    const eventPlacements = getEventRoomPlacementsWithHouseholdFallback(placements, households, activeEvent);
    const knownHouseholdIds = new Set(eventPlacements.map((placement) => placement.household_id));
    const activeEventPlacements = eventPlacements.filter((placement) => placement.status === 'Evacuated');
    const operationStart = Date.parse(activeEvent?.declared_at || '');
    const offlineCurrentAssignments = households
      .filter((household) => {
        if (
          household.evacueeStatus !== 'Active' ||
          !household.centerId ||
          !household.roomId ||
          knownHouseholdIds.has(household.id)
        ) return false;
        if (!Number.isFinite(operationStart)) return false;
        const lastHouseholdChange = Math.max(
          Date.parse(household.createdAt || '') || 0,
          Date.parse(household.updatedAt || '') || 0
        );
        return lastHouseholdChange >= operationStart;
      })
      .map((household) => ({
        household_id: household.id,
        center_id: household.centerId,
        room_id: household.roomId,
        status: 'Evacuated',
      }));
    return [...activeEventPlacements, ...offlineCurrentAssignments];
  }, [placements, households, activeEvent, activeEventLoading]);
  const centers = useMemo(() => dbCenters.map((center) => ({
    id: center.id,
    name: center.displayName || center.name,
    fullName: center.name,
    location: center.location,
    status: 'Active',
    rooms: (center.rooms || []).map((room) => ({
      ...room,
      occupied: activeOperationPlacements
        .filter((placement) => placement.center_id === center.id && placement.room_id === (room.dbId || null))
        .reduce((sum, placement) => {
          const household = households.find((item) => item.id === placement.household_id);
          if (!household || ['Decamped', 'Returned Home'].includes(household.evacueeStatus)) return sum;
          return sum + getHouseholdRoomOccupancy(
            household,
            room.dbId || null,
            room.name,
            placement.room_id || household.roomId,
            household.room
          );
        }, 0),
    })),
  })), [dbCenters, households, activeOperationPlacements]);
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('All'); // 'All' | 'Available' | 'Occupied' | 'Empty'
  const [filterCenter, setFilterCenter] = useState('All Centers');
  const [filterRoom, setFilterRoom] = useState('All Rooms');
  const [showFilterSheet, setShowFilterSheet] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [centerCreateError, setCenterCreateError] = useState('');
  const [selectedCenterId, setSelectedCenterId] = useState(null);
  const selectedCenter = useMemo(
    () => centers.find((c) => c.id === selectedCenterId) || null,
    [centers, selectedCenterId]
  );
  const [newCenter, setNewCenter] = useState({ name: '', location: '', rooms: '5', capacity: '100' });

  /* ── Filter & Search with Dynamic Alphabetical Ordering ── */
  const filtered = centers
    .filter((c) => {
      const matchSearch =
        (c.name || '').toLowerCase().includes(search.toLowerCase()) ||
        (c.fullName || '').toLowerCase().includes(search.toLowerCase()) ||
        (c.location || '').toLowerCase().includes(search.toLowerCase());
      const status = centerStatusLabel(c);
      const matchStatus = filterStatus === 'All' || status === filterStatus;
      const matchCenter = filterCenter === 'All Centers' ||
        c.name === filterCenter ||
        c.fullName === filterCenter ||
        c.id === filterCenter;
      const matchRoom = filterRoom === 'All Rooms' ||
        c.rooms.some((room) => room.name === filterRoom || room.id === filterRoom);
      return matchSearch && matchStatus && matchCenter && matchRoom;
    })
    .sort((a, b) =>
      (a.name || '').localeCompare(b.name || '', undefined, {
        sensitivity: 'base',
        numeric: true,
      })
    );

  /* ── Pagination ── */
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 5;

  const totalPages = Math.ceil(filtered.length / pageSize) || 1;
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedCenters = filtered.slice(startIndex, startIndex + pageSize);
  const activeFilters =
    (filterStatus !== 'All' ? 1 : 0) +
    (filterCenter !== 'All Centers' ? 1 : 0) +
    (filterRoom !== 'All Rooms' ? 1 : 0);

  const handleAddCenter = async (e) => {
    e.preventDefault();
    if (!newCenter.name.trim()) return;

    setCenterCreateError('');
    try {
      await createEvacuationCenter({
        name: newCenter.name,
        location: newCenter.location,
        total_rooms: newCenter.rooms,
        capacity: newCenter.capacity,
      });
      await refreshCenters();
      setNewCenter({ name: '', location: '', rooms: '5', capacity: '100' });
      setIsAddOpen(false);
    } catch (err) {
      console.error('Could not create evacuation center and rooms:', err);
      setCenterCreateError(err.message || 'Could not save this evacuation center. Please try again.');
    }
  };

  const refreshCenterSection = async () => {
    if (isOnline()) await Promise.all([refreshCenters(), refreshHouseholds(), refreshPlacements()]);
    else await refreshHouseholds();
  };
  const { pullToRefreshProps } = useMobilePullToRefresh(refreshCenterSection);

  return (
    <div className="vin-mob-page" {...pullToRefreshProps}>
      <header className="vin-mob-header">
        <div className="vin-mob-header-info">
          <h1 className="vin-mob-title">Centers</h1>
          <p className="vin-mob-subtitle">
            {filtered.length} official center{filtered.length !== 1 ? 's' : ''} • Tap to view rooms
          </p>
        </div>
        <button type="button" className="vin-mob-register-btn" onClick={() => setIsAddOpen(true)}>
          <Plus size={16} /><span>Add</span>
        </button>
      </header>
      <div className="vin-mob-search-wrapper">
        <Search size={18} className="vin-mob-search-icon" />
        <input
          type="text"
          placeholder="Search evacuation centers…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setCurrentPage(1);
          }}
          className="vin-mob-search-input"
        />
      </div>

      <div className="vin-ctr-filter-bar">
        <button
          type="button"
          className={`vin-ctr-filter-trigger${activeFilters > 0 ? ' active' : ''}`}
          onClick={() => setShowFilterSheet(true)}
        >
          <SlidersHorizontal size={14} />
          <span>Filters</span>
          {activeFilters > 0 && <span className="vin-ctr-filter-count">{activeFilters}</span>}
        </button>
        {filterCenter !== 'All Centers' && (
          <button
            type="button"
            className="vin-ctr-filter-chip"
            onClick={() => {
              setFilterCenter('All Centers');
              setCurrentPage(1);
            }}
          >
            {filterCenter}
            <X size={13} />
          </button>
        )}
        {filterRoom !== 'All Rooms' && (
          <button
            type="button"
            className="vin-ctr-filter-chip"
            onClick={() => {
              setFilterRoom('All Rooms');
              setCurrentPage(1);
            }}
          >
            {filterRoom}
            <X size={13} />
          </button>
        )}
        {filterStatus !== 'All' && (
          <button
            type="button"
            className="vin-ctr-filter-chip"
            onClick={() => {
              setFilterStatus('All');
              setCurrentPage(1);
            }}
          >
            {filterStatus}
            <X size={13} />
          </button>
        )}
        <span className="vin-ctr-filter-results">
          {filtered.length} result{filtered.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* ── CENTER TABLE ── */}
      <div className="vin-mob-table-card">
        <div className="vin-mob-table-responsive">
          <table className="vin-mob-table">
            <thead>
              <tr>
                <th>CENTER</th>
                <th style={{ textAlign: 'right' }}>ACTION</th>
              </tr>
            </thead>
            <tbody>
              {paginatedCenters.length === 0 ? (
                <tr>
                  <td colSpan={2} className="vin-mob-table-empty">
                    No evacuation centers match the current filter.
                  </td>
                </tr>
              ) : (
                paginatedCenters.map((item) => {
                  const totalOcc = item.rooms.reduce((a, r) => a + r.occupied, 0);
                  const colorCls = centerColorClass(item);
                  const statusLabel = centerStatusLabel(item);
                  const isCurrentStation =
                    (item.id && item.id === assignedCenterObj?.id) ||
                    item.name === assignedCenter ||
                    item.fullName === assignedCenter;

                  return (
                    <tr
                      key={item.id}
                      onClick={() => setSelectedCenterId(item.id)}
                      className="vin-mob-table-row"
                    >
                      <td>
                        <div className="vin-mob-td-name">
                          <div className={`vin-mob-avatar-circle vin-mob-table-avatar vin-ctr-table-icon ${colorCls}`}>
                            <Building size={16} />
                          </div>
                          <div className="vin-mob-head-details">
                            <div className="vin-mob-head-name">
                              {item.name}
                              {isCurrentStation && (
                                <span className="vin-ctr-station-star-tag">
                                  Active Station
                                </span>
                              )}
                            </div>
                            <div className="vin-mob-head-sub">
                              <MapPin size={11} style={{ display: 'inline', marginRight: 2 }} />
                              <span>{item.location}</span>
                              <span className="vin-mob-sub-dot">•</span>
                              <span>{item.rooms.length} rooms</span>
                              <span className="vin-mob-sub-dot">•</span>
                              <span>{totalOcc} evacuees</span>
                            </div>
                            <div className="vin-mob-head-badges">
                              <span className={`vin-ctr-status-badge badge-${colorCls.replace('ctr-tile--', '')}`}>
                                {statusLabel}
                              </span>
                            </div>
                          </div>
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          className="vin-mob-row-btn update"
                          style={{ marginRight: 6 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedCenterId(item.id);
                          }}
                        >
                          View
                        </button>
                        <button
                          type="button"
                          className={`vin-mob-row-btn ${isCurrentStation ? 'active' : ''}`}
                          style={{
                            background: isCurrentStation ? '#16a34a' : '#ede9fe',
                            color: isCurrentStation ? '#ffffff' : '#6b21a8',
                            border: 'none',
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!isCurrentStation) {
                              setAssignedCenter(item.fullName || item.name, item.id);
                            }
                          }}
                        >
                          {isCurrentStation ? 'Station ✓' : 'Select'}
                        </button>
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

      {/* ── ROOM DETAIL SHEET ── */}
      {selectedCenter && (
        <RoomsSheet
          center={selectedCenter}
          centersList={dbCenters}
          onClose={() => setSelectedCenterId(null)}
          onRefresh={refreshCenters}
        />
      )}

      {showFilterSheet && (
        <CenterFilterSheet
          status={filterStatus}
          center={filterCenter}
          room={filterRoom}
          centers={centers}
          centersList={dbCenters}
          search={search}
          onApply={(status, center, room) => {
            setFilterStatus(status);
            setFilterCenter(center);
            setFilterRoom(room);
            setCurrentPage(1);
          }}
          onClose={() => setShowFilterSheet(false)}
        />
      )}

      {/* ── ADD CENTER SHEET ── */}
      {isAddOpen && (
        <div className="vin-mob-sheet-overlay" onClick={() => setIsAddOpen(false)}>
          <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()}>
            <div className="vin-mob-sheet-header">
              <h2 className="vin-mob-sheet-title">Add Evacuation Center</h2>
              <button type="button" className="vin-mob-sheet-close" onClick={() => setIsAddOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddCenter} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">CENTER NAME</label>
                <input type="text" placeholder="e.g. Central Elementary Gym" className="vin-mob-select"
                  value={newCenter.name}
                  onChange={(e) => setNewCenter({ ...newCenter, name: e.target.value })} required />
              </div>
              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">BARANGAY / LOCATION</label>
                <input type="text" placeholder="e.g. Barangay San Jose" className="vin-mob-select"
                  value={newCenter.location}
                  onChange={(e) => setNewCenter({ ...newCenter, location: e.target.value })} required />
              </div>
              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">NUMBER OF ROOMS</label>
                <input type="number" min="1" placeholder="2" className="vin-mob-select"
                  value={newCenter.rooms}
                  onChange={(e) => setNewCenter({ ...newCenter, rooms: e.target.value })} />
              </div>
              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">ESTIMATED CAPACITY (PERSONS)</label>
                <input type="number" min="1" placeholder="e.g. 100" className="vin-mob-select"
                  value={newCenter.capacity || ''}
                  onChange={(e) => setNewCenter({ ...newCenter, capacity: e.target.value })} />
              </div>
              {centerCreateError && (
                <p role="alert" style={{ color: '#b91c1c', fontSize: '.85rem' }}>
                  {centerCreateError}
                </p>
              )}
              <button type="submit" className="vin-mob-sheet-blue-btn" style={{ marginTop: 8 }}>
                Create Evacuation Center
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
