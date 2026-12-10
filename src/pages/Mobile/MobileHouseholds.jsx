import { createElement, useState, useEffect, useMemo, useRef } from 'react';
import {
  Search, Plus, User, Edit, X, Trash2,
  AlertTriangle, ChevronDown, Building, Building2,
  ChevronLeft, ChevronRight, CheckCircle2, SlidersHorizontal, LogOut,
  ArrowRightLeft, Sparkles, Clock,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import './MobileCommon.css';
import './MobileSubpages.css';
import './MobileHouseholds.css';
import checkIcon from '../../assets/check.png';
import removeIcon from '../../assets/remove.png';
import {
  CenterSelectSheet,
  RoomSelectSheet,
  CategorySelectSheet,
  ProfileSelectSheet,
  GenderSelectSheet,
  ChoiceSelectSheet,
} from '../../components/CenterSelectSheet';
import HouseholdReviewModal from '../../components/HouseholdReviewModal.jsx';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import {
  HOUSEHOLD_PROFILE_OPTIONS,
  HOUSEHOLD_RELATIONSHIPS,
  OCCUPATION_OPTIONS,
} from '../../lib/householdProfileOptions.js';
import { joinFullName, splitFullName } from '../../lib/householdNames.js';
import {
  fetchHouseholdBarangays,
  fetchHouseholdPuroks,
  useHouseholds,
  getHouseholdRoomOccupancy,
  usePaginatedMasterlist,
  createHousehold,
  updateHousehold,
  deleteHousehold,
  useEventRoomPlacements,
  transferHouseholdRoom,
  fetchHouseholdDetails,
  isHouseholdNeedsRoom,
  getHouseholdRoomSummary,
  HOUSEHOLD_MEMBER_ROOMS_CHANGED_EVENT,
} from '../../lib/householdService.js';
import { fetchBarangayEvacuationAssignments } from '../../lib/barangayEvacuationAssignments.js';
import { getCenterCommunityBarangay } from '../../lib/syncService.js';
import { getCenterRoomName, sortRoomsNaturally } from '../../lib/evacuationCenters.js';
import { useActiveEvent } from '../../lib/evacuationEventService.js';
import { useMobileCenter } from '../../context/MobileCenterContext.jsx';
import { supabase } from '../../lib/supabase.js';
import { isOnline } from '../../lib/offlineDb.js';
import { useMobilePullToRefresh } from '../../hooks/useMobilePullToRefresh.js';

const MOBILE_HOUSEHOLD_DRAFT_KEY = 'mswdo.mobile.household-registration-draft';
function assignmentMatchesHousehold(assignment, household) {
  const barangayMatches = String(assignment.barangay || '').trim().toLowerCase() ===
    String(household.barangay || '').trim().toLowerCase();
  const assignedPurok = String(assignment.purok || '').trim().toLowerCase();
  const householdPurok = String(household.purok || '').trim().toLowerCase();
  return barangayMatches && (assignedPurok === 'all' || assignedPurok === householdPurok);
}

const REGISTRATION_YES_NO_FIELDS = [
  ['hasWorkedDole', 'Worked in DOLE before?'],
  ['hasReceivedGovernmentAssistance', 'Government assistance received?'],
  ['hasReceivedReliefAssistance', 'Received any relief assistance?'],
];

function validateHouseholdRegistration(form) {
  const errors = {};
  const currentYear = new Date().getFullYear();
  const setError = (field, message) => {
    errors[field] = message;
  };
  const validateAge = (age, field) => {
    if (age === '' || age == null) {
      setError(field, 'This field is required.');
    } else if (!Number.isFinite(Number(age)) || Number(age) < 0 || Number(age) > 120) {
      setError(field, 'Enter an age between 0 and 120.');
    }
  };
  const validateIncome = (income, field) => {
    if (income !== '' && income != null &&
      (!Number.isFinite(Number(income)) || Number(income) < 0 || Number(income) > 99999999.99)) {
      setError(field, 'Enter an income between 0 and 99,999,999.99.');
    }
  };
  const validateYear = (year, field) => {
    if (!year || !Number.isInteger(Number(year)) || Number(year) < 1900 || Number(year) > currentYear) {
      setError(field, `Enter a year between 1900 and ${currentYear}.`);
    }
  };
  const validateProfile = (profile, prefix) => {
    REGISTRATION_YES_NO_FIELDS.forEach(([field]) => {
      if (profile[field] == null) setError(`${prefix}.${field}`, 'This field is required.');
    });

    if (profile.hasWorkedDole === true) {
      validateYear(profile.doleEmploymentYear, `${prefix}.doleEmploymentYear`);
    }
    if (profile.hasReceivedGovernmentAssistance === true) {
      if (!profile.govAssistanceAvailed?.length) {
        setError(`${prefix}.govAssistanceAvailed`, 'Select at least one assistance type.');
      }
      validateYear(profile.governmentAssistanceYear, `${prefix}.governmentAssistanceYear`);
    }
  };

  if (!form.headFirstName?.trim()) setError('headFirstName', 'This field is required.');
  if (!form.headLastName?.trim()) setError('headLastName', 'This field is required.');
  if (!form.barangay?.trim()) setError('barangay', 'This field is required.');
  if (!form.purok?.trim()) setError('purok', 'This field is required.');
  validateAge(form.age, 'headAge');
  validateIncome(form.monthlyIncome, 'headMonthlyIncome');
  validateProfile(form, 'head');

  form.members.forEach((member, index) => {
    const prefix = `member-${index}`;
    if (!member.firstName?.trim()) setError(`${prefix}.firstName`, 'This field is required.');
    if (!member.lastName?.trim()) setError(`${prefix}.lastName`, 'This field is required.');
    validateAge(member.age, `${prefix}.age`);
    validateIncome(member.monthlyIncome, `${prefix}.monthlyIncome`);
    validateProfile(member, prefix);
  });

  return errors;
}

function ValidatedMobileField({ as: Control = 'input', field, errors, className = '', children, ...props }) {
  const error = errors[field];
  const errorId = `${field}-error`;

  return (
    <div className="vin-mob-validated-field">
      {createElement(Control, {
        ...props,
        className: `${className}${error ? ' vin-mob-field-invalid' : ''}`,
        'data-validation-field': field,
        'aria-invalid': error ? 'true' : undefined,
        'aria-describedby': error ? errorId : undefined,
      }, children)}
      {error && <span id={errorId} className="vin-mob-field-error" role="alert">{error}</span>}
    </div>
  );
}

/* ──────────────────────────────────────────────
   Helpers
   ────────────────────────────────────────────── */
function genStubCode() {
  return `STB-${String(Date.now()).slice(-6)}`;
}

function findDuplicateHolder(households, targetHHId, memberName) {
  if (!memberName || !Array.isArray(households)) return null;
  return households.find(
    (h) =>
      h &&
      h.id !== targetHHId &&
      h.stubIssued &&
      (h.name === memberName || (Array.isArray(h.members) && h.members.some((m) => (m?.name || m) === memberName)))
  );
}

function getMobileMemberName(member) {
  if (typeof member === 'string') return member.trim();
  const nameParts = [
    member?.firstName || member?.first_name,
    member?.middleName || member?.middle_name,
    member?.lastName || member?.last_name,
  ].filter(Boolean);
  return nameParts.join(' ').trim() ||
    String(member?.fullName || member?.full_name || member?.name || '').trim();
}

function getMemberCategoryText(categories) {
  const values = Array.isArray(categories) ? categories : categories ? [categories] : [];
  return values
    .map((value) => String(value).trim())
    .filter((label) => label && label.toLowerCase() !== 'none')
    .join(', ');
}

function getHouseholdRoomLabel(household, centers) {
  const summary = getHouseholdRoomSummary(household);
  const roomName = summary.roomName !== 'Unassigned'
    ? summary.roomName
    : summary.roomId && getCenterRoomName(centers, household?.centerId, summary.roomId);
  if (roomName) return roomName;
  if (summary.roomId && summary.roomId !== household?.roomId) return 'Assigned room';
  return household?.room || 'Unassigned';
}

/* ──────────────────────────────────────────────
   Household Details & QR Panel
   ────────────────────────────────────────────── */
function StubIssuancePanel({ household, households, centers, onClose }) {
  const householdHeadName = String(household?.name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const members = (Array.isArray(household?.members) ? household.members : []).filter((member) => {
    const memberName = getMobileMemberName(member).replace(/\s+/g, ' ').toLowerCase();
    const relationship = String(
      member?.relationship || member?.relationshipToHead || member?.relationship_to_head || ''
    ).trim().toLowerCase();
    return !(
      member?.isHead ||
      member?.is_household_head ||
      relationship === 'head' ||
      (householdHeadName && memberName === householdHeadName)
    );
  });
  const totalFamilyMembers = members.length + 1;
  const householdCategories = getMemberCategoryText(household?.vulnerabilities);
  const duplicates = members
    .map((m) => {
      const name = getMobileMemberName(m);
      return { member: name, holder: findDuplicateHolder(households, household.id, name) };
    })
    .filter((d) => d.holder);
  const alreadyIssued = !!household.stubIssued;
  const isDecamped = ['Decamped', 'Returned Home'].includes(household.evacueeStatus);
  const departureStatus = household.evacueeStatusRaw?.trim().toLowerCase() === 'returned home'
    ? 'Returned Home'
    : 'Decamped';
  const needsRoom = isHouseholdNeedsRoom(household);

  return (
    <div className="vin-mob-sheet-overlay" onClick={onClose}>
      <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()}>
        <div className="vin-mob-sheet-header">
          <h2 className="vin-mob-sheet-title">Household Details</h2>
          <button type="button" className="vin-mob-sheet-close" onClick={onClose}><X size={18} /></button>
        </div>

        {/* Household card */}
        <div className="vin-hh-stub-card">
          <div className="vin-mob-profile-top">
            <div className="vin-mob-avatar-circle" style={{ width: 44, height: 44 }}><User size={20} /></div>
            <div>
              <div style={{ fontWeight: 800, fontSize: '1rem' }}>{household.name}</div>
              <div style={{ fontSize: '.78rem', color: '#64748b' }}>Household Head</div>
            </div>
            {(() => {
              const isActive = household.evacueeStatus === 'Active' || (
                !household.evacueeStatus &&
                household.center &&
                household.center !== 'Unassigned Center' &&
                household.room &&
                household.room.trim().toLowerCase() !== 'unassigned'
              );
              if (needsRoom) {
                return (
                  <span className="vin-hh-badge-needsroom" style={{ marginLeft: 'auto' }}>
                    <Clock size={12} />
                    <span>Needs Room</span>
                  </span>
                );
              }
              return (
                <span className={isActive ? 'vin-hh-badge-issued' : 'vin-hh-badge-notissued'} style={{ marginLeft: 'auto' }}>
                  <img
                    src={isActive ? checkIcon : removeIcon}
                    alt=""
                    className="vin-badge-img-icon"
                  />
                  <span>{isActive ? 'Active' : 'Not Active'}</span>
                </span>
              );
            })()}
          </div>
          <div className="vin-hh-stub-meta">
            <div><span className="vin-mob-field-label">ROOM</span><div>{getHouseholdRoomLabel(household, centers)}</div></div>
            <div><span className="vin-mob-field-label">MEMBERS</span><div>{totalFamilyMembers}</div></div>
            <div><span className="vin-mob-field-label">BARANGAY</span><div>{household.barangay || 'Unassigned'}</div></div>
            <div><span className="vin-mob-field-label">PUROK / SITIO</span><div>{household.purok || 'Unassigned'}</div></div>
            <div>
              <span className="vin-mob-field-label">CENTER</span>
              <div style={{ fontSize: '.8rem' }}>
                {(household.centerId || household.assignedCommunityCenter) && (
                  <Building2 size={13} style={{ display: 'inline', marginRight: 4, verticalAlign: '-2px' }} />
                )}
                {household.centerId ? household.center : (household.assignedCommunityCenter || household.center)}
              </div>
            </div>
            {householdCategories && (
              <div><span className="vin-mob-field-label">CATEGORY</span><div>{householdCategories}</div></div>
            )}
          </div>
        </div>

        {/* Members */}
        <div className="vin-hh-members-section">
          <span className="vin-mob-input-label">FAMILY MEMBERS</span>
          {members.length === 0 ? (
            <div style={{ fontSize: '.8rem', color: '#94a3b8', fontStyle: 'italic', padding: '6px 0' }}>
              {(household?.familyCount || 1) > 1 ? 'Loading family members...' : 'No additional members registered'}
            </div>
          ) : (
            members.map((m, i) => {
              const memberName = getMobileMemberName(m);
              const resolvedMemberRoom = m?.roomName ||
                m?.room_name ||
                m?.room?.room_name ||
                (typeof m?.room === 'string' ? m.room : null) ||
                (m?.roomId && getCenterRoomName(centers, household?.centerId, m.roomId));
              const hasSeparateMemberRoom = m?.roomId && m.roomId !== household?.roomId;
              const memberRoom = resolvedMemberRoom ||
                (hasSeparateMemberRoom ? 'Assigned room' : household?.room || 'Unassigned');
              const categories = getMemberCategoryText(m.vulnerabilities);
              return (
              <div key={i} className="vin-hh-member-row">
                <User size={14} className="vin-hh-member-icon" />
                <span>{memberName}</span>
                <span className="vin-hh-member-meta">{m.age} • {m.sex}{categories ? ` • Category: ${categories}` : ''}
                  {memberRoom ? ` • ${formatRoomLabel(memberRoom)}` : ''}
                </span>
              </div>
              );
            })
          )}
        </div>

        {/* Duplicate warning */}
        {duplicates.length > 0 && (
          <div className="vin-hh-dup-banner">
            <AlertTriangle size={16} />
            <div>
              {duplicates.map((d, i) => (
                <div key={i}>
                  <strong>⚠️ {d.member}</strong> is already listed under issued stub{' '}
                  <strong>{d.holder.stubCode}</strong> (HH: {d.holder.name})
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Unique Household QR Code (Always present upon registration) */}
        <div className="vin-hh-issued-block" style={{ marginTop: 14 }}>
          <div style={{ textAlign: 'center' }}>
            <div className="vin-mob-input-label" style={{ marginBottom: 6 }}>
              {alreadyIssued ? 'OFFICIAL RELIEF STUB CODE' : 'OFFICIAL HOUSEHOLD CODE'}
            </div>
            <div className="vin-hh-stub-code-display">
              {household.stubCode || household.householdCode || `HH-${household.id}`}
            </div>
            <div style={{ marginTop: 12, display: 'inline-block', padding: 8, background: '#ffffff', borderRadius: 12, border: '1px solid #e2e8f0' }}>
              <QRCodeSVG
                id={`panel-qr-${household.id}`}
                value={household.stubCode || household.householdCode || String(household.id)}
                size={140}
                level="M"
                bgColor="#ffffff"
                fgColor="#6b21a8"
              />
            </div>
            <div style={{ marginTop: 4, fontSize: '0.78rem', color: alreadyIssued ? '#6b21a8' : '#64748b' }}>
              {alreadyIssued
                ? '✓ Status: Relief Pack Claimed'
                : 'Present this QR code at the Evacuee Monitoring / Relief desk to claim assistance.'}
            </div>
          </div>
        </div>

        {isDecamped && (
          <div
            style={{
              marginTop: 10,
              padding: '10px 14px',
              borderRadius: '10px',
              background: '#f1f5f9',
              border: '1px solid #e2e8f0',
              color: '#64748b',
              fontWeight: 600,
              fontSize: '0.82rem',
              textAlign: 'center',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <LogOut size={14} />
            {departureStatus === 'Returned Home'
              ? 'Household has returned home and is no longer active at the evacuation center'
              : 'Household has decamped from the evacuation center'}
          </div>
        )}
      </div>
    </div>
  );
}

/* ──────────────────────────────────────────────
   Filter Dropdown (legacy — replaced by HHFilterSheet)
   ────────────────────────────────────────────── */

/* ──────────────────────────────────────────────
   Household Filter Sheet (bottom-sheet panel)
   ────────────────────────────────────────────── */
function HHFilterSheet({ filterStatus, filterPurok, purokOptions = [], onApply, onClose }) {
  /* Local draft state — only committed when user taps "Show results" */
  const [draftStatus, setDraftStatus] = useState(filterStatus);
  const [draftPurok, setDraftPurok] = useState(filterPurok);

  const handleReset = () => {
    setDraftStatus('All');
    setDraftPurok('All Puroks');
  };

  const handleApply = () => {
    onApply(draftStatus, draftPurok);
    onClose();
  };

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
          <div className="vin-hh-filter-section-label">Evacuee Status</div>
          <div className="vin-hh-filter-pills-row">
            {[
              { id: 'All', label: 'All' },
              { id: 'Active', label: 'Active' },
              { id: 'Needs Room', label: 'Needs Room' },
              { id: 'Not Active', label: 'Not Active' },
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

        {/* Purok Filter */}
        <div className="vin-hh-filter-section">
          <label className="vin-hh-filter-section-label" htmlFor="mobile-household-purok-filter">Purok</label>
          <div className="vin-hh-filter-select-wrap">
            <select
              id="mobile-household-purok-filter"
              className="vin-hh-filter-select"
              value={draftPurok}
              onChange={(event) => setDraftPurok(event.target.value)}
            >
              <option value="All Puroks">All Puroks</option>
              {purokOptions.map((purok) => (
                <option key={purok} value={purok}>{purok}</option>
              ))}
            </select>
            <ChevronDown size={16} className="vin-hh-filter-select-icon" />
          </div>
        </div>

        {/* Show Results Button */}
        <button type="button" className="vin-hh-filter-sheet-apply" onClick={handleApply}>
          Apply Filters
        </button>
      </div>

    </div>
  );
}

function formatRoomLabel(roomName) {
  const clean = String(roomName || '').trim();
  if (!clean || clean.toLowerCase() === 'unassigned') return 'Unassigned';
  if (/^(multiple rooms|assigned room)$/i.test(clean)) return clean;
  return /^room\b/i.test(clean) ? clean : `Room ${clean}`;
}

function getPlacementMemberCount(placement, householdsList = [], roomId = null, roomName = null) {
  const household = householdsList.find((item) => item.id === placement?.household_id) ||
    placement?.household;
  return getHouseholdRoomOccupancy(
    household,
    roomId,
    roomName,
    placement?.room_id || household?.roomId || null,
    placement?.room?.room_name || placement?.room_name || household?.room || null
  );
}

/* ──────────────────────────────────────────────
   Room Assignment Sheet
   ────────────────────────────────────────────── */
function RoomAssignSheet({ household, center, centers = [], centerRooms, onAssign, onOpenTransfer, onClose }) {
  const [selectedCenterId, setSelectedCenterId] = useState(center?.id || household.centerId || '');
  const [showCenterPicker, setShowCenterPicker] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [capacityWarningRoom, setCapacityWarningRoom] = useState(null);

  const activeCenter = centers.find((c) => c.id === selectedCenterId) || (!selectedCenterId ? null : center);
  const selectedCenter = activeCenter?.displayName || activeCenter?.name || '';
  const rooms = (activeCenter?.id && centerRooms?.[activeCenter.id]) || activeCenter?.rooms || [];
  const neededSlots = household.familyCount || 1;
  const householdHasActiveRoom = household.evacueeStatus === 'Active';
  const isCurrentRoom = (room) =>
    householdHasActiveRoom &&
    Boolean(activeCenter?.id) &&
    (household.centerId === activeCenter.id || household.center === selectedCenter) &&
    ((room.dbId && household.roomId === room.dbId) || household.room === room.id || household.room === room.name);

  // Auto-Assign Logic
  const assignRoom = async (room, successMessage) => {
    if (!activeCenter?.id) {
      setFeedback({ type: 'error', message: 'Please select an evacuation center above before assigning a room.' });
      return;
    }

    try {
      const result = await onAssign(household.id, room, activeCenter.id, neededSlots);
      if (result?.success === false) {
        setFeedback({ type: 'error', message: result.message });
        return;
      }
      setFeedback({ type: 'success', message: successMessage });
    } catch (error) {
      setFeedback({
        type: 'error',
        message: error.message || 'Could not assign this household. Please try again.',
      });
    }
  };

  const dismissFeedback = () => {
    const assignmentSucceeded = feedback?.type === 'success';
    setFeedback(null);
    if (assignmentSucceeded) onClose();
  };

  const handleAutoAssign = () => {
    if (!activeCenter?.id) {
      setFeedback({ type: 'error', message: 'Please select an evacuation center above first.' });
      return;
    }

    // Look for first room that has enough space and isn't already the current room
    const candidate = rooms.find(
      (room) => !isCurrentRoom(room) && (room.capacity - room.occupied) >= neededSlots
    );

    if (!candidate) {
      if (rooms.some((room) => isCurrentRoom(room) &&
        (room.capacity - room.occupied + neededSlots) >= neededSlots)) {
        setFeedback({
          type: 'info',
          message: `${household.name} is already assigned to ${formatRoomLabel(household.room)}, which has adequate capacity!`,
        });
        return;
      }
      setFeedback({
        type: 'error',
        message: `Validation Error: No room in "${selectedCenter}" has enough free slots for this household.`,
      });
      return;
    }

    const label = candidate.name && candidate.name !== candidate.id
      ? `${candidate.id} (${candidate.name})`
      : formatRoomLabel(candidate.id);
    assignRoom(candidate, `Auto-assigned to ${label} at ${selectedCenter}!`);
  };

  // Manual Assign Logic with validation
  const handleManualAssign = (room) => {
    if (isCurrentRoom(room)) {
      setFeedback({
        type: 'info',
        message: `${household.name} is already assigned to ${formatRoomLabel(room.name || room.id)}.`,
      });
      return;
    }

    const remaining = room.capacity - room.occupied;
    if (remaining < neededSlots) {
      setCapacityWarningRoom({
        room,
        remaining: Math.max(0, remaining),
        projected: room.occupied + neededSlots,
      });
      return;
    }

    assignRoom(room, `Successfully assigned ${household.name} to ${formatRoomLabel(room.name || room.id)} at ${selectedCenter}!`);
  };

  return (
    <div className="vin-mob-sheet-overlay" onClick={onClose} style={{ alignItems: 'center', padding: 20, zIndex: 1000 }}>
      <div className="vin-mob-sheet-content vin-room-sheet-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520, borderRadius: 20 }}>
        {/* Header */}
        <div className="vin-mob-sheet-header">
          <div>
            <h2 className="vin-mob-sheet-title">Assign Room</h2>
            <p className="vin-room-sheet-desc">
              Choose an evacuation center and allocate a room with capacity validation
            </p>
          </div>
          <button type="button" className="vin-mob-sheet-close vin-room-sheet-close" onClick={onClose} aria-label="Close">
            <X size={24} />
          </button>
        </div>

        {/* Household Info Card */}
        <div className="vin-room-hh-banner">
          <div className="vin-room-hh-left">
            <div className="vin-mob-avatar-circle" style={{ width: 40, height: 40, fontSize: '.9rem' }}>
              <User size={18} />
            </div>
            <div>
              <div className="vin-room-hh-name">{household.name}</div>
              <div className="vin-room-hh-sub">
                <span><strong>{neededSlots}</strong> family members</span>
                <span className="vin-mob-sub-dot">•</span>
                <span>Current: <strong className={!householdHasActiveRoom || household.room === 'Unassigned' || !household.room ? 'vin-txt-amber' : 'vin-txt-green'}>
                  {formatRoomLabel(householdHasActiveRoom ? household.room : 'Unassigned')}
                </strong></span>
              </div>
            </div>
          </div>
        </div>

        {/* Selectable Evacuation Center */}
        <div className="vin-room-center-select-wrap">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className="vin-mob-input-label" style={{ margin: 0 }}>
              <Building size={13} style={{ display: 'inline', marginRight: 4, verticalAlign: '-1px' }} />
              EVACUATION CENTER
            </span>
            {onOpenTransfer && (
              <button
                type="button"
                className="vin-room-switch-center-btn"
                onClick={() => {
                  onClose();
                  onOpenTransfer(household);
                }}
              >
                <ArrowRightLeft size={12} />
                <span>Transfer (No Room Yet)</span>
              </button>
            )}
          </div>
          <div
            className="vin-hh-filter-select-wrap vin-hh-filter-tap-field"
            onClick={() => setShowCenterPicker(true)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && setShowCenterPicker(true)}
          >
            <div
              className="vin-hh-filter-select-display-txt"
              style={!selectedCenter ? { color: '#94a3b8', fontWeight: 500 } : undefined}
            >
              {selectedCenter || 'Tap to choose an evacuation center'}
            </div>
            <ChevronDown size={16} className="vin-hh-filter-select-icon" />
          </div>
        </div>

        {showCenterPicker && (
          <CenterSelectSheet
            selected={selectedCenter}
            centersList={centers}
            showAllOption={false}
            allCentersSub="Search and pick an evacuation center"
            onSelect={(centerLabel) => {
              const matched = centers.find(
                (c) => c.displayName === centerLabel || c.name === centerLabel
              );
              if (matched) {
                setSelectedCenterId(matched.id);
                setFeedback(null);
              }
              setShowCenterPicker(false);
            }}
            onClose={() => setShowCenterPicker(false)}
          />
        )}

        {/* Over-capacity warning confirmation */}
        {capacityWarningRoom && (
          <div
            className="vin-room-result-overlay"
            onClick={() => setCapacityWarningRoom(null)}
          >
            <div
              className="vin-room-result-panel error"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="vin-room-cap-warn-title"
              aria-describedby="vin-room-cap-warn-message"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="vin-room-result-icon">
                <AlertTriangle size={24} />
              </div>
              <h3 id="vin-room-cap-warn-title">Room Capacity Warning</h3>
              <p id="vin-room-cap-warn-message">
                {formatRoomLabel(capacityWarningRoom.room.name || capacityWarningRoom.room.id)} only has{' '}
                <strong>{capacityWarningRoom.remaining}</strong> free slots, but {household.name} needs{' '}
                <strong>{neededSlots}</strong>. Assigning will bring occupancy to{' '}
                <strong>{capacityWarningRoom.projected}/{capacityWarningRoom.room.capacity}</strong>.
              </p>
              <div style={{ display: 'flex', gap: 10, width: '100%' }}>
                <button
                  type="button"
                  style={{ flex: 1, background: '#f1f5f9', color: '#334155' }}
                  onClick={() => setCapacityWarningRoom(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  style={{ flex: 1, background: '#d97706', color: '#ffffff' }}
                  onClick={() => {
                    const targetRoom = capacityWarningRoom.room;
                    setCapacityWarningRoom(null);
                    assignRoom(
                      targetRoom,
                      `Assigned ${household.name} to ${formatRoomLabel(targetRoom.name || targetRoom.id)} (over capacity).`
                    );
                  }}
                >
                  Assign Anyway
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Assignment result dialog */}
        {feedback && (
          <div
            className="vin-room-result-overlay"
            onClick={dismissFeedback}
          >
            <div
              className={`vin-room-result-panel ${feedback.type}`}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="vin-room-result-title"
              aria-describedby="vin-room-result-message"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="vin-room-result-icon">
                {feedback.type === 'error'
                  ? <AlertTriangle size={24} />
                  : <CheckCircle2 size={24} />}
              </div>
              <h3 id="vin-room-result-title">
                {feedback.type === 'success' ? 'Room Assigned' : feedback.type === 'error' ? 'Unable to Assign' : 'Assignment Notice'}
              </h3>
              <p id="vin-room-result-message">{feedback.message}</p>
              <button type="button" onClick={dismissFeedback}>
                {feedback.type === 'success' ? 'Done' : 'OK'}
              </button>
            </div>
          </div>
        )}

        {/* Room List Header with Auto-Assign Button placed at the right side */}
        <div className="vin-room-list-header">
          <span className="vin-room-list-title">ROOM CAPACITY &amp; STATUS</span>
          <button
            type="button"
            className="vin-auto-assign-action-btn"
            onClick={handleAutoAssign}
            disabled={!activeCenter?.id}
          >
            Auto-Assign
          </button>
        </div>

        {/* Rooms Grid */}
        <div className="vin-room-cards-container">
          {!activeCenter?.id && (
            <p className="vin-room-empty">Select an evacuation center above to view its rooms and assign this household.</p>
          )}
          {activeCenter?.id && rooms.length === 0 && (
            <p className="vin-room-empty">No rooms are configured for {selectedCenter}.</p>
          )}
          {rooms.map((room) => {
            const remaining = Math.max(0, room.capacity - room.occupied);
            const percentFilled = Math.min(100, Math.round((room.occupied / room.capacity) * 100));
            const isCurrent = isCurrentRoom(room);
            const hasCapacity = remaining >= neededSlots;
            const isFull = remaining <= 0;

            let cardCls = 'available';
            if (isCurrent) cardCls = 'current';
            else if (isFull) cardCls = 'full';
            else if (!hasCapacity) cardCls = 'insufficient';

            return (
              <div key={room.dbId || room.id} className={`vin-room-card-box ${cardCls}`}>
                <div className="vin-room-card-top-row">
                  <div>
                    <div className="vin-room-card-id">{room.id}</div>
                    <div className="vin-room-card-subname">{room.name}</div>
                  </div>

                  <span className={`vin-room-status-chip ${isCurrent ? 'current' : isFull ? 'full' : hasCapacity ? 'available' : 'low'}`}>
                    {isCurrent ? 'Current Room' : isFull ? 'Full (0 free)' : `${remaining} slots free`}
                  </span>
                </div>

                {/* Progress bar */}
                <div className="vin-room-progress-track">
                  <div
                    className={`vin-room-progress-bar ${isFull ? 'full' : percentFilled > 75 ? 'warn' : 'ok'}`}
                    style={{ width: `${percentFilled}%` }}
                  />
                </div>

                {/* Capacity stats */}
                <div className="vin-room-card-stats-row">
                  <span>Occupancy: <strong>{room.occupied}/{room.capacity}</strong> ({percentFilled}%)</span>
                  <span>
                    {isCurrent ? (
                      <span className="vin-badge-green-txt">Assigned</span>
                    ) : hasCapacity ? (
                      <span className={remaining - neededSlots <= 2 || percentFilled >= 80 ? 'vin-badge-amber-txt' : 'vin-badge-green-txt'}>
                        {remaining - neededSlots <= 2 || percentFilled >= 80
                          ? `Fits ${neededSlots} (Near capacity)`
                          : `Fits ${neededSlots} pers.`}
                      </span>
                    ) : isFull ? (
                      <span className="vin-badge-red-txt">No space (Over capacity)</span>
                    ) : (
                      <span className="vin-badge-amber-txt">Needs {neededSlots} slots</span>
                    )}
                  </span>
                </div>

                {/* Assign Button */}
                <button
                  type="button"
                  disabled={isCurrent}
                  className={`vin-room-select-btn ${isCurrent ? 'btn-current' : hasCapacity ? 'btn-fit' : 'btn-disabled'}`}
                  onClick={() => handleManualAssign(room)}
                >
                  {isCurrent ? 'Current Room ✓' : hasCapacity ? `Assign Room ${room.id}` : 'Room Full / No Space'}
                </button>
              </div>
            );
          })}
        </div>

      </div>
    </div>
  );
}

/* ──────────────────────────────────────────────
   Transfer to Another Evacuation Center Sheet
   ────────────────────────────────────────────── */
function TransferCenterSheet({ household, centers, centerRooms, currentStationId, onTransfer, onClose }) {
  const currentCenterId = household.centerId || currentStationId || '';
  const defaultTargetCenter =
    centers.find((c) => c.id !== currentCenterId)?.id ||
    centers[0]?.id ||
    '';

  const [targetCenterId, setTargetCenterId] = useState(defaultTargetCenter);
  const [showCenterPicker, setShowCenterPicker] = useState(false);
  const [assignLater, setAssignLater] = useState(true);
  const [selectedRoom, setSelectedRoom] = useState(null);
  const [confirmTransferOpen, setConfirmTransferOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const targetCenter = centers.find((c) => c.id === targetCenterId) || null;
  const targetCenterName = targetCenter?.displayName || targetCenter?.name || '';
  const rooms = (targetCenterId && centerRooms?.[targetCenterId]) || targetCenter?.rooms || [];
  const neededSlots = household.familyCount || 1;
  const selectedRoomDetails = selectedRoom
    ? rooms.find((room) =>
      (room.dbId && selectedRoom.dbId && room.dbId === selectedRoom.dbId) ||
      room.id === selectedRoom.id
    )
    : null;
  const isAlreadyUnassignedHere =
    targetCenterId === household.centerId &&
    !household.roomId &&
    (!household.room || String(household.room).trim().toLowerCase() === 'unassigned');

  const isCurrentRoom = (room) =>
    household.centerId === targetCenterId &&
    (household.room === room.id || household.room === room.name || (room.dbId && household.roomId === room.dbId));

  const dismissFeedback = () => {
    const succeeded = feedback?.type === 'success';
    setFeedback(null);
    if (succeeded) onClose();
  };

  const handleAutoPickRoom = () => {
    const candidate = rooms.find(
      (room) => !isCurrentRoom(room) && (room.capacity - room.occupied) >= neededSlots
    );
    if (!candidate) {
      setFeedback({
        type: 'error',
        message: `No room in "${targetCenterName}" has ${neededSlots} free slot(s). You can keep "Assign Room Later (Unassigned)" selected instead.`,
      });
      return;
    }
    setSelectedRoom(candidate);
  };

  const handleConfirmTransfer = async () => {
    if (!targetCenterId) {
      setFeedback({ type: 'error', message: 'Please select a destination evacuation center.' });
      return;
    }

    if (assignLater && isAlreadyUnassignedHere) {
      setFeedback({
        type: 'info',
        message: `${household.name} is already at ${targetCenterName} waiting for a room assignment.`,
      });
      return;
    }

    if (!assignLater) {
      if (!selectedRoom) {
        setFeedback({ type: 'error', message: 'Select a room below or choose "Assign Room Later (Unassigned)".' });
        return;
      }
      if (!selectedRoomDetails) {
        setFeedback({ type: 'error', message: 'That room is no longer available. Please select another room.' });
        return;
      }
      if (isCurrentRoom(selectedRoomDetails)) {
        setFeedback({
          type: 'info',
          message: `${household.name} is already in ${selectedRoomDetails.name || selectedRoomDetails.id} at ${targetCenterName}.`,
        });
        return;
      }
      const remaining = (selectedRoomDetails.capacity || 0) - (selectedRoomDetails.occupied || 0);
      if (remaining < neededSlots) {
        setFeedback({
          type: 'error',
          message: `${selectedRoomDetails.name || selectedRoomDetails.id} only has ${Math.max(0, remaining)} free slot(s), but this household needs ${neededSlots}.`,
        });
        return;
      }
    }

    setConfirmTransferOpen(true);
  };

  const executeTransfer = async () => {
    setConfirmTransferOpen(false);
    setIsSubmitting(true);
    try {
      const result = await onTransfer(household.id, {
        centerId: targetCenterId,
        room: assignLater ? null : selectedRoomDetails,
        assignRoomLater: assignLater,
      });
      if (result?.success === false) {
        setFeedback({ type: 'error', message: result.message });
        return;
      }
      const roomLabel = assignLater
        ? 'Unassigned (Needs Room upon arrival)'
        : (selectedRoomDetails.name || selectedRoomDetails.id);
      setFeedback({
        type: 'success',
        message: `${household.name} has been transferred to ${targetCenterName} — ${roomLabel}.`,
      });
    } catch (error) {
      setFeedback({
        type: 'error',
        message: error.message || 'Could not transfer this household. Please try again.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="vin-mob-sheet-overlay" onClick={onClose} style={{ alignItems: 'center', padding: 20, zIndex: 1000 }}>
      <div className="vin-mob-sheet-content vin-room-sheet-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520, borderRadius: 20 }}>
        <div className="vin-mob-sheet-header">
          <div>
            <h2 className="vin-mob-sheet-title">Transfer to Center</h2>
            <p className="vin-room-sheet-desc">
              Move this household to another evacuation center with or without a room yet
            </p>
          </div>
          <button type="button" className="vin-mob-sheet-close vin-room-sheet-close" onClick={onClose} aria-label="Close" disabled={isSubmitting}>
            <X size={24} />
          </button>
        </div>

        {/* Household Banner */}
        <div className="vin-room-hh-banner">
          <div className="vin-room-hh-left">
            <div className="vin-mob-avatar-circle" style={{ width: 40, height: 40, fontSize: '.9rem' }}>
              <User size={18} />
            </div>
            <div>
              <div className="vin-room-hh-name">{household.name}</div>
              <div className="vin-room-hh-sub">
                <span><strong>{neededSlots}</strong> family {neededSlots === 1 ? 'member' : 'members'}</span>
                <span className="vin-mob-sub-dot">•</span>
                <span>Current: <strong>{household.centerId ? household.center : 'Not at a center'}</strong>
                  {household.centerId && household.room && household.room !== 'Unassigned' ? ` (${household.room})` : household.centerId ? ' (No Room)' : ''}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Destination Evacuation Center */}
        <div className="vin-room-center-select-wrap">
          <span className="vin-mob-input-label">
            <Building size={13} style={{ display: 'inline', marginRight: 4, verticalAlign: '-1px' }} />
            DESTINATION EVACUATION CENTER
          </span>
          <div
            className="vin-hh-filter-select-wrap vin-hh-filter-tap-field"
            onClick={() => !isSubmitting && setShowCenterPicker(true)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && !isSubmitting && setShowCenterPicker(true)}
          >
            <div
              className="vin-hh-filter-select-display-txt"
              style={!targetCenterName ? { color: '#94a3b8', fontWeight: 500 } : undefined}
            >
              {targetCenterName || 'Tap to choose destination center'}
            </div>
            <ChevronDown size={16} className="vin-hh-filter-select-icon" />
          </div>
        </div>

        {showCenterPicker && (
          <CenterSelectSheet
            selected={targetCenterName}
            centersList={centers}
            showAllOption={false}
            allCentersSub="Search and select the destination evacuation center"
            onSelect={(centerLabel) => {
              const matched = centers.find(
                (c) => c.displayName === centerLabel || c.name === centerLabel
              );
              if (matched) {
                setTargetCenterId(matched.id);
                setSelectedRoom(null);
              }
              setShowCenterPicker(false);
            }}
            onClose={() => setShowCenterPicker(false)}
          />
        )}

        {/* Transfer confirmation dialog */}
        {confirmTransferOpen && (
          <div className="vin-room-result-overlay" onClick={() => setConfirmTransferOpen(false)}>
            <div
              className="vin-room-result-panel info"
              role="alertdialog"
              aria-modal="true"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="vin-room-result-icon">
                <AlertTriangle size={24} />
              </div>
              <h3>Confirm Center Transfer</h3>
              <p>
                Transfer <strong>{household.name}</strong> ({neededSlots} member{neededSlots === 1 ? '' : 's'}) to{' '}
                <strong>{targetCenterName}</strong>
                {assignLater
                  ? ' with no room assigned yet?'
                  : ` (${selectedRoomDetails?.name || selectedRoomDetails?.id})?`}
              </p>
              <div style={{ display: 'flex', gap: 10, width: '100%' }}>
                <button
                  type="button"
                  style={{ flex: 1, background: '#f1f5f9', color: '#334155' }}
                  onClick={() => setConfirmTransferOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  style={{ flex: 1, background: '#6d28d9', color: '#ffffff' }}
                  onClick={executeTransfer}
                >
                  Confirm Transfer
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Optional Room Selection Toggle */}
        <label className={`vin-transfer-optional-room ${!assignLater ? 'active' : ''}`}>
          <input
            type="checkbox"
            checked={!assignLater}
            onChange={(e) => {
              const chooseNow = e.target.checked;
              setAssignLater(!chooseNow);
              if (!chooseNow) setSelectedRoom(null);
            }}
            disabled={isSubmitting}
          />
          <div className="vin-transfer-optional-text">
            <span className="vin-transfer-optional-title">
              Choose a room now <span className="vin-transfer-optional-badge">Optional</span>
            </span>
            <span className="vin-transfer-optional-sub">
              Leave unchecked to transfer to {targetCenterName || 'this center'} without choosing a room yet.
            </span>
          </div>
        </label>

        {/* Optional Room Grid when "Choose a Room Now" is active */}
        {!assignLater && (
          <>
            <div className="vin-room-list-header">
              <span className="vin-room-list-title">ROOMS AT {targetCenterName.toUpperCase()}</span>
              <button
                type="button"
                className="vin-auto-assign-action-btn"
                onClick={handleAutoPickRoom}
                disabled={!rooms.length || isSubmitting}
              >
                <Sparkles size={12} style={{ display: 'inline', marginRight: 4, verticalAlign: '-1px' }} />
                Auto-Pick
              </button>
            </div>
            <div className="vin-room-cards-container" style={{ maxHeight: 220, overflowY: 'auto' }}>
              {rooms.length === 0 ? (
                <p className="vin-room-empty">No rooms configured for {targetCenterName}. Use &ldquo;Assign Room Later&rdquo; instead.</p>
              ) : (
                rooms.map((room) => {
                  const remaining = Math.max(0, (room.capacity || 0) - (room.occupied || 0));
                  const percentFilled = room.capacity > 0 ? Math.min(100, Math.round(((room.occupied || 0) / room.capacity) * 100)) : 0;
                  const isCurrent = isCurrentRoom(room);
                  const isSelected = selectedRoomDetails?.id === room.id;
                  const hasCapacity = remaining >= neededSlots;
                  const isFull = remaining <= 0;

                  let cardCls = 'available';
                  if (isCurrent) cardCls = 'current';
                  else if (isSelected) cardCls = 'selected';
                  else if (isFull) cardCls = 'full';
                  else if (!hasCapacity) cardCls = 'insufficient';

                  return (
                    <div key={room.dbId || room.id} className={`vin-room-card-box ${cardCls}`}>
                      <div className="vin-room-card-top-row">
                        <div>
                          <div className="vin-room-card-id">{room.id}</div>
                          <div className="vin-room-card-subname">{room.name}</div>
                        </div>
                        <span className={`vin-room-status-chip ${isCurrent ? 'current' : isFull ? 'full' : hasCapacity ? 'available' : 'low'}`}>
                          {isCurrent ? 'Current Room' : isFull ? 'Full (0 free)' : `${remaining} free`}
                        </span>
                      </div>
                      <div className="vin-room-progress-track">
                        <div
                          className={`vin-room-progress-bar ${isFull ? 'full' : percentFilled > 75 ? 'warn' : 'ok'}`}
                          style={{ width: `${percentFilled}%` }}
                        />
                      </div>
                      <button
                        type="button"
                        disabled={isCurrent || !hasCapacity || isSubmitting}
                        className={`vin-room-select-btn ${isCurrent ? 'btn-current' : isSelected ? 'btn-selected' : hasCapacity ? 'btn-fit' : 'btn-disabled'}`}
                        onClick={() => setSelectedRoom(room)}
                      >
                        {isCurrent ? 'Current Room ✓' : isSelected ? `Selected (${room.id}) ✓` : hasCapacity ? `Select ${room.id}` : 'No Space'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}

        {/* Feedback overlay */}
        {feedback && (
          <div className="vin-room-result-overlay" onClick={dismissFeedback}>
            <div
              className={`vin-room-result-panel ${feedback.type}`}
              role="alertdialog"
              aria-modal="true"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="vin-room-result-icon">
                {feedback.type === 'error' ? <AlertTriangle size={24} /> : <CheckCircle2 size={24} />}
              </div>
              <h3>{feedback.type === 'success' ? 'Household Transferred' : feedback.type === 'error' ? 'Unable to Transfer' : 'Transfer Notice'}</h3>
              <p>{feedback.message}</p>
              <button type="button" onClick={dismissFeedback}>
                {feedback.type === 'success' ? 'Done' : 'OK'}
              </button>
            </div>
          </div>
        )}

        {/* Sheet Actions */}
        <div className="vin-transfer-sheet-footer">
          <button
            type="button"
            className="vin-hh-filter-sheet-apply"
            style={{ flex: 1, marginTop: 0 }}
            onClick={handleConfirmTransfer}
            disabled={isSubmitting || !targetCenterId || (!assignLater && !selectedRoomDetails)}
          >
            {isSubmitting
              ? 'Transferring...'
              : assignLater
              ? 'Transfer to Center'
              : `Transfer to ${selectedRoomDetails?.id || 'Room'}`}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   MAIN PAGE
   ══════════════════════════════════════════════ */
export default function MobileHouseholds() {
  const { centers } = useMobileCenter();
  const {
    households,
    setHouseholds,
    refresh: refreshHouseholds,
    error: householdFetchError,
    totalCount: dbTotalCount,
  } = useHouseholds(centers, { pollingIntervalMs: 300000 });
  const { activeEvent } = useActiveEvent();
  const { placements = [], refresh: refreshPlacements } = useEventRoomPlacements(
    activeEvent?.id,
    { pollingIntervalMs: 300000 }
  );

  const {
    assignedCenter,
    assignedCenterId,
    assignedCenterObj,
  } = useMobileCenter();

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('All');     // 'All' | 'Active' | 'Not Active'
  const [filterPurok, setFilterPurok] = useState('All Puroks');
  const [purokFilterCenterId, setPurokFilterCenterId] = useState('');
  const [purokOptions, setPurokOptions] = useState([]);
  const [showFilterSheet, setShowFilterSheet] = useState(false);
  const [openFilter, setOpenFilter] = useState(null);
  const [selectedHousehold, setSelectedHousehold] = useState(null);
  const [assigningHousehold, setAssigningHousehold] = useState(null);
  const [transferringHousehold, setTransferringHousehold] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [centerAssignments, setCenterAssignments] = useState([]);
  const [assignmentsLoadedCenterId, setAssignmentsLoadedCenterId] = useState('');
  const [assignmentsLoading, setAssignmentsLoading] = useState(false);
  const [assignmentsError, setAssignmentsError] = useState('');
  const [assignmentReload, setAssignmentReload] = useState(0);
  const pageSize = 5;

  const selectedHouseholdDetails = useMemo(() => {
    if (!selectedHousehold) return null;
    const latestHousehold = households.find((item) => item.id === selectedHousehold.id);
    if (!latestHousehold) return selectedHousehold;
    const latestMembers = new Map(
      (latestHousehold.members || [])
        .filter((member) => member.id)
        .map((member) => [String(member.id), member])
    );
    return {
      ...selectedHousehold,
      members: (selectedHousehold.members || []).map((member) => {
        const latestMember = member.id ? latestMembers.get(String(member.id)) : null;
        if (!latestMember) return member;
        return {
          ...member,
          name: getMobileMemberName(latestMember) || getMobileMemberName(member),
          roomId: latestMember.roomId || null,
          roomName: latestMember.roomName || null,
        };
      }),
    };
  }, [households, selectedHousehold]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setCurrentPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const queryCenterId = assignedCenterObj?.id || assignedCenterId || '';
  const currentCenter = centers.find((center) => center.id === queryCenterId) || assignedCenterObj || null;

  useEffect(() => {
    const channel = supabase
      .channel('mobile-household-assignment-sync')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'barangay_evacuation_assignments' },
        () => setAssignmentReload((value) => value + 1)
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(async () => {
      if (!queryCenterId) {
        if (active) {
          setCenterAssignments([]);
          setAssignmentsLoadedCenterId('');
          setAssignmentsError('');
          setAssignmentsLoading(false);
          setCurrentPage(1);
        }
        return;
      }

      if (active) {
        setAssignmentsLoading(true);
        setAssignmentsError('');
      }
      try {
        const assignments = await fetchBarangayEvacuationAssignments();
        if (active) {
          const directAssignments = assignments.filter((assignment) =>
            assignment.center_ids?.includes(queryCenterId) || assignment.center_id === queryCenterId
          );
          if (directAssignments.length === 0 && assignedCenterObj) {
            const fallbackB = getCenterCommunityBarangay(assignedCenterObj);
            if (fallbackB) {
              directAssignments.push({
                barangay: fallbackB,
                purok: 'ALL',
                center_ids: [queryCenterId],
              });
            }
          }
          setCenterAssignments(directAssignments);
          setAssignmentsLoadedCenterId(queryCenterId);
          setCurrentPage(1);
        }
      } catch (error) {
        if (active) {
          console.error('Could not load evacuation center community assignments:', error);
          setCenterAssignments([]);
          setAssignmentsLoadedCenterId(queryCenterId);
          setAssignmentsError(error.message || 'Could not load assigned barangays and puroks.');
        }
      } finally {
        if (active) setAssignmentsLoading(false);
      }
    });

    return () => {
      active = false;
    };
  }, [queryCenterId, assignmentReload]);

  const assignedLocations = useMemo(() => (
    queryCenterId
      ? assignmentsLoadedCenterId === queryCenterId
        ? centerAssignments.map(({ barangay, purok }) => ({ barangay, purok }))
        : []
      : null
  ), [queryCenterId, assignmentsLoadedCenterId, centerAssignments]);

  useEffect(() => {
    let active = true;
    const loadPurokOptions = async () => {
      try {
        const barangays = assignedLocations
          ? [...new Set(assignedLocations.map((location) => location.barangay).filter(Boolean))]
          : await fetchHouseholdBarangays();
        const puroksByBarangay = await Promise.all(
          barangays.map(async (barangay) => ({
            barangay,
            puroks: (await fetchHouseholdPuroks(barangay))
              .filter((purok) => String(purok).trim().toLowerCase() !== 'unassigned'),
          }))
        );
        const isAllPuroks = (value) => /^all(?:\s+assigned)?\s+puroks?$/i.test(String(value || '').trim());
        const options = puroksByBarangay.flatMap(({ barangay, puroks }) => {
          if (!assignedLocations) return puroks;
          const assignedForBarangay = assignedLocations.filter(
            (location) => String(location.barangay).toLowerCase() === String(barangay).toLowerCase()
          );
          if (assignedForBarangay.some((location) => isAllPuroks(location.purok))) return puroks;
          const allowed = new Set(assignedForBarangay.map((location) => String(location.purok).toLowerCase()));
          return puroks.filter((purok) => allowed.has(String(purok).toLowerCase()));
        });
        const uniqueOptions = [...new Map(
          options.map((purok) => [String(purok).toLowerCase(), purok])
        ).values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
        if (active) {
          setPurokOptions(uniqueOptions);
        }
      } catch (error) {
        if (active) {
          console.error('Could not load household purok filter options:', error);
          setPurokOptions([]);
        }
      }
    };

    loadPurokOptions();
    return () => {
      active = false;
    };
  }, [assignedLocations]);

  const optionsScopeReady = !queryCenterId || assignmentsLoadedCenterId === queryCenterId;
  const availablePurokOptions = optionsScopeReady ? purokOptions : [];
  const activePurokFilter = purokFilterCenterId === queryCenterId &&
    filterPurok !== 'All Puroks' && availablePurokOptions.includes(filterPurok)
    ? filterPurok
    : 'All Puroks';

  const {
    data: masterlistHouseholds,
    totalCount: masterlistTotalCount,
    loading: listLoading,
    error: masterlistError,
    refresh: refreshMasterlist,
  } = usePaginatedMasterlist({
    page: currentPage,
    pageSize,
    search: debouncedSearch,
    assignedLocations,
    stationCenterId: queryCenterId,
    purok: activePurokFilter === 'All Puroks' ? '' : activePurokFilter,
    evacueeStatus: filterStatus === 'All' ? '' : filterStatus,
    centersList: centers,
    enabled: !queryCenterId ||
      (!assignmentsLoading && assignmentsLoadedCenterId === queryCenterId),
  });
  const masterlistLoading = listLoading || assignmentsLoading;

  useEffect(() => {
    const handleMemberRoomsChanged = (event) => {
      if (!event.detail?.householdId) return;
      refreshHouseholds();
      refreshMasterlist();
    };
    window.addEventListener(HOUSEHOLD_MEMBER_ROOMS_CHANGED_EVENT, handleMemberRoomsChanged);
    return () => window.removeEventListener(HOUSEHOLD_MEMBER_ROOMS_CHANGED_EVENT, handleMemberRoomsChanged);
  }, [refreshHouseholds, refreshMasterlist]);

  const displayedSelectedHousehold = useMemo(() => {
    if (!selectedHouseholdDetails) return selectedHouseholdDetails;
    const householdWithRoomSummary = {
      ...selectedHouseholdDetails,
      room: getHouseholdRoomLabel(selectedHouseholdDetails, centers),
    };
    if (!queryCenterId) return householdWithRoomSummary;
    const assignedToSelectedCenter = centerAssignments.some((assignment) =>
      assignmentMatchesHousehold(assignment, householdWithRoomSummary)
    );
    if (!assignedToSelectedCenter) return householdWithRoomSummary;

    return {
      ...householdWithRoomSummary,
      assignedCommunityCenter: assignedCenterObj?.displayName || assignedCenterObj?.name || assignedCenter,
    };
  }, [selectedHouseholdDetails, queryCenterId, centerAssignments, assignedCenterObj, assignedCenter, centers]);
  const displayedAssigningHousehold = assigningHousehold;

  const centerRooms = useMemo(() => {
    const activeEventPlacements = (placements || []).filter((p) => p.status === 'Evacuated');
    const hasPlacements = activeEventPlacements.length > 0;
    return Object.fromEntries(centers.map((center) => {
      const rooms = sortRoomsNaturally(center.rooms || []).map((room) => {
        const centerPlacements = activeEventPlacements.filter((p) => p.center_id === center.id);
        const occupied = hasPlacements
          ? centerPlacements.reduce((sum, placement) => sum + getPlacementMemberCount(
            placement,
            households,
            room.dbId || null,
            room.name || room.id
          ), 0)
          : households
              .filter((h) => h.evacueeStatus === 'Active' && h.centerId === center.id)
              .reduce((sum, household) => sum + getHouseholdRoomOccupancy(
                household,
                room.dbId || null,
                room.name || room.id,
                household.roomId,
                household.room
              ), 0);
        return {
          ...room,
          occupied,
        };
      });
      return [center.id, rooms];
    }));
  }, [centers, placements, households]);
  const [feedbackDialog, setFeedbackDialog] = useState(null); // null | { type: 'success' | 'error', title: string, message: string }
  const [modalMode, setModalMode] = useState(null);
  const [showLeaveRegisterConfirm, setShowLeaveRegisterConfirm] = useState(false);
  const registerHistoryPushedRef = useRef(false);
  const [showHouseholdReview, setShowHouseholdReview] = useState(false);
  const [validationErrors, setValidationErrors] = useState({});
  const [registrationSaveError, setRegistrationSaveError] = useState('');
  const [draftRestored, setDraftRestored] = useState(false);
  const [draftStorageError, setDraftStorageError] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [memberDraft, setMemberDraft] = useState(null);
  const [memberDraftError, setMemberDraftError] = useState('');
  const [confirmDeleteMember, setConfirmDeleteMember] = useState(null);
  const [confirmDeleteHousehold, setConfirmDeleteHousehold] = useState(null);
  const [isDeletingHousehold, setIsDeletingHousehold] = useState(false);

  /* ── Form pickers for register/edit ── */
  const [showFormCenterPicker, setShowFormCenterPicker] = useState(false);
  const [showFormRoomPicker, setShowFormRoomPicker] = useState(false);
  const [showFormCategoryPicker, setShowFormCategoryPicker] = useState(null); // null | { target: 'head' } | { target: 'member', index: number }
  const [showFormProfilePicker, setShowFormProfilePicker] = useState(null);
  const [showMemberAssistancePicker, setShowMemberAssistancePicker] = useState(null);
  const [showMemberDraftProfilePicker, setShowMemberDraftProfilePicker] = useState(null);
  const [showMemberRoomPicker, setShowMemberRoomPicker] = useState(null);
  const [showGenderPicker, setShowGenderPicker] = useState(null);
  const [showFormChoicePicker, setShowFormChoicePicker] = useState(null);
  const [showYesNoPicker, setShowYesNoPicker] = useState(null);

  const clearValidationError = (field) => {
    setValidationErrors((previous) => {
      if (!previous[field]) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  };

  const [activeForm, setActiveForm] = useState({
    head: '', headFirstName: '', headMiddleName: '', headLastName: '', age: '', sex: 'Male',
    barangay: '', purok: '', headOccupation: '',
    center: '',
    room: 'Unassigned', vulnerabilities: [], members: [],
    monthlyIncome: '0',
    hasWorkedDole: null, doleEmploymentYear: '',
    hasReceivedGovernmentAssistance: null, govAssistanceAvailed: [],
    governmentAssistanceYear: '', hasReceivedReliefAssistance: null,
    otherIncomeSource: '', floodDepthLevel: '', characteristicsRemarks: '',
  });
  const activeFormCenter = centers.find((center) =>
    center.displayName === activeForm.center || center.name === activeForm.center
  );
  const activeFormRooms = activeFormCenter ? centerRooms[activeFormCenter.id] || [] : [];

  useEffect(() => {
    if (modalMode !== 'register') {
      if (registerHistoryPushedRef.current) {
        registerHistoryPushedRef.current = false;
        const currentState = window.history.state;
        if (currentState?.mobileRegisterHousehold) {
          const { mobileRegisterHousehold, ...remainingState } = currentState;
          // Do not call history.back() here: the previous entry may be a
          // different mobile section, which unmounts this page during the
          // registration success flow. Clear only the temporary modal marker.
          window.history.replaceState(remainingState, '', window.location.href);
        }
      }
      return;
    }

    if (!registerHistoryPushedRef.current) {
      window.history.pushState({ mobileRegisterHousehold: true }, '');
      registerHistoryPushedRef.current = true;
    }

    const handlePopState = () => {
      window.history.pushState({ mobileRegisterHousehold: true }, '');
      setShowLeaveRegisterConfirm(true);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [modalMode]);

  const requestCloseFormModal = () => {
    if (modalMode === 'register') {
      setShowLeaveRegisterConfirm(true);
      return;
    }
    setShowHouseholdReview(false);
    setModalMode(null);
  };

  const confirmLeaveRegister = () => {
    setShowLeaveRegisterConfirm(false);
    setShowHouseholdReview(false);
    setModalMode(null);
    setDraftRestored(false);
    setValidationErrors({});
    setRegistrationSaveError('');
    try {
      window.sessionStorage.removeItem(MOBILE_HOUSEHOLD_DRAFT_KEY);
    } catch (error) {
      console.warn('Could not clear registration draft:', error);
    }
  };

  useEffect(() => {
    if (modalMode !== 'register') return;

    const hasDraftContent = Boolean(
      activeForm.headFirstName?.trim() ||
      activeForm.headMiddleName?.trim() ||
      activeForm.headLastName?.trim() ||
      activeForm.age ||
      activeForm.barangay?.trim() ||
      activeForm.purok?.trim() ||
      activeForm.headOccupation ||
      activeForm.vulnerabilities?.length ||
      activeForm.members?.length ||
      activeForm.monthlyIncome ||
      activeForm.hasWorkedDole != null ||
      activeForm.hasReceivedGovernmentAssistance != null ||
      activeForm.hasReceivedReliefAssistance != null ||
      activeForm.otherIncomeSource?.trim() ||
      activeForm.floodDepthLevel ||
      activeForm.characteristicsRemarks?.trim()
    );

    try {
      if (hasDraftContent) {
        window.sessionStorage.setItem(MOBILE_HOUSEHOLD_DRAFT_KEY, JSON.stringify(activeForm));
      } else {
        window.sessionStorage.removeItem(MOBILE_HOUSEHOLD_DRAFT_KEY);
      }
    } catch (error) {
      console.error('Could not save the mobile household registration draft:', error);
    }
  }, [activeForm, modalMode]);

  /* ── Server-side Paginated Households ── */
  const paginatedHouseholds = masterlistHouseholds;
  const totalPages = Math.ceil((masterlistTotalCount || 0) / pageSize) || 1;

  const activeFilters =
    (filterStatus !== 'All' ? 1 : 0) +
    (activePurokFilter !== 'All Puroks' ? 1 : 0);

  const handleSelectHousehold = async (item) => {
    setSelectedHousehold(item);
    try {
      const full = await fetchHouseholdDetails(item.id, centers);
      if (full) {
        setSelectedHousehold(full);
      }
    } catch (err) {
      console.warn('Failed to load full household details for mobile panel:', err);
    }
  };

  /* ── Room assignment ── */
  const handleAssignRoom = async (hhId, selectedRoom, centerId) => {
    const center = centers.find((item) => item.id === centerId);
    const room = centerRooms[centerId]?.find((item) =>
      (item.dbId && selectedRoom?.dbId && item.dbId === selectedRoom.dbId) || item.id === selectedRoom?.id
    );
    if (!center?.id || !room) {
      return { success: false, message: 'Could not find that evacuation center or room in the database.' };
    }

    const household =
      masterlistHouseholds.find((item) => item.id === hhId) ||
      households.find((item) => item.id === hhId) ||
      (selectedHousehold?.id === hhId ? selectedHousehold : null) ||
      (assigningHousehold?.id === hhId ? assigningHousehold : null);
    const resolvedRoomName = room.name || room.id;
    const resolvedCenterName = center.displayName || center.name;

    try {
      const eventId = activeEvent?.status === 'Active' && activeEvent.id !== 'default-active-event'
        ? activeEvent.id
        : null;
      await transferHouseholdRoom({
        householdId: hhId,
        eventId,
        centerId: center.id,
        centerName: resolvedCenterName,
        roomId: room.dbId || null,
        roomName: resolvedRoomName,
        householdSnapshot: household,
      });

      if (selectedHousehold?.id === hhId) {
        setSelectedHousehold((prev) => (prev ? {
          ...prev,
          centerId: center.id,
          center: resolvedCenterName,
          roomId: room.dbId || prev.roomId,
          room: resolvedRoomName,
          evacueeStatus: 'Active',
          status: 'Evacuated',
        } : prev));
      }

      if (assigningHousehold?.id === hhId) {
        setAssigningHousehold((prev) => (prev ? {
          ...prev,
          centerId: center.id,
          center: resolvedCenterName,
          roomId: room.dbId || prev.roomId,
          room: resolvedRoomName,
          evacueeStatus: 'Active',
          status: 'Evacuated',
        } : prev));
      }

      Promise.all([refreshHouseholds(), refreshPlacements(), refreshMasterlist?.()])
        .catch((refreshError) => console.warn('Could not refresh household assignment views:', refreshError));
      return { success: true };
    } catch (error) {
      console.error('Could not save household room assignment:', error);
      return { success: false, message: `Could not assign room: ${error.message || 'Please try again.'}` };
    }
  };

  /* ── Transfer to another evacuation center (with or without room) ── */
  const handleTransferCenter = async (hhId, { centerId, room = null, assignRoomLater = true }) => {
    const targetCenter = centers.find((item) => item.id === centerId);
    if (!targetCenter?.id) {
      return { success: false, message: 'Could not find that destination evacuation center.' };
    }

    const household =
      masterlistHouseholds.find((item) => item.id === hhId) ||
      households.find((item) => item.id === hhId) ||
      (selectedHousehold?.id === hhId ? selectedHousehold : null) ||
      (transferringHousehold?.id === hhId ? transferringHousehold : null);
    const resolvedCenterName = targetCenter.displayName || targetCenter.name;
    const targetRoom = assignRoomLater
      ? null
      : (centerRooms[targetCenter.id] || []).find((item) =>
        (item.dbId && room?.dbId && item.dbId === room.dbId) || item.id === room?.id
      );
    if (!assignRoomLater) {
      if (!targetRoom) {
        return { success: false, message: 'That room is no longer available. Please select another room.' };
      }
      const neededSlots = household?.familyCount || 1;
      const remaining = Math.max(0, targetRoom.capacity - targetRoom.occupied);
      if (remaining < neededSlots) {
        return {
          success: false,
          message: `${targetRoom.name || targetRoom.id} only has ${remaining} free slot(s), but this household needs ${neededSlots}.`,
        };
      }
    }
    const resolvedRoomName = assignRoomLater ? 'Unassigned' : (targetRoom.name || targetRoom.id);

    try {
      const eventId = activeEvent?.status === 'Active' && activeEvent.id !== 'default-active-event'
        ? activeEvent.id
        : null;
      await transferHouseholdRoom({
        householdId: hhId,
        eventId,
        centerId: targetCenter.id,
        centerName: resolvedCenterName,
        roomId: targetRoom?.dbId || null,
        roomName: resolvedRoomName,
        assignRoomLater,
        householdSnapshot: household,
      });

      const patchedFields = {
        centerId: targetCenter.id,
        center: resolvedCenterName,
        roomId: targetRoom?.dbId || null,
        room: resolvedRoomName,
        evacueeStatus: assignRoomLater ? 'Not Active' : 'Active',
        status: assignRoomLater ? 'Not Active' : 'Evacuated',
      };

      if (selectedHousehold?.id === hhId) {
        setSelectedHousehold((prev) => (prev ? { ...prev, ...patchedFields } : prev));
      }
      if (transferringHousehold?.id === hhId) {
        setTransferringHousehold((prev) => (prev ? { ...prev, ...patchedFields } : prev));
      }

      Promise.all([refreshHouseholds(), refreshPlacements(), refreshMasterlist?.()])
        .catch((refreshError) => console.warn('Could not refresh household transfer views:', refreshError));
      return { success: true };
    } catch (error) {
      console.error('Could not transfer household to center:', error);
      return { success: false, message: `Could not transfer household: ${error.message || 'Please try again.'}` };
    }
  };

  /* ── Register / Edit ── */
  const openRegister = () => {
    setShowHouseholdReview(false);
    const defaultCenterObj = currentCenter || centers[0];
    const defaultCenter = defaultCenterObj?.displayName || defaultCenterObj?.name || '';
    const defaultCenterRooms = defaultCenterObj?.id
      ? centerRooms[defaultCenterObj.id] || defaultCenterObj.rooms || []
      : [];
    const defaultRoom = defaultCenterRooms.find(
      (room) => room.capacity - (room.occupied || 0) >= 1
    );
    const emptyForm = {
      head: '', headFirstName: '', headMiddleName: '', headLastName: '',
      age: '', sex: 'Male', barangay: '', purok: '', headOccupation: '',
      center: defaultCenter, room: defaultRoom?.name || 'Unassigned',
      vulnerabilities: [], members: [], monthlyIncome: '0',
      hasWorkedDole: null, doleEmploymentYear: '',
      hasReceivedGovernmentAssistance: null, govAssistanceAvailed: [],
      governmentAssistanceYear: '', hasReceivedReliefAssistance: null,
      otherIncomeSource: '', floodDepthLevel: '', characteristicsRemarks: '',
    };
    let restoredForm = null;
    setDraftRestored(false);
    setValidationErrors({});
    setRegistrationSaveError('');
    try {
      const savedDraft = window.sessionStorage.getItem(MOBILE_HOUSEHOLD_DRAFT_KEY);
      if (savedDraft) {
        const parsedDraft = JSON.parse(savedDraft);
        if (parsedDraft && typeof parsedDraft === 'object' && !Array.isArray(parsedDraft)) {
          restoredForm = parsedDraft;
          setDraftRestored(true);
        } else {
          window.sessionStorage.removeItem(MOBILE_HOUSEHOLD_DRAFT_KEY);
        }
      }
      setDraftStorageError(false);
    } catch (error) {
      console.error('Could not restore the mobile household registration draft:', error);
      setDraftStorageError(true);
    }
    setActiveForm({
      ...emptyForm,
      ...restoredForm,
      monthlyIncome: restoredForm?.monthlyIncome == null || restoredForm.monthlyIncome === ''
        ? '0'
        : restoredForm.monthlyIncome,
      members: Array.isArray(restoredForm?.members) ? restoredForm.members : [],
    });
    setModalMode('register');
  };
  const populateEditForm = (item) => {
    const headNameParts = splitFullName(item.name || '');
    setActiveForm({
      id: item.id, head: item.name,
      headFirstName: headNameParts.firstName,
      headMiddleName: headNameParts.middleName,
      headLastName: headNameParts.lastName,
      age: item.age, sex: item.sex, center: item.center, room: item.room,
      barangay: item.barangay === 'Unassigned' ? '' : item.barangay,
      purok: item.purok === 'Unassigned' ? '' : item.purok,
      headOccupation: item.headOccupation || '',
      vulnerabilities: Array.isArray(item.vulnerabilities) ? item.vulnerabilities : [],
      members: (item.members || [])
        .filter((member) =>
          !member.isHead &&
          String(member.relationship || '').trim().toLowerCase() !== 'head' &&
          String(member.name || '').trim().toLowerCase() !== String(item.name || '').trim().toLowerCase()
        )
        .map((member) => ({
        ...member, ...splitFullName(member.name || ''),
      })),
      monthlyIncome: item.monthlyIncome ?? '',
      hasWorkedDole: item.hasWorkedDole ?? null,
      doleEmploymentYear: item.doleEmploymentYear ?? '',
      hasReceivedGovernmentAssistance: item.hasReceivedGovernmentAssistance ?? null,
      govAssistanceAvailed: Array.isArray(item.govAssistanceAvailed) ? item.govAssistanceAvailed : [],
      governmentAssistanceYear: item.governmentAssistanceYear ?? '',
      hasReceivedReliefAssistance: item.hasReceivedReliefAssistance ?? null,
      otherIncomeSource: item.otherIncomeSource || '',
      floodDepthLevel: item.floodDepthLevel || '',
      characteristicsRemarks: item.characteristicsRemarks || '',
    });
  };

  const openEdit = async (item, e) => {
    if (e?.stopPropagation) e.stopPropagation();
    setShowHouseholdReview(false);
    setDraftRestored(false);
    setValidationErrors({});
    setRegistrationSaveError('');
    populateEditForm(item);
    setModalMode('edit');
    try {
      const full = await fetchHouseholdDetails(item.id, centers);
      if (full) {
        populateEditForm(full);
      }
    } catch (err) {
      console.warn('Failed to load full household details for mobile edit:', err);
    }
  };
  const setHeadNamePart = (field, value) => {
    clearValidationError(field);
    setActiveForm((prev) => {
      const next = { ...prev, [field]: value };
      next.head = joinFullName({
        firstName: next.headFirstName,
        middleName: next.headMiddleName,
        lastName: next.headLastName,
      });
      return next;
    });
  };
  const setMemberNamePart = (index, field, value) => {
    clearValidationError(`member-${index}.${field}`);
    setActiveForm((prev) => {
      const members = [...prev.members];
      const member = { ...members[index], [field]: value };
      member.name = joinFullName({
        firstName: member.firstName,
        middleName: member.middleName,
        lastName: member.lastName,
      });
      members[index] = member;
      return { ...prev, members };
    });
  };
  const handleSaveHousehold = async (e, confirmReview = false) => {
    e?.preventDefault();
    let errors = {};
    if (modalMode === 'register') {
      errors = validateHouseholdRegistration(activeForm);
      const formCenter = centers.find((center) =>
        center.displayName === activeForm.center || center.name === activeForm.center
      );
      const selectedRoom = formCenter
        ? (centerRooms[formCenter.id] || []).find((room) =>
          room.name === activeForm.room || room.id === activeForm.room
        )
        : null;
      if (activeForm.room && activeForm.room !== 'Unassigned') {
        if (!selectedRoom) {
          errors.room = 'This room is no longer available. Please choose another room.';
        } else {
          const remaining = Math.max(0, selectedRoom.capacity - selectedRoom.occupied);
          const neededSlots = activeForm.members.length + 1;
          if (remaining < neededSlots) {
            errors.room = `${selectedRoom.name || selectedRoom.id} has ${remaining} free slot(s), but this household needs ${neededSlots}.`;
          }
        }
      }
    } else {
      if (!activeForm.headFirstName?.trim()) errors.headFirstName = 'This field is required.';
      if (!activeForm.headLastName?.trim()) errors.headLastName = 'This field is required.';
    }
    setValidationErrors(errors);
    const firstInvalidField = Object.keys(errors)[0];
    if (firstInvalidField) {
      requestAnimationFrame(() => {
        const field = document.querySelector(`[data-validation-field="${firstInvalidField}"]`);
        field?.focus({ preventScroll: true });
        field?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return;
    }

    if (!confirmReview) {
      setShowHouseholdReview(true);
      return;
    }

    setShowHouseholdReview(false);
    if (modalMode === 'register') {
      setIsSaving(true);
      setRegistrationSaveError('');
      const generatedCode = genStubCode();
      const tempId = `temp-${Date.now()}`;
      const newHousehold = {
        id: tempId,
        name: activeForm.head,
        age: Number(activeForm.age) || 30,
        sex: activeForm.sex,
        barangay: activeForm.barangay || 'Unassigned',
        purok: activeForm.purok || 'Unassigned',
        headOccupation: activeForm.headOccupation,
        center: activeForm.center,
        room: activeForm.room,
        evacueeStatus: activeForm.center &&
          activeForm.room &&
          String(activeForm.room).trim().toLowerCase() !== 'unassigned'
          ? 'Active'
          : 'Not Active',
        vulnerabilities: activeForm.vulnerabilities || [],
        familyCount: 1 + activeForm.members.length,
        members: activeForm.members,
        monthlyIncome: Number(activeForm.monthlyIncome) || 0,
        hasWorkedDole: activeForm.hasWorkedDole,
        doleEmploymentYear: activeForm.doleEmploymentYear,
        hasReceivedGovernmentAssistance: activeForm.hasReceivedGovernmentAssistance,
        govAssistanceAvailed: activeForm.govAssistanceAvailed,
        governmentAssistanceYear: activeForm.governmentAssistanceYear,
        hasReceivedReliefAssistance: activeForm.hasReceivedReliefAssistance,
        otherIncomeSource: activeForm.otherIncomeSource,
        floodDepthLevel: activeForm.floodDepthLevel,
        characteristicsRemarks: activeForm.characteristicsRemarks,
        stubCode: generatedCode,
        stubIssued: false,
      };

      // Optimistic UI update
      setHouseholds((prev) => [newHousehold, ...prev]);
      setModalMode(null);

      // Async save to Supabase
      try {
        await createHousehold(
          {
            ...activeForm,
            stubCode: generatedCode,
            stubIssued: false,
          },
          centers,
          activeEvent?.status === 'Active' && activeEvent.id !== 'default-active-event'
            ? activeEvent.id
            : null
        );
        try {
          window.sessionStorage.removeItem(MOBILE_HOUSEHOLD_DRAFT_KEY);
          setDraftStorageError(false);
        } catch (error) {
          console.error('Household was saved, but its registration draft could not be cleared:', error);
          setDraftStorageError(true);
        }
        setDraftRestored(false);
        setFeedbackDialog({
          type: 'success',
          title: 'Household Registered!',
          message: `Registered ${activeForm.head} with QR code ${generatedCode}!`,
        });
        await Promise.all([refreshHouseholds(), refreshMasterlist?.()]);
        setCurrentPage(1);
      } catch (err) {
        console.error('Could not save household to Supabase:', err);
        setHouseholds((prev) => prev.filter((household) => household.id !== tempId));
        setActiveForm(activeForm);
        setModalMode('register');
        setDraftRestored(true);
        setRegistrationSaveError('Could not save the household. Your draft has been kept; check your connection and try again.');
        setFeedbackDialog({
          type: 'error',
          title: 'Could Not Save',
          message: 'Could not save the household. Your registration draft has been kept; please try again.',
        });
      } finally {
        setIsSaving(false);
      }
    } else if (modalMode === 'edit') {
      // Optimistic UI update
      setHouseholds((prev) =>
        prev.map((h) =>
          h.id === activeForm.id
            ? {
                ...h,
                name: activeForm.head,
                age: Number(activeForm.age) || h.age,
                sex: activeForm.sex,
                barangay: activeForm.barangay || 'Unassigned',
                purok: activeForm.purok || 'Unassigned',
                headOccupation: activeForm.headOccupation,
                center: activeForm.center,
                room: activeForm.room,
                vulnerabilities: activeForm.vulnerabilities || [],
                familyCount: 1 + activeForm.members.length,
                members: activeForm.members,
                monthlyIncome: Number(activeForm.monthlyIncome) || 0,
                hasWorkedDole: activeForm.hasWorkedDole,
                doleEmploymentYear: activeForm.doleEmploymentYear,
                hasReceivedGovernmentAssistance: activeForm.hasReceivedGovernmentAssistance,
                govAssistanceAvailed: activeForm.govAssistanceAvailed,
                governmentAssistanceYear: activeForm.governmentAssistanceYear,
                hasReceivedReliefAssistance: activeForm.hasReceivedReliefAssistance,
                otherIncomeSource: activeForm.otherIncomeSource,
                floodDepthLevel: activeForm.floodDepthLevel,
                characteristicsRemarks: activeForm.characteristicsRemarks,
              }
            : h
        )
      );
      setFeedbackDialog({
        type: 'success',
        title: 'Changes Saved!',
        message: `Saved changes for ${activeForm.head}!`,
      });
      setModalMode(null);

      // Async update to Supabase
      try {
        await updateHousehold(activeForm.id, activeForm, centers);
        refreshHouseholds();
        refreshMasterlist?.();
      } catch (err) {
        console.warn('Could not update household in Supabase:', err);
      }
    }
  };

  const addMember = () => {
    setMemberDraftError('');
    setMemberDraft({
      name: '',
      firstName: '',
      middleName: '',
      lastName: '',
      age: '',
      sex: 'Female',
      relationship: 'Member',
      occupation: '',
      room: '',
      vulnerabilities: [],
      monthlyIncome: '0',
      hasWorkedDole: null,
      doleEmploymentYear: '',
      hasReceivedGovernmentAssistance: null,
      govAssistanceAvailed: [],
      governmentAssistanceYear: '',
      hasReceivedReliefAssistance: null,
      otherIncomeSource: '',
      floodDepthLevel: '',
      characteristicsRemarks: '',
    });
  };

  const handleConfirmAddMember = () => {
    if (!memberDraft) return;
    const first = (memberDraft.firstName || '').trim();
    const last = (memberDraft.lastName || '').trim();
    if (!first || !last) {
      setMemberDraftError('Please enter both first name and last name.');
      return;
    }
    if (memberDraft.age === '' || memberDraft.age == null || Number(memberDraft.age) < 0 || Number(memberDraft.age) > 120) {
      setMemberDraftError('Please enter a valid age (0–120).');
      return;
    }
    const fullName = joinFullName({
      firstName: first,
      middleName: memberDraft.middleName,
      lastName: last,
    });
    setActiveForm((p) => ({
      ...p,
      members: [...p.members, { ...memberDraft, firstName: first, lastName: last, name: fullName }],
    }));
    setMemberDraft(null);
    setMemberDraftError('');
  };
  const removeMember = (idx) => {
    const target = activeForm.members[idx];
    const displayName = target?.name || [target?.firstName, target?.lastName].filter(Boolean).join(' ') || `Member #${idx + 1}`;
    setConfirmDeleteMember({ idx, name: displayName });
  };
  const confirmRemoveMember = () => {
    if (!confirmDeleteMember) return;
    const { idx } = confirmDeleteMember;
    setConfirmDeleteMember(null);
    setValidationErrors((previous) => Object.fromEntries(
      Object.entries(previous).filter(([field]) => !field.startsWith('member-'))
    ));
    setActiveForm((p) => ({ ...p, members: p.members.filter((_, i) => i !== idx) }));
  };
  const setYesNoValue = (target, index, field, choice) => {
    const value = choice === '' ? null : choice === 'Yes';
    if (target === 'memberDraft') {
      setMemberDraft((prev) => prev ? ({
        ...prev,
        [field]: value,
        ...(field === 'hasWorkedDole' && value !== true ? { doleEmploymentYear: '' } : {}),
        ...(field === 'hasReceivedGovernmentAssistance' && value !== true
          ? { govAssistanceAvailed: [], governmentAssistanceYear: '' }
          : {}),
      }) : prev);
      return;
    }
    const prefix = target === 'head' ? 'head' : `member-${index}`;
    clearValidationError(`${prefix}.${field}`);
    if (value !== true) {
      if (field === 'hasWorkedDole') clearValidationError(`${prefix}.doleEmploymentYear`);
      if (field === 'hasReceivedGovernmentAssistance') {
        clearValidationError(`${prefix}.govAssistanceAvailed`);
        clearValidationError(`${prefix}.governmentAssistanceYear`);
      }
    }
    const clearedFields = value === true
      ? {}
      : field === 'hasWorkedDole'
        ? { doleEmploymentYear: '' }
        : field === 'hasReceivedGovernmentAssistance'
          ? { govAssistanceAvailed: [], governmentAssistanceYear: '' }
          : {};

    setActiveForm((prev) => {
      if (target === 'head') {
        return { ...prev, [field]: value, ...clearedFields };
      }

      return {
        ...prev,
        members: prev.members.map((member, memberIndex) =>
          memberIndex === index
            ? { ...member, [field]: value, ...clearedFields }
            : member
        ),
      };
    });
  };
  const getYesNoChoice = ({ target, index, field }) => {
    const value = target === 'memberDraft'
      ? memberDraft?.[field]
      : target === 'head'
        ? activeForm[field]
        : activeForm.members[index]?.[field];
    return value == null ? '' : value ? 'Yes' : 'No';
  };

  const getMemberRoomOptions = () => [
    {
      id: 'Same as Household',
      name: 'Same as Household',
      description: `Use ${activeForm.room || 'Unassigned'}`,
    },
    ...(((activeForm.centerId && centerRooms?.[activeForm.centerId]) || []).map((room) => {
      const value = room.name || room.id;
      return {
        id: value,
        name: value,
        capacity: room.capacity,
        occupied: room.occupied || 0,
      };
    })),
  ];

  const refreshHouseholdSection = async () => {
    const refreshTasks = [refreshHouseholds()];
    if (isOnline()) {
      refreshTasks.push(refreshPlacements(), refreshMasterlist?.());
    }
    await Promise.all(refreshTasks);
  };
  const { pullToRefreshProps } = useMobilePullToRefresh(refreshHouseholdSection);

  /* ── RENDER ── */
  return (
    <div className="vin-mob-page" onClick={() => openFilter && setOpenFilter(null)} {...pullToRefreshProps}>
      {/* Pop-up Feedback Dialog */}
      {feedbackDialog && (
        <div
          className="vin-mob-sheet-overlay"
          style={{ zIndex: 1200, alignItems: 'center', padding: 16 }}
          onClick={() => setFeedbackDialog(null)}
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
              background: feedbackDialog.type === 'error' ? '#fee2e2' : '#dcfce7',
              color: feedbackDialog.type === 'error' ? '#dc2626' : '#16a34a',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 14px',
            }}>
              {feedbackDialog.type === 'error' ? <AlertTriangle size={28} /> : <CheckCircle2 size={30} />}
            </div>
            <h3 style={{ margin: '0 0 8px', fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
              {feedbackDialog.title}
            </h3>
            <p style={{ margin: '0 0 18px', fontSize: '.88rem', color: '#475569', lineHeight: 1.5 }}>
              {feedbackDialog.message}
            </p>
            <button
              type="button"
              onClick={() => setFeedbackDialog(null)}
              style={{
                width: '100%',
                padding: '12px',
                borderRadius: 12,
                border: 'none',
                backgroundColor: feedbackDialog.type === 'error' ? '#dc2626' : '#6d28d9',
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

      {/* Header */}
      <header className="vin-mob-header">
        <div className="vin-mob-header-info">
          <h1 className="vin-mob-title">Households</h1>
          <p className="vin-mob-subtitle">
            {assignedCenterObj ? (
              `Station: ${assignedCenterObj.displayName || assignedCenter} (${(masterlistTotalCount || 0).toLocaleString()} matching registered households)`
            ) : (
              `${(masterlistTotalCount || dbTotalCount || households.length).toLocaleString()} registered households`
            )}
          </p>
        </div>
        <button type="button" className="vin-mob-register-btn" onClick={openRegister}>
          <Plus size={16} /><span>Register</span>
        </button>
      </header>
      {householdFetchError && (
        <div role="alert" style={{ color: '#b91c1c', marginBottom: 12 }}>
          Could not load households from the database: {householdFetchError}
          <button type="button" onClick={refreshHouseholds} style={{ marginLeft: 8 }}>
            Retry
          </button>
        </div>
      )}
      {assignmentsError && (
        <div role="alert" style={{ color: '#b91c1c', marginBottom: 12 }}>
          Could not load this station's barangay and purok assignments: {assignmentsError}
          <button type="button" onClick={() => setAssignmentReload((value) => value + 1)} style={{ marginLeft: 8 }}>
            Retry
          </button>
        </div>
      )}
      {masterlistError && (
        <div role="alert" style={{ color: '#b91c1c', marginBottom: 12 }}>
          Could not search households: {masterlistError}
          <button type="button" onClick={refreshMasterlist} style={{ marginLeft: 8 }}>
            Retry
          </button>
        </div>
      )}

      {/* Search row */}
      <div className="vin-hh-toolbar">
        <div className="vin-mob-search-wrapper" style={{ flex: 1, marginBottom: 0 }}>
          <Search size={18} className="vin-mob-search-icon" />
          <input
            type="text"
            placeholder="Search by name, code, or barangay..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setCurrentPage(1);
            }}
            className="vin-mob-search-input"
          />
          {search && (
            <button
              type="button"
              onClick={() => { setSearch(''); setCurrentPage(1); }}
              style={{ background: 'none', border: 'none', padding: '4px 8px', cursor: 'pointer', color: '#94a3b8' }}
              aria-label="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Filter bar with left-aligned Filters button and active chips matching user design */}
      <div className="vin-hh-filter-bar">
        {/* Main Filters Button (opens bottom sheet panel) */}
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

        {activePurokFilter !== 'All Puroks' && (
          <button
            type="button"
            className="vin-hh-active-chip"
            onClick={() => {
              setFilterPurok('All Puroks');
              setCurrentPage(1);
            }}
            title="Remove purok filter"
          >
            <span>{activePurokFilter.toLowerCase().startsWith('purok') ? activePurokFilter : `Purok ${activePurokFilter}`}</span>
            <X size={13} className="vin-hh-chip-close" />
          </button>
        )}

        {filterStatus !== 'All' && (
          <button
            type="button"
            className="vin-hh-active-chip"
            onClick={() => {
              setFilterStatus('All');
              setCurrentPage(1);
            }}
            title="Remove status filter"
          >
            <span>{filterStatus}</span>
            <X size={13} className="vin-hh-chip-close" />
          </button>
        )}
      </div>

      {/* Legend */}
      <div className="vin-hh-legend">
        <span className="vin-hh-legend-dot issued" /> Active
        <span className="vin-hh-legend-dot needsroom" /> Needs Room
        <span className="vin-hh-legend-dot notissued" /> Not Active
      </div>

      {/* ── HOUSEHOLD DATA TABLE ── */}
      <div className="vin-mob-table-card">
        <div className="vin-mob-table-responsive">
          <table className="vin-mob-table">
            <thead>
              <tr>
                <th>HEAD OF FAMILY</th>
                <th style={{ textAlign: 'right' }}>ACTION</th>
              </tr>
            </thead>
            <tbody>
              {masterlistLoading ? (
                <tr>
                  <td colSpan={2} className="vin-mob-table-empty">
                    Loading households...
                  </td>
                </tr>
              ) : paginatedHouseholds.length === 0 ? (
                <tr>
                  <td colSpan={2} className="vin-mob-table-empty">
                    No households match the current filter.
                  </td>
                </tr>
              ) : (
                paginatedHouseholds.map((item) => {
                  const assignedToSelectedCenter = Boolean(queryCenterId) && centerAssignments.some((assignment) =>
                    assignmentMatchesHousehold(assignment, item)
                  );
                  const isAtSelectedStation = Boolean(queryCenterId) && (
                    item.centerId === queryCenterId ||
                    (!item.centerId && assignedToSelectedCenter)
                  );
                  const itemCenterName = item.centerId
                    ? (item.center || assignedCenterObj?.displayName || assignedCenterObj?.name || 'Unassigned Center')
                    : assignedToSelectedCenter
                      ? (assignedCenterObj?.displayName || assignedCenterObj?.name || assignedCenter || item.center)
                      : (item.center || 'Unassigned Center');
                  const itemRoom = getHouseholdRoomLabel(item, centers);
                  const needsRoom = isHouseholdNeedsRoom(item);

                  return (
                  <tr
                    key={item.id}
                    onClick={() => handleSelectHousehold(item)}
                    className="vin-mob-table-row"
                  >
                    <td>
                      <div className="vin-mob-td-name">
                        <div className="vin-mob-avatar-circle vin-mob-table-avatar">
                          <User size={16} />
                        </div>
                        <div className="vin-mob-head-details">
                          <div className="vin-mob-head-name">{item.name}</div>
                          <div className="vin-mob-head-sub">
                            {itemRoom && itemRoom !== 'Unassigned' ? (
                              <span>{formatRoomLabel(itemRoom)}</span>
                            ) : (
                              <span className="vin-mob-unassigned-tag">
                                {needsRoom ? 'Needs Room' : 'No Room'}
                              </span>
                            )}
                            <span className="vin-mob-sub-dot">•</span>
                            <span>{item.familyCount} pers.</span>
                            <span className="vin-mob-sub-dot">•</span>
                            <span className={isAtSelectedStation ? 'vin-mob-sub-current-station' : 'vin-mob-sub-other-center'}>
                              <Building2 size={13} style={{ display: 'inline', marginRight: 4, verticalAlign: '-2px' }} />
                              {String(itemCenterName).split(' ').slice(0, 2).join(' ')}
                            </span>
                          </div>
                          <div className="vin-mob-head-badges">
                            {(() => {
                              const isActive = item.evacueeStatus === 'Active' || (
                                !item.evacueeStatus &&
                                item.center &&
                                item.center !== 'Unassigned Center' &&
                                item.room &&
                                item.room.trim().toLowerCase() !== 'unassigned'
                              );
                              if (needsRoom) {
                                return (
                                  <span className="vin-hh-badge-needsroom">
                                    <Clock size={11} />
                                    <span>Waiting for Room</span>
                                  </span>
                                );
                              }
                              return (
                                <span className={isActive ? 'vin-hh-badge-issued' : 'vin-hh-badge-notissued'}>
                                  <img
                                    src={isActive ? checkIcon : removeIcon}
                                    alt=""
                                    className="vin-badge-img-icon"
                                  />
                                  <span>{isActive ? 'Active' : 'Not Active'}</span>
                                </span>
                              );
                            })()}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td style={{ textAlign: 'right', verticalAlign: 'middle' }}>
                      <div className="vin-mob-table-actions">
                        <button
                          type="button"
                          className="vin-mob-row-btn assign"
                          onClick={(e) => {
                            e.stopPropagation();
                            setAssigningHousehold(item);
                          }}
                          title="Assign household to room"
                        >
                          Assign
                        </button>
                        <button
                          type="button"
                          className="vin-mob-row-edit"
                          onClick={(e) => openEdit(item, e)}
                          aria-label={`Edit ${item.name}`}
                          style={{ width: 'auto', padding: '0 10px', gap: 4, display: 'inline-flex', alignItems: 'center', fontSize: '.75rem', fontWeight: 700 }}
                        >
                          <Edit size={13} />
                          <span>Edit</span>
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
        {masterlistTotalCount > 0 && (
          <div className="vin-mob-pagination">
            <span className="vin-mob-pagination-info">
              Page <strong>{currentPage}</strong> of <strong>{totalPages}</strong> ({masterlistTotalCount.toLocaleString()} total)
            </span>
            <div className="vin-mob-pagination-btns">
              <button
                type="button"
                className="vin-mob-page-btn vin-mob-page-nav"
                disabled={currentPage === 1 || masterlistLoading}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
              >
                <ChevronLeft size={16} /> Prev
              </button>
              <button
                type="button"
                className="vin-mob-page-btn vin-mob-page-nav"
                disabled={currentPage >= totalPages || masterlistLoading}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Next page"
              >
                Next <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── HOUSEHOLD DETAILS & QR PANEL ── */}
      {selectedHousehold && (
        <StubIssuancePanel
          household={displayedSelectedHousehold}
          households={households}
          centers={centers}
          onClose={() => setSelectedHousehold(null)}
        />
      )}

      {/* ── FILTER SHEET MODAL (matching user image 2) ── */}
      {showFilterSheet && (
        <HHFilterSheet
          filterStatus={filterStatus}
          filterPurok={activePurokFilter}
          purokOptions={availablePurokOptions}
          onApply={(newStatus, newPurok) => {
            setFilterStatus(newStatus);
            setFilterPurok(newPurok);
            setPurokFilterCenterId(queryCenterId);
            setCurrentPage(1);
          }}
          onClose={() => setShowFilterSheet(false)}
        />
      )}

      {/* ── ROOM ASSIGNMENT SHEET ── */}
      {assigningHousehold && (
        <RoomAssignSheet
          household={displayedAssigningHousehold}
          center={
            (displayedAssigningHousehold?.centerId &&
              centers.find((c) => c.id === displayedAssigningHousehold.centerId)) ||
            currentCenter
          }
          centers={centers}
          centerRooms={centerRooms}
          onAssign={handleAssignRoom}
          onOpenTransfer={(hh) => setTransferringHousehold(hh)}
          onClose={() => setAssigningHousehold(null)}
        />
      )}

      {/* ── TRANSFER TO ANOTHER EVACUATION CENTER SHEET ── */}
      {transferringHousehold && (
        <TransferCenterSheet
          household={transferringHousehold}
          centers={centers}
          centerRooms={centerRooms}
          currentStationId={queryCenterId}
          onTransfer={handleTransferCenter}
          onClose={() => setTransferringHousehold(null)}
        />
      )}

      {/* ── REGISTER / EDIT MODAL ── */}
      {modalMode && (
        <div className="vin-mob-sheet-overlay" onClick={requestCloseFormModal}>
          <div className="vin-mob-sheet-content" onClick={(e) => e.stopPropagation()}>
            <div className="vin-mob-sheet-header">
              <h2 className="vin-mob-sheet-title">
                {modalMode === 'register' ? 'Register Household' : 'Edit Household'}
              </h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {modalMode === 'edit' && activeForm?.id && (
                  <button
                    type="button"
                    disabled={isSaving || isDeletingHousehold}
                    onClick={() => setConfirmDeleteHousehold({ id: activeForm.id, name: activeForm.head || 'this household' })}
                    aria-label="Delete household"
                    style={{
                      padding: '6px 10px',
                      borderRadius: 999,
                      border: '1px solid #fecaca',
                      backgroundColor: '#fef2f2',
                      color: '#dc2626',
                      fontWeight: 700,
                      fontSize: '.75rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={13} />
                    <span>Delete</span>
                  </button>
                )}
                <button type="button" className="vin-mob-sheet-close" onClick={requestCloseFormModal}>
                  <X size={18} />
                </button>
              </div>
            </div>
            <form noValidate onSubmit={handleSaveHousehold} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {modalMode === 'register' && draftRestored && (
                <div role="status" style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  color: '#1e40af',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                }}>
                  Your unfinished registration was restored. It will remain saved until the household is registered.
                </div>
              )}
              {modalMode === 'register' && draftStorageError && (
                <div role="alert" style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#fff7ed',
                  border: '1px solid #fed7aa',
                  color: '#9a3412',
                  fontSize: '0.85rem',
                }}>
                  This browser could not save the form draft. Keep this page open to avoid losing your entries.
                </div>
              )}
              {modalMode === 'register' && registrationSaveError && (
                <div role="alert" style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  color: '#991b1b',
                  fontSize: '0.85rem',
                }}>
                  {registrationSaveError}
                </div>
              )}
              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">HOUSEHOLD HEAD</label>
                <div className="vin-mob-household-name-row">
                  <ValidatedMobileField type="text" placeholder="First name" aria-label="First name" className="vin-mob-select"
                    field="headFirstName" errors={validationErrors}
                    value={activeForm.headFirstName} onChange={(e) => setHeadNamePart('headFirstName', e.target.value)} />
                  <input type="text" placeholder="Middle" aria-label="Middle name (optional)" className="vin-mob-select"
                    value={activeForm.headMiddleName} onChange={(e) => setHeadNamePart('headMiddleName', e.target.value)} />
                  <ValidatedMobileField type="text" placeholder="Last name" aria-label="Last name" className="vin-mob-select"
                    field="headLastName" errors={validationErrors}
                    value={activeForm.headLastName} onChange={(e) => setHeadNamePart('headLastName', e.target.value)} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">Age</label>
                  <ValidatedMobileField type="number" placeholder="Age" className="vin-mob-select"
                    field="headAge" errors={validationErrors}
                    value={activeForm.age}
                    onChange={(e) => {
                      clearValidationError('headAge');
                      setActiveForm({ ...activeForm, age: e.target.value });
                    }} />
                </div>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">GENDER</label>
                  <button type="button" className="vin-mob-select"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowGenderPicker({ target: 'head' })}>
                    {activeForm.sex || 'Select gender'}<ChevronDown size={16} />
                  </button>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label" htmlFor="mobile-barangay">BARANGAY</label>
                  <ValidatedMobileField id="mobile-barangay" type="text" maxLength={100} placeholder="Barangay"
                    field="barangay" errors={validationErrors}
                    className="vin-mob-select" value={activeForm.barangay}
                    onChange={(e) => {
                      clearValidationError('barangay');
                      setActiveForm({ ...activeForm, barangay: e.target.value });
                    }} />
                </div>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label" htmlFor="mobile-purok">PUROK / SITIO</label>
                  <ValidatedMobileField id="mobile-purok" type="text" maxLength={50} placeholder="Purok or sitio"
                    field="purok" errors={validationErrors}
                    className="vin-mob-select" value={activeForm.purok}
                    onChange={(e) => {
                      clearValidationError('purok');
                      setActiveForm({ ...activeForm, purok: e.target.value });
                    }} />
                </div>
              </div>
              <div className="vin-mob-input-group">
                <span className="vin-mob-input-label">HOUSEHOLD HEAD OCCUPATION</span>
                <button type="button" className="vin-mob-select"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                  onClick={() => setShowFormChoicePicker({ target: 'head', field: 'headOccupation' })}>
                  {activeForm.headOccupation || 'Select occupation'}<ChevronDown size={16} />
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.8fr', gap: 12 }}>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">EVACUATION CENTER</label>
                  <div
                    className="vin-hh-filter-select-wrap vin-hh-filter-tap-field"
                    onClick={() => setShowFormCenterPicker(true)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && setShowFormCenterPicker(true)}
                  >
                    <div className="vin-hh-filter-select-display-txt">{activeForm.center}</div>
                    <ChevronDown size={16} className="vin-hh-filter-select-icon" />
                  </div>
                </div>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">ROOM</label>
                  <div
                    className="vin-hh-filter-select-wrap vin-hh-filter-tap-field"
                    onClick={() => setShowFormRoomPicker(true)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && setShowFormRoomPicker(true)}
                    data-validation-field="room"
                    aria-invalid={validationErrors.room ? 'true' : undefined}
                  >
                    <div className="vin-hh-filter-select-display-txt">{activeForm.room}</div>
                    <ChevronDown size={16} className="vin-hh-filter-select-icon" />
                  </div>
                  {validationErrors.room && (
                    <span className="vin-mob-field-error" role="alert">{validationErrors.room}</span>
                  )}
                </div>
              </div>
              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">VULNERABILITY CATEGORIES</label>
                <div
                  className="vin-hh-filter-select-wrap vin-hh-filter-tap-field"
                  onClick={() => setShowFormCategoryPicker({ target: 'head' })}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && setShowFormCategoryPicker({ target: 'head' })}
                >
                  <div className="vin-hh-filter-select-display-txt">
                    {Array.isArray(activeForm.vulnerabilities) && activeForm.vulnerabilities.length > 0
                      ? activeForm.vulnerabilities.join(', ')
                      : 'None — tap to select'}
                  </div>
                  <ChevronDown size={16} className="vin-hh-filter-select-icon" />
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <span className="vin-mob-input-label">HOUSEHOLD HEAD PROFILE</span>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label" htmlFor="mobile-monthly-income">MONTHLY INCOME</label>
                  <ValidatedMobileField id="mobile-monthly-income" type="number" min="0" max="99999999.99" step="0.01" placeholder="0"
                    className="vin-mob-select" field="headMonthlyIncome" errors={validationErrors}
                    value={activeForm.monthlyIncome}
                    onChange={(e) => {
                      clearValidationError('headMonthlyIncome');
                      setActiveForm({ ...activeForm, monthlyIncome: e.target.value });
                    }} />
                </div>
                <div className="vin-mob-input-group">
                  <span className="vin-mob-input-label">WORKED IN DOLE BEFORE?</span>
                  <ValidatedMobileField as="button" id="mobile-worked-dole" type="button" className="vin-mob-select"
                    field="head.hasWorkedDole" errors={validationErrors}
                    aria-haspopup="dialog"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowYesNoPicker({ target: 'head', field: 'hasWorkedDole', title: 'Worked in DOLE before?' })}>
                    {activeForm.hasWorkedDole == null ? 'Select yes or no' : activeForm.hasWorkedDole ? 'Yes' : 'No'}
                    <ChevronDown size={16} />
                  </ValidatedMobileField>
                </div>
                {activeForm.hasWorkedDole === true && (
                  <div className="vin-mob-input-group">
                    <label className="vin-mob-input-label" htmlFor="mobile-dole-year">WHEN? (YEAR)</label>
                    <ValidatedMobileField id="mobile-dole-year" type="number" min="1900" max={new Date().getFullYear()}
                      step="1" placeholder="Year" className="vin-mob-select"
                      field="head.doleEmploymentYear" errors={validationErrors}
                      value={activeForm.doleEmploymentYear}
                      onChange={(e) => {
                        clearValidationError('head.doleEmploymentYear');
                        setActiveForm((prev) => ({ ...prev, doleEmploymentYear: e.target.value }));
                      }} />
                  </div>
                )}
                <div className="vin-mob-input-group">
                  <span className="vin-mob-input-label">GOVERNMENT ASSISTANCE RECEIVED?</span>
                  <ValidatedMobileField as="button" id="mobile-government-assistance" type="button" className="vin-mob-select"
                    field="head.hasReceivedGovernmentAssistance" errors={validationErrors}
                    aria-haspopup="dialog"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowYesNoPicker({ target: 'head', field: 'hasReceivedGovernmentAssistance', title: 'Government assistance received?' })}>
                    {activeForm.hasReceivedGovernmentAssistance == null ? 'Select yes or no' : activeForm.hasReceivedGovernmentAssistance ? 'Yes' : 'No'}
                    <ChevronDown size={16} />
                  </ValidatedMobileField>
                </div>
                {activeForm.hasReceivedGovernmentAssistance === true && (
                  <>
                    <div className="vin-mob-input-group">
                      <span className="vin-mob-input-label">AVAILABLE GOVERNMENT ASSISTANCE</span>
                      <ValidatedMobileField as="div" id="mobile-gov-assistance" className="vin-mob-select"
                        field="head.govAssistanceAvailed" errors={validationErrors}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
                        onClick={() => setShowFormProfilePicker('govAssistanceAvailed')} role="button" tabIndex={0}
                        onKeyDown={(e) => e.key === 'Enter' && setShowFormProfilePicker('govAssistanceAvailed')}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {activeForm.govAssistanceAvailed.length
                            ? activeForm.govAssistanceAvailed.join(', ')
                            : 'Select assistance'}
                        </span>
                        <ChevronDown size={16} style={{ flexShrink: 0 }} />
                      </ValidatedMobileField>
                    </div>
                    <div className="vin-mob-input-group">
                      <label className="vin-mob-input-label" htmlFor="mobile-assistance-year">YEAR ACQUIRED</label>
                      <ValidatedMobileField id="mobile-assistance-year" type="number" min="1900" max={new Date().getFullYear()}
                        step="1" placeholder="Year" className="vin-mob-select"
                        field="head.governmentAssistanceYear" errors={validationErrors}
                        value={activeForm.governmentAssistanceYear}
                        onChange={(e) => {
                          clearValidationError('head.governmentAssistanceYear');
                          setActiveForm((prev) => ({ ...prev, governmentAssistanceYear: e.target.value }));
                        }} />
                    </div>
                  </>
                )}
                <div className="vin-mob-input-group">
                  <span className="vin-mob-input-label">RECEIVED ANY RELIEF ASSISTANCE?</span>
                  <ValidatedMobileField as="button" id="mobile-relief-assistance" type="button" className="vin-mob-select"
                    field="head.hasReceivedReliefAssistance" errors={validationErrors}
                    aria-haspopup="dialog"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowYesNoPicker({ target: 'head', field: 'hasReceivedReliefAssistance', title: 'Received any relief assistance?' })}>
                    {activeForm.hasReceivedReliefAssistance == null ? 'Select yes or no' : activeForm.hasReceivedReliefAssistance ? 'Yes' : 'No'}
                    <ChevronDown size={16} />
                  </ValidatedMobileField>
                </div>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label" htmlFor="mobile-other-income-source">OTHER SOURCE OF INCOME (OPTIONAL)</label>
                  <input id="mobile-other-income-source" type="text" maxLength={200}
                    placeholder="Other source of income" className="vin-mob-select"
                    value={activeForm.otherIncomeSource}
                    onChange={(e) => setActiveForm({ ...activeForm, otherIncomeSource: e.target.value })} />
                </div>
                <div className="vin-mob-input-group">
                  <span className="vin-mob-input-label">FLOOD DEPTH</span>
                  <div id="mobile-flood-depth" className="vin-mob-select"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
                    onClick={() => setShowFormProfilePicker('floodDepthLevel')} role="button" tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && setShowFormProfilePicker('floodDepthLevel')}>
                    <span>{activeForm.floodDepthLevel || 'Select flood depth'}</span>
                    <ChevronDown size={16} />
                  </div>
                </div>
                <div className="vin-mob-input-group">
                  <span className="vin-mob-input-label">CHARACTERISTICS OF THE HOUSE</span>
                  <button type="button" id="mobile-characteristics-remarks" className="vin-mob-select"
                    aria-haspopup="dialog"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowFormChoicePicker({ target: 'head', field: 'characteristicsRemarks' })}>
                    <span>{activeForm.characteristicsRemarks || 'Select house characteristics'}</span>
                    <ChevronDown size={16} />
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span className="vin-mob-input-label">FAMILY MEMBERS</span>
                <button type="button" className="vin-mob-add-member-btn" onClick={addMember}>
                  <Plus size={14} /><span>Add</span>
                </button>
              </div>
              {activeForm.members.map((m, idx) => (
                <div key={idx} className="vin-mob-member-box">
                  <div className="vin-mob-member-top">
                    <div className="vin-mob-member-name-field">
                      <ValidatedMobileField type="text" placeholder="First name" aria-label={`Member ${idx + 1} first name`} className="vin-mob-select"
                        field={`member-${idx}.firstName`} errors={validationErrors}
                        value={m.firstName ?? ''} onChange={(e) => setMemberNamePart(idx, 'firstName', e.target.value)}
                        style={{ padding: '8px', minWidth: 0 }} />
                    </div>
                    <div className="vin-mob-member-name-field">
                      <input type="text" placeholder="Middle" aria-label={`Member ${idx + 1} middle name`} className="vin-mob-select"
                        value={m.middleName ?? ''} onChange={(e) => setMemberNamePart(idx, 'middleName', e.target.value)}
                        style={{ padding: '8px', minWidth: 0 }} />
                    </div>
                    <div className="vin-mob-member-last-name-wrap">
                      <button type="button" className="vin-mob-member-delete-btn" onClick={() => removeMember(idx)}
                        aria-label={`Delete family member ${idx + 1}`} title="Delete member">
                        <Trash2 size={14} />
                      </button>
                      <ValidatedMobileField type="text" placeholder="Last name" aria-label={`Member ${idx + 1} last name`} className="vin-mob-select"
                        field={`member-${idx}.lastName`} errors={validationErrors}
                        value={m.lastName ?? ''} onChange={(e) => setMemberNamePart(idx, 'lastName', e.target.value)}
                        style={{ padding: '8px', minWidth: 0 }} />
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.3fr', gap: 8 }}>
                    <ValidatedMobileField type="number" placeholder="Age" className="vin-mob-select" value={m.age}
                      field={`member-${idx}.age`} errors={validationErrors}
                      onChange={(e) => {
                        clearValidationError(`member-${idx}.age`);
                        const u = [...activeForm.members];
                        u[idx].age = e.target.value;
                        setActiveForm({ ...activeForm, members: u });
                      }}
                      style={{ padding: 8 }} />
                    <button type="button" className="vin-mob-select"
                      style={{ padding: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                      onClick={() => setShowGenderPicker({ target: 'member', index: idx })}>
                      {m.sex || 'Gender'}<ChevronDown size={14} />
                    </button>
                    <div
                      className="vin-mob-select"
                      style={{
                        padding: '8px 10px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        cursor: 'pointer',
                        boxSizing: 'border-box',
                        minHeight: 38
                      }}
                      onClick={() => setShowFormCategoryPicker({ target: 'member', index: idx })}
                      role="button"
                      tabIndex={0}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.82rem' }}>
                        {Array.isArray(m.vulnerabilities) && m.vulnerabilities.length > 0
                          ? m.vulnerabilities.join(', ')
                          : 'None'}
                      </span>
                      <ChevronDown size={14} style={{ color: '#64748b', flexShrink: 0 }} />
                    </div>
                  </div>
                  <div className="vin-mob-input-group">
                    <span className="vin-mob-input-label">RELATIONSHIP TO HOUSEHOLD HEAD</span>
                    <button type="button" className="vin-mob-select"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                      onClick={() => setShowFormChoicePicker({ target: 'member', index: idx, field: 'relationship' })}>
                      {m.relationship || 'Select relationship'}<ChevronDown size={14} />
                    </button>
                  </div>
                  <div className="vin-mob-input-group">
                    <span className="vin-mob-input-label">OCCUPATION</span>
                    <button type="button" className="vin-mob-select"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left', font: 'inherit', cursor: 'pointer' }}
                      onClick={() => setShowFormChoicePicker({ target: 'member', index: idx, field: 'occupation' })}>
                      {m.occupation || 'Select occupation'}<ChevronDown size={14} />
                    </button>
                  </div>
                  <div className="vin-mob-input-group">
                    <span className="vin-mob-input-label">ASSIGNED ROOM (OPTIONAL)</span>
                    <button
                      type="button"
                      className="vin-mob-select"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                      onClick={() => setShowMemberRoomPicker({ target: 'member', index: idx })}
                    >
                      {m.room ? formatRoomLabel(m.room) : `Same as Household (${activeForm.room || 'Unassigned'})`}
                      <ChevronDown size={14} />
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
                    <span className="vin-mob-input-label">MEMBER PROFILE</span>
                    <div className="vin-mob-input-group">
                      <label className="vin-mob-input-label" htmlFor={`mobile-member-monthly-income-${idx}`}>MONTHLY INCOME</label>
                      <ValidatedMobileField id={`mobile-member-monthly-income-${idx}`} type="number" min="0" max="99999999.99" step="0.01"
                        placeholder="0" className="vin-mob-select" value={m.monthlyIncome ?? ''}
                        field={`member-${idx}.monthlyIncome`} errors={validationErrors}
                        onChange={(e) => {
                          clearValidationError(`member-${idx}.monthlyIncome`);
                          setActiveForm((prev) => ({
                            ...prev,
                            members: prev.members.map((member, index) =>
                              index === idx ? { ...member, monthlyIncome: e.target.value } : member
                            ),
                          }));
                        }} />
                    </div>
                    <div className="vin-mob-input-group">
                      <span className="vin-mob-input-label">WORKED IN DOLE BEFORE?</span>
                      <ValidatedMobileField as="button" id={`mobile-member-worked-dole-${idx}`} type="button" className="vin-mob-select"
                        field={`member-${idx}.hasWorkedDole`} errors={validationErrors}
                        aria-haspopup="dialog"
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                        onClick={() => setShowYesNoPicker({ target: 'member', index: idx, field: 'hasWorkedDole', title: `Worked in DOLE before? — Member #${idx + 1}` })}>
                        {m.hasWorkedDole == null ? 'Select yes or no' : m.hasWorkedDole ? 'Yes' : 'No'}
                        <ChevronDown size={16} />
                      </ValidatedMobileField>
                    </div>
                    {m.hasWorkedDole === true && (
                      <div className="vin-mob-input-group">
                        <label className="vin-mob-input-label" htmlFor={`mobile-member-dole-year-${idx}`}>WHEN? (YEAR)</label>
                        <ValidatedMobileField id={`mobile-member-dole-year-${idx}`} type="number" min="1900" max={new Date().getFullYear()}
                          step="1" placeholder="Year" className="vin-mob-select" value={m.doleEmploymentYear ?? ''}
                          field={`member-${idx}.doleEmploymentYear`} errors={validationErrors}
                          onChange={(e) => {
                            clearValidationError(`member-${idx}.doleEmploymentYear`);
                            setActiveForm((prev) => ({
                              ...prev,
                              members: prev.members.map((member, index) =>
                                index === idx ? { ...member, doleEmploymentYear: e.target.value } : member
                              ),
                            }));
                          }} />
                      </div>
                    )}
                    <div className="vin-mob-input-group">
                      <span className="vin-mob-input-label">GOVERNMENT ASSISTANCE RECEIVED?</span>
                      <ValidatedMobileField as="button" id={`mobile-member-government-assistance-${idx}`} type="button" className="vin-mob-select"
                        field={`member-${idx}.hasReceivedGovernmentAssistance`} errors={validationErrors}
                        aria-haspopup="dialog"
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                        onClick={() => setShowYesNoPicker({ target: 'member', index: idx, field: 'hasReceivedGovernmentAssistance', title: `Government assistance received? — Member #${idx + 1}` })}>
                        {m.hasReceivedGovernmentAssistance == null ? 'Select yes or no' : m.hasReceivedGovernmentAssistance ? 'Yes' : 'No'}
                        <ChevronDown size={16} />
                      </ValidatedMobileField>
                    </div>
                    {m.hasReceivedGovernmentAssistance === true && (
                      <>
                        <div className="vin-mob-input-group">
                          <span className="vin-mob-input-label">GOVERNMENT ASSISTANCE</span>
                          <ValidatedMobileField as="button" type="button" className="vin-mob-select"
                            field={`member-${idx}.govAssistanceAvailed`} errors={validationErrors}
                            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                            onClick={() => setShowMemberAssistancePicker(idx)}>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {m.govAssistanceAvailed?.length ? m.govAssistanceAvailed.join(', ') : 'Select assistance'}
                            </span>
                            <ChevronDown size={14} />
                          </ValidatedMobileField>
                        </div>
                        <div className="vin-mob-input-group">
                          <label className="vin-mob-input-label" htmlFor={`mobile-member-assistance-year-${idx}`}>YEAR ACQUIRED</label>
                          <ValidatedMobileField id={`mobile-member-assistance-year-${idx}`} type="number" min="1900" max={new Date().getFullYear()}
                            step="1" placeholder="Year" className="vin-mob-select" value={m.governmentAssistanceYear ?? ''}
                            field={`member-${idx}.governmentAssistanceYear`} errors={validationErrors}
                            onChange={(e) => {
                              clearValidationError(`member-${idx}.governmentAssistanceYear`);
                              setActiveForm((prev) => ({
                                ...prev,
                                members: prev.members.map((member, index) =>
                                  index === idx ? { ...member, governmentAssistanceYear: e.target.value } : member
                                ),
                              }));
                            }} />
                        </div>
                      </>
                    )}
                    <div className="vin-mob-input-group">
                      <span className="vin-mob-input-label">RECEIVED ANY RELIEF ASSISTANCE?</span>
                      <ValidatedMobileField as="button" id={`mobile-member-relief-assistance-${idx}`} type="button" className="vin-mob-select"
                        field={`member-${idx}.hasReceivedReliefAssistance`} errors={validationErrors}
                        aria-haspopup="dialog"
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                        onClick={() => setShowYesNoPicker({ target: 'member', index: idx, field: 'hasReceivedReliefAssistance', title: `Received any relief assistance? — Member #${idx + 1}` })}>
                        {m.hasReceivedReliefAssistance == null ? 'Select yes or no' : m.hasReceivedReliefAssistance ? 'Yes' : 'No'}
                        <ChevronDown size={16} />
                      </ValidatedMobileField>
                    </div>
                    <div className="vin-mob-input-group">
                      <label className="vin-mob-input-label" htmlFor={`mobile-member-other-income-${idx}`}>OTHER SOURCE OF INCOME (OPTIONAL)</label>
                      <input id={`mobile-member-other-income-${idx}`} type="text" maxLength={200}
                        placeholder="Other source of income" className="vin-mob-select" value={m.otherIncomeSource || ''}
                        onChange={(e) => setActiveForm((prev) => ({
                          ...prev,
                          members: prev.members.map((member, index) =>
                            index === idx ? { ...member, otherIncomeSource: e.target.value } : member
                          ),
                        }))} />
                    </div>
                    <div className="vin-mob-input-group">
                      <label className="vin-mob-input-label" htmlFor={`mobile-member-flood-depth-${idx}`}>FLOOD DEPTH</label>
                      <select id={`mobile-member-flood-depth-${idx}`} className="vin-mob-select" value={m.floodDepthLevel || ''}
                        onChange={(e) => setActiveForm((prev) => ({
                          ...prev,
                          members: prev.members.map((member, index) =>
                            index === idx ? { ...member, floodDepthLevel: e.target.value } : member
                          ),
                        }))}>
                        <option value="">Select flood depth</option>
                        {HOUSEHOLD_PROFILE_OPTIONS.floodDepthLevel.map((level) => <option key={level} value={level}>{level}</option>)}
                      </select>
                    </div>
                    <div className="vin-mob-input-group">
                      <label className="vin-mob-input-label" htmlFor={`mobile-member-characteristics-${idx}`}>CHARACTERISTICS / REMARKS</label>
                      <textarea id={`mobile-member-characteristics-${idx}`} placeholder="Additional characteristics"
                        className="vin-mob-select" rows={3} value={m.characteristicsRemarks || ''}
                        onChange={(e) => setActiveForm((prev) => ({
                          ...prev,
                          members: prev.members.map((member, index) =>
                            index === idx ? { ...member, characteristicsRemarks: e.target.value } : member
                          ),
                        }))} />
                    </div>
                  </div>
                </div>
              ))}
              <button type="submit" className="vin-mob-sheet-submit-btn" disabled={isSaving}>
                {isSaving ? 'Saving household...' : 'Review Information'}
              </button>
            </form>
          </div>
        </div>
      )}
      {/* ── ADD FAMILY MEMBER POPUP MODAL ── */}
      {memberDraft && (
        <div className="vin-mob-sheet-overlay" style={{ zIndex: 1050, alignItems: 'center', padding: 16 }} onClick={() => setMemberDraft(null)}>
          <div className="vin-mob-sheet-content" style={{ maxWidth: 460, borderRadius: 20 }} onClick={(e) => e.stopPropagation()}>
            <div className="vin-mob-sheet-header">
              <h2 className="vin-mob-sheet-title" style={{ fontSize: '1.15rem' }}>Add Family Member</h2>
              <button type="button" className="vin-mob-sheet-close" onClick={() => setMemberDraft(null)} aria-label="Close">
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">FIRST NAME *</label>
                  <input
                    type="text"
                    className="vin-mob-select"
                    placeholder="First name"
                    value={memberDraft.firstName}
                    onChange={(e) => {
                      setMemberDraftError('');
                      setMemberDraft((prev) => ({ ...prev, firstName: e.target.value }));
                    }}
                    autoFocus
                  />
                </div>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">LAST NAME *</label>
                  <input
                    type="text"
                    className="vin-mob-select"
                    placeholder="Last name"
                    value={memberDraft.lastName}
                    onChange={(e) => {
                      setMemberDraftError('');
                      setMemberDraft((prev) => ({ ...prev, lastName: e.target.value }));
                    }}
                  />
                </div>
              </div>

              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">MIDDLE NAME</label>
                <input
                  type="text"
                  className="vin-mob-select"
                  placeholder="Middle name (optional)"
                  value={memberDraft.middleName}
                  onChange={(e) => setMemberDraft((prev) => ({ ...prev, middleName: e.target.value }))}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.3fr', gap: 8 }}>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">Age *</label>
                  <input
                    type="number"
                    min="0"
                    max="120"
                    className="vin-mob-select"
                    placeholder="Age"
                    value={memberDraft.age}
                    onChange={(e) => {
                      setMemberDraftError('');
                      setMemberDraft((prev) => ({ ...prev, age: e.target.value }));
                    }}
                  />
                </div>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">SEX</label>
                  <button
                    type="button"
                    className="vin-mob-select"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowGenderPicker({ target: 'memberDraft' })}
                  >
                    {memberDraft.sex || 'Select gender'}<ChevronDown size={14} />
                  </button>
                </div>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">VULNERABILITY</label>
                  <div
                    className="vin-mob-select"
                    style={{
                      padding: '8px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      cursor: 'pointer',
                      boxSizing: 'border-box',
                      minHeight: 38,
                    }}
                    onClick={() => setShowFormCategoryPicker({ target: 'memberDraft' })}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && setShowFormCategoryPicker({ target: 'memberDraft' })}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.82rem' }}>
                      {Array.isArray(memberDraft.vulnerabilities) && memberDraft.vulnerabilities.length > 0
                        ? memberDraft.vulnerabilities.join(', ')
                        : 'None'}
                    </span>
                    <ChevronDown size={14} style={{ color: '#64748b', flexShrink: 0 }} />
                  </div>
                </div>
              </div>

              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">RELATIONSHIP TO HOUSEHOLD HEAD</label>
                <button
                  type="button"
                  className="vin-mob-select"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                  onClick={() => setShowFormChoicePicker({ target: 'memberDraft', field: 'relationship' })}
                >
                  {memberDraft.relationship || 'Select relationship'}<ChevronDown size={14} />
                </button>
              </div>

              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">OCCUPATION</label>
                <button
                  type="button"
                  className="vin-mob-select"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                  onClick={() => setShowFormChoicePicker({ target: 'memberDraft', field: 'occupation' })}
                >
                  {memberDraft.occupation || 'Select occupation (optional)'}<ChevronDown size={14} />
                </button>
              </div>

              <div className="vin-mob-input-group">
                <label className="vin-mob-input-label">ASSIGNED ROOM (OPTIONAL)</label>
                <button
                  type="button"
                  className="vin-mob-select"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                  onClick={() => setShowMemberRoomPicker({ target: 'memberDraft' })}
                >
                  {memberDraft.room ? formatRoomLabel(memberDraft.room) : `Same as Household (${activeForm.room || 'Unassigned'})`}
                  <ChevronDown size={14} />
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 4 }}>
                <span className="vin-mob-input-label">MEMBER PROFILE</span>
                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">MONTHLY INCOME</label>
                  <input
                    type="number"
                    min="0"
                    max="99999999.99"
                    step="0.01"
                    placeholder="0"
                    className="vin-mob-select"
                    value={memberDraft.monthlyIncome ?? ''}
                    onChange={(e) => setMemberDraft((prev) => ({ ...prev, monthlyIncome: e.target.value }))}
                  />
                </div>

                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">WORKED IN DOLE BEFORE?</label>
                  <button
                    type="button"
                    className="vin-mob-select"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowYesNoPicker({ target: 'memberDraft', field: 'hasWorkedDole', title: 'Worked in DOLE before?' })}
                  >
                    {memberDraft.hasWorkedDole == null ? 'Select yes or no' : memberDraft.hasWorkedDole ? 'Yes' : 'No'}
                    <ChevronDown size={14} />
                  </button>
                </div>

                {memberDraft.hasWorkedDole === true && (
                  <div className="vin-mob-input-group">
                    <label className="vin-mob-input-label">WHEN? (YEAR)</label>
                    <input
                      type="number"
                      min="1900"
                      max={new Date().getFullYear()}
                      step="1"
                      placeholder="Year"
                      className="vin-mob-select"
                      value={memberDraft.doleEmploymentYear ?? ''}
                      onChange={(e) => setMemberDraft((prev) => ({ ...prev, doleEmploymentYear: e.target.value }))}
                    />
                  </div>
                )}

                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">GOVERNMENT ASSISTANCE RECEIVED?</label>
                  <button
                    type="button"
                    className="vin-mob-select"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowYesNoPicker({ target: 'memberDraft', field: 'hasReceivedGovernmentAssistance', title: 'Government assistance received?' })}
                  >
                    {memberDraft.hasReceivedGovernmentAssistance == null ? 'Select yes or no' : memberDraft.hasReceivedGovernmentAssistance ? 'Yes' : 'No'}
                    <ChevronDown size={14} />
                  </button>
                </div>

                {memberDraft.hasReceivedGovernmentAssistance === true && (
                  <div className="vin-mob-input-group">
                    <label className="vin-mob-input-label">YEAR ACQUIRED</label>
                    <input
                      type="number"
                      min="1900"
                      max={new Date().getFullYear()}
                      step="1"
                      placeholder="Year"
                      className="vin-mob-select"
                      value={memberDraft.governmentAssistanceYear ?? ''}
                      onChange={(e) => setMemberDraft((prev) => ({ ...prev, governmentAssistanceYear: e.target.value }))}
                    />
                  </div>
                )}

                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">RECEIVED ANY RELIEF ASSISTANCE?</label>
                  <button
                    type="button"
                    className="vin-mob-select"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowYesNoPicker({ target: 'memberDraft', field: 'hasReceivedReliefAssistance', title: 'Received any relief assistance?' })}
                  >
                    {memberDraft.hasReceivedReliefAssistance == null ? 'Select yes or no' : memberDraft.hasReceivedReliefAssistance ? 'Yes' : 'No'}
                    <ChevronDown size={14} />
                  </button>
                </div>

                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">OTHER SOURCE OF INCOME (OPTIONAL)</label>
                  <input
                    type="text"
                    maxLength={200}
                    placeholder="Other source of income"
                    className="vin-mob-select"
                    value={memberDraft.otherIncomeSource ?? ''}
                    onChange={(e) => setMemberDraft((prev) => ({ ...prev, otherIncomeSource: e.target.value }))}
                  />
                </div>

                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">FLOOD DEPTH</label>
                  <button
                    type="button"
                    className="vin-mob-select"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
                    onClick={() => setShowMemberDraftProfilePicker('floodDepthLevel')}
                  >
                    {memberDraft.floodDepthLevel || 'Select flood depth'}<ChevronDown size={14} />
                  </button>
                </div>

                <div className="vin-mob-input-group">
                  <label className="vin-mob-input-label">CHARACTERISTICS / REMARKS</label>
                  <input
                    type="text"
                    maxLength={200}
                    placeholder="Characteristics / remarks (optional)"
                    className="vin-mob-select"
                    value={memberDraft.characteristicsRemarks ?? ''}
                    onChange={(e) => setMemberDraft((prev) => ({ ...prev, characteristicsRemarks: e.target.value }))}
                  />
                </div>
              </div>

              {memberDraftError && (
                <div style={{ color: '#dc2626', fontSize: '0.82rem', fontWeight: 600 }}>
                  {memberDraftError}
                </div>
              )}

              <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                <button
                  type="button"
                  className="vin-hh-filter-pill"
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => setMemberDraft(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="vin-hh-filter-sheet-apply"
                  style={{ flex: 1, marginTop: 0 }}
                  onClick={handleConfirmAddMember}
                >
                  Add Member
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {confirmDeleteHousehold && (
        <div
          className="vin-room-result-overlay"
          style={{ zIndex: 1200 }}
          onClick={() => !isDeletingHousehold && setConfirmDeleteHousehold(null)}
        >
          <div
            className="vin-room-result-panel error"
            role="alertdialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="vin-room-result-icon">
              <AlertTriangle size={24} />
            </div>
            <h3>Delete Household</h3>
            <p>
              Are you sure you want to permanently delete <strong>{confirmDeleteHousehold.name}</strong>? This action cannot be undone.
            </p>
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <button
                type="button"
                style={{ flex: 1, background: '#f1f5f9', color: '#334155' }}
                disabled={isDeletingHousehold}
                onClick={() => setConfirmDeleteHousehold(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                style={{ flex: 1, background: '#dc2626', color: '#ffffff' }}
                disabled={isDeletingHousehold}
                onClick={async () => {
                  const target = confirmDeleteHousehold;
                  setIsDeletingHousehold(true);
                  try {
                    await deleteHousehold(target.id);
                    setHouseholds((prev) => prev.filter((h) => h.id !== target.id));
                    setConfirmDeleteHousehold(null);
                    setModalMode(null);
                    setFeedbackDialog({
                      type: 'success',
                      title: 'Household Deleted',
                      message: `${target.name} has been deleted.`,
                    });
                  } catch (err) {
                    setConfirmDeleteHousehold(null);
                    setFeedbackDialog({
                      type: 'error',
                      title: 'Delete Failed',
                      message: err.message || 'Could not delete this household. Please try again.',
                    });
                  } finally {
                    setIsDeletingHousehold(false);
                  }
                }}
              >
                {isDeletingHousehold ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDeleteMember && (
        <div
          className="vin-room-result-overlay"
          style={{ zIndex: 1100 }}
          onClick={() => setConfirmDeleteMember(null)}
        >
          <div
            className="vin-room-result-panel error"
            role="alertdialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="vin-room-result-icon">
              <AlertTriangle size={24} />
            </div>
            <h3>Delete Family Member</h3>
            <p>
              Are you sure you want to remove <strong>{confirmDeleteMember.name}</strong> from this household?
            </p>
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <button
                type="button"
                style={{ flex: 1, background: '#f1f5f9', color: '#334155' }}
                onClick={() => setConfirmDeleteMember(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                style={{ flex: 1, background: '#dc2626', color: '#ffffff' }}
                onClick={confirmRemoveMember}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {showHouseholdReview && modalMode && (
        <HouseholdReviewModal
          form={activeForm}
          mode={modalMode}
          isSaving={isSaving}
          onEdit={() => setShowHouseholdReview(false)}
          onConfirm={() => handleSaveHousehold(null, true)}
        />
      )}

      {/* ── FORM CENTER PICKER ── */}
      {showFormCenterPicker && (
        <CenterSelectSheet
          selected={activeForm.center}
          centersList={centers}
          showAllOption={false}
          allCentersSub="Select the evacuation center for this household"
          onSelect={(c) => {
            clearValidationError('room');
            setActiveForm((prev) => ({
              ...prev,
              center: c,
              room: prev.center !== c ? 'Unassigned' : (prev.room || 'Unassigned'),
            }));
            setShowFormCenterPicker(false);
          }}
          onClose={() => setShowFormCenterPicker(false)}
        />
      )}

      {/* ── FORM ROOM PICKER ── */}
      {showFormRoomPicker && (
        <RoomSelectSheet
          selected={activeForm.room}
          centerName={activeForm.center}
          centersList={centers}
          roomOptions={activeFormRooms}
          requiredCapacity={activeForm.members.length + 1}
          showAllOption={false}
          includeUnassigned={true}
          allRoomsSub="Select the room at this evacuation center"
          onSelect={(r) => {
            clearValidationError('room');
            setActiveForm((prev) => ({ ...prev, room: r }));
            setShowFormRoomPicker(false);
          }}
          onClose={() => setShowFormRoomPicker(false)}
        />
      )}

      {/* ── FORM CATEGORY PICKER ── */}
      {showFormCategoryPicker && (
        <CategorySelectSheet
          selected={
            showFormCategoryPicker.target === 'memberDraft'
              ? memberDraft?.vulnerabilities || []
              : showFormCategoryPicker.target === 'member'
                ? activeForm.members[showFormCategoryPicker.index]?.vulnerabilities || []
                : activeForm.vulnerabilities || []
          }
          title={
            showFormCategoryPicker.target === 'memberDraft'
              ? 'New Member Vulnerabilities'
              : showFormCategoryPicker.target === 'member'
                ? `Vulnerabilities for ${activeForm.members[showFormCategoryPicker.index]?.name || `Member #${showFormCategoryPicker.index + 1}`}`
                : 'Household Head Vulnerabilities'
          }
          onSelect={(cats) => {
            if (showFormCategoryPicker.target === 'memberDraft') {
              setMemberDraft((prev) => (prev ? { ...prev, vulnerabilities: cats } : prev));
            } else if (showFormCategoryPicker.target === 'member') {
              const u = [...activeForm.members];
              u[showFormCategoryPicker.index].vulnerabilities = cats;
              setActiveForm((prev) => ({ ...prev, members: u }));
            } else {
              setActiveForm((prev) => ({ ...prev, vulnerabilities: cats }));
            }
            setShowFormCategoryPicker(null);
          }}
          onClose={() => setShowFormCategoryPicker(null)}
        />
      )}
      {showFormProfilePicker && (
        <ProfileSelectSheet
          selected={activeForm[showFormProfilePicker]}
          options={HOUSEHOLD_PROFILE_OPTIONS[showFormProfilePicker]}
          multiple={showFormProfilePicker === 'govAssistanceAvailed'}
          selectImmediately={showFormProfilePicker === 'floodDepthLevel'}
          autoFocusSearch={showFormProfilePicker !== 'floodDepthLevel'}
          title={{
            govAssistanceAvailed: 'Select Government Assistance',
            floodDepthLevel: 'Select Flood Depth',
          }[showFormProfilePicker]}
          otherMaxLength={showFormProfilePicker === 'floodDepthLevel' ? 50 : 100}
          onSelect={(value) => {
            if (showFormProfilePicker === 'govAssistanceAvailed') {
              clearValidationError('head.govAssistanceAvailed');
            }
            setActiveForm((prev) => ({
              ...prev,
              [showFormProfilePicker]: value,
            }));
          }}
          onClose={() => setShowFormProfilePicker(null)}
        />
      )}
      {showMemberAssistancePicker !== null && (
        <ProfileSelectSheet
          selected={activeForm.members[showMemberAssistancePicker]?.govAssistanceAvailed || []}
          options={HOUSEHOLD_PROFILE_OPTIONS.govAssistanceAvailed}
          multiple
          title={`Government Assistance for ${activeForm.members[showMemberAssistancePicker]?.name || `Member #${showMemberAssistancePicker + 1}`}`}
          onSelect={(value) => {
            clearValidationError(`member-${showMemberAssistancePicker}.govAssistanceAvailed`);
            setActiveForm((prev) => ({
              ...prev,
              members: prev.members.map((member, index) =>
                index === showMemberAssistancePicker ? { ...member, govAssistanceAvailed: value } : member
              ),
            }));
          }}
          onClose={() => setShowMemberAssistancePicker(null)}
        />
      )}
      {showMemberDraftProfilePicker && (
        <ProfileSelectSheet
          selected={memberDraft?.[showMemberDraftProfilePicker]}
          options={HOUSEHOLD_PROFILE_OPTIONS[showMemberDraftProfilePicker] || []}
          selectImmediately
          autoFocusSearch={false}
          title={showMemberDraftProfilePicker === 'floodDepthLevel' ? 'Select Flood Depth' : 'Select Option'}
          onSelect={(value) => setMemberDraft((prev) => prev ? ({
            ...prev,
            [showMemberDraftProfilePicker]: value,
          }) : prev)}
          onClose={() => setShowMemberDraftProfilePicker(null)}
        />
      )}
      {showMemberRoomPicker && (
        <RoomSelectSheet
          selected={showMemberRoomPicker.target === 'memberDraft'
            ? (memberDraft?.room || 'Same as Household')
            : (activeForm.members[showMemberRoomPicker.index]?.room || 'Same as Household')}
          centerName={activeForm.center}
          centersList={centers}
          roomOptions={getMemberRoomOptions()}
          showAllOption={false}
          onSelect={(value) => {
            const room = value === 'Same as Household' ? '' : value;
            if (showMemberRoomPicker.target === 'memberDraft') {
              setMemberDraft((prev) => prev ? ({ ...prev, room }) : prev);
            } else {
              setActiveForm((prev) => ({
                ...prev,
                members: prev.members.map((member, index) => (
                  index === showMemberRoomPicker.index ? { ...member, room } : member
                )),
              }));
            }
          }}
          onClose={() => setShowMemberRoomPicker(null)}
        />
      )}
      {showGenderPicker && (
        <GenderSelectSheet
          selected={showGenderPicker.target === 'memberDraft'
            ? memberDraft?.sex
            : showGenderPicker.target === 'member'
              ? activeForm.members[showGenderPicker.index]?.sex
              : activeForm.sex}
          title={showGenderPicker.target === 'memberDraft'
            ? 'Select Member Gender'
            : showGenderPicker.target === 'member'
              ? `Gender for ${activeForm.members[showGenderPicker.index]?.name || `Member #${showGenderPicker.index + 1}`}`
              : 'Select Household Head Gender'}
          onSelect={(sex) => {
            if (showGenderPicker.target === 'memberDraft') {
              setMemberDraft((prev) => prev ? ({ ...prev, sex }) : prev);
            } else if (showGenderPicker.target === 'member') {
              setActiveForm((prev) => ({
                ...prev,
                members: prev.members.map((member, index) =>
                  index === showGenderPicker.index ? { ...member, sex } : member
                ),
              }));
            } else {
              setActiveForm((prev) => ({ ...prev, sex }));
            }
          }}
          onClose={() => setShowGenderPicker(null)}
        />
      )}
      {showYesNoPicker && (
        <ChoiceSelectSheet
          selected={getYesNoChoice(showYesNoPicker)}
          options={['Yes', 'No']}
          title={showYesNoPicker.title}
          onSelect={(choice) => setYesNoValue(
            showYesNoPicker.target,
            showYesNoPicker.index,
            showYesNoPicker.field,
            choice
          )}
          onClose={() => setShowYesNoPicker(null)}
        />
      )}
      {showFormChoicePicker && (
        <ChoiceSelectSheet
          selected={showFormChoicePicker.target === 'head'
            ? activeForm[showFormChoicePicker.field]
            : showFormChoicePicker.target === 'memberDraft'
              ? memberDraft?.[showFormChoicePicker.field]
              : activeForm.members[showFormChoicePicker.index]?.[showFormChoicePicker.field]}
          options={
            showFormChoicePicker.field === 'relationship'
              ? HOUSEHOLD_RELATIONSHIPS
              : showFormChoicePicker.field === 'characteristicsRemarks'
                ? HOUSEHOLD_PROFILE_OPTIONS.houseCharacteristics
                : OCCUPATION_OPTIONS
          }
          title={showFormChoicePicker.field === 'relationship'
            ? 'Select Relationship to Head'
            : showFormChoicePicker.field === 'characteristicsRemarks'
              ? 'Characteristics of the House'
              : showFormChoicePicker.target === 'head' ? 'Select Head Occupation' : 'Select Member Occupation'}
          allowOther={showFormChoicePicker.field === 'occupation' || showFormChoicePicker.field === 'characteristicsRemarks'}
          onSelect={(value) => {
            if (showFormChoicePicker.target === 'head') {
              setActiveForm((prev) => ({ ...prev, [showFormChoicePicker.field]: value }));
            } else if (showFormChoicePicker.target === 'memberDraft') {
              setMemberDraft((prev) => prev ? ({ ...prev, [showFormChoicePicker.field]: value }) : prev);
            } else {
              setActiveForm((prev) => ({
                ...prev,
                members: prev.members.map((member, index) =>
                  index === showFormChoicePicker.index
                    ? { ...member, [showFormChoicePicker.field]: value }
                    : member
                ),
              }));
            }
          }}
          onClose={() => setShowFormChoicePicker(null)}
        />
      )}

      <ConfirmModal
        isOpen={showLeaveRegisterConfirm}
        title="Leave Registration?"
        message="Are you sure you want to leave? All entered household information will be reset if you leave."
        confirmLabel="Leave & Reset"
        cancelLabel="Stay"
        variant="danger"
        onConfirm={confirmLeaveRegister}
        onCancel={() => setShowLeaveRegisterConfirm(false)}
      />
    </div>
  );
}
