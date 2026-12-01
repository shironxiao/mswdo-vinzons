import { useState, useMemo, useEffect } from 'react';
import {
  Printer,
  FileDown,
  X,
  Building,
  MapPin,
  Compass,
  Users,
  Eye,
} from 'lucide-react';
import { isCenterMatch } from '../lib/evacuationCenters.js';
import { fetchBarangayEvacuationAssignments } from '../lib/barangayEvacuationAssignments.js';
import { openMonitorLogWindow } from '../lib/monitorLogPrintService.js';
import { ConfirmModal } from './ConfirmModal.jsx';
import './PrintStubModal.css';

const STANDARD_PUROKS = [
  'All Puroks',
  'Purok 1',
  'Purok 2',
  'Purok 3',
  'Purok 4',
  'Purok 5',
  'Purok 6',
  'Purok 7',
  'Purok 8',
];

function normalizeBarangayName(value) {
  return String(value || '')
    .trim()
    .replace(/^brgy\.?\s*/i, '')
    .replace(/^barangay\s+/i, '')
    .toLowerCase();
}

function normalizePurokName(value) {
  const clean = String(value || '').trim().toLowerCase();
  if (!clean) return '';
  if (/^\d+$/.test(clean)) return `purok ${clean}`;
  return clean.replace(/^purok\s*/i, 'purok ').trim();
}

export function PrintMonitorLogModal({
  isOpen,
  onClose,
  selectedEvent,
  centers = [],
  monitoringRecords = [],
  initialCenter = '',
}) {
  const defaultCenter = initialCenter || (centers.length > 0 ? (centers[0].displayName || centers[0].name) : '');
  const [selectedCenter, setSelectedCenter] = useState(defaultCenter);
  const [selectedBarangay, setSelectedBarangay] = useState('');
  const [selectedPurok, setSelectedPurok] = useState('');
  const [printError, setPrintError] = useState('');
  const [centerAssignments, setCenterAssignments] = useState([]);

  useEffect(() => {
    if (!isOpen) return;
    let isCancelled = false;
    fetchBarangayEvacuationAssignments()
      .then((rows) => {
        if (!isCancelled) setCenterAssignments(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (!isCancelled) setCenterAssignments([]);
      });
    return () => { isCancelled = true; };
  }, [isOpen]);

  const activeCenter = useMemo(() => {
    if (selectedCenter && centers.some((c) => (c.displayName || c.name) === selectedCenter)) {
      return selectedCenter;
    }
    return defaultCenter;
  }, [selectedCenter, centers, defaultCenter]);

  const selectedCenterObj = useMemo(
    () => centers.find((c) => c.displayName === activeCenter || c.name === activeCenter) || null,
    [centers, activeCenter]
  );

  const assignedForSelectedCenter = useMemo(() => {
    if (!activeCenter || !selectedCenterObj?.id) return [];
    return centerAssignments.filter((a) => {
      const ids = Array.isArray(a.center_ids) && a.center_ids.length
        ? a.center_ids
        : Array.isArray(a.centerIds) && a.centerIds.length
          ? a.centerIds
          : [a.center_id].filter(Boolean);
      return ids.includes(selectedCenterObj.id);
    });
  }, [activeCenter, selectedCenterObj, centerAssignments]);

  const availableBarangays = useMemo(
    () => Array.from(new Set(assignedForSelectedCenter.map((a) => a.barangay).filter(Boolean))).sort(),
    [assignedForSelectedCenter]
  );

  const effectiveBarangay = useMemo(() => {
    if (availableBarangays.length === 0) return '';
    return availableBarangays.includes(selectedBarangay) ? selectedBarangay : availableBarangays[0];
  }, [availableBarangays, selectedBarangay]);

  const specificAssignedPuroks = useMemo(() => {
    if (!effectiveBarangay) return [];
    const matching = assignedForSelectedCenter.filter((a) => a.barangay === effectiveBarangay);
    return Array.from(new Set(matching.map((a) => a.purok).filter(Boolean)));
  }, [effectiveBarangay, assignedForSelectedCenter]);

  const availablePuroks = useMemo(() => {
    if (!effectiveBarangay) return [];
    const matching = assignedForSelectedCenter.filter((a) => a.barangay === effectiveBarangay);
    if (matching.length === 0) return [];

    const isAllPuroksAssigned = matching.some((a) => {
      const p = String(a.purok || '').trim().toUpperCase();
      return a.allPuroks || p === 'ALL' || p === 'ALL PUROKS' || p === 'ALL PUROK';
    });

    if (isAllPuroksAssigned) {
      return STANDARD_PUROKS;
    }

    if (specificAssignedPuroks.length > 1) {
      return ['All Assigned Puroks', ...specificAssignedPuroks];
    }
    return specificAssignedPuroks;
  }, [effectiveBarangay, assignedForSelectedCenter, specificAssignedPuroks]);

  const effectivePurok = useMemo(() => {
    if (availablePuroks.length === 0) return '';
    return availablePuroks.includes(selectedPurok) ? selectedPurok : availablePuroks[0];
  }, [availablePuroks, selectedPurok]);

  // Filter ONLY current Evacuee Monitoring records
  const filteredRecords = useMemo(() => {
    if (!activeCenter || !effectiveBarangay) return [];
    const targetBrgy = normalizeBarangayName(effectiveBarangay);
    const targetPurok = normalizePurokName(effectivePurok);

    return monitoringRecords
      .filter((rec) => {
        const matchCenter =
          rec.center === activeCenter ||
          isCenterMatch(rec.center, activeCenter, centers);
        if (!matchCenter) return false;

        const matchBrgy = normalizeBarangayName(rec.barangay) === targetBrgy;
        if (!matchBrgy) return false;

        if (!effectivePurok || effectivePurok === 'All Puroks') return true;

        const recPurok = normalizePurokName(rec.purok);
        if (effectivePurok === 'All Assigned Puroks') {
          return specificAssignedPuroks.some((p) => normalizePurokName(p) === recPurok);
        }
        return recPurok === targetPurok;
      })
      .sort((a, b) =>
        (a.householdHead || '').localeCompare(b.householdHead || '', undefined, {
          sensitivity: 'base',
          numeric: true,
        })
      );
  }, [
    monitoringRecords,
    activeCenter,
    effectiveBarangay,
    effectivePurok,
    specificAssignedPuroks,
    centers,
  ]);

  const eventName = selectedEvent?.event_name || 'Municipal Evacuation Operation';

  const handleOpenDocument = (autoPrint) => {
    if (filteredRecords.length === 0) return;
    const printWindow = openMonitorLogWindow({
      eventName,
      centerName: activeCenter,
      barangay: effectiveBarangay,
      purok: effectivePurok || 'All Puroks',
      records: filteredRecords,
      autoPrint,
    });
    if (!printWindow) {
      setPrintError('Allow pop-ups for this site to open the print window.');
    }
  };

  if (!isOpen) return null;

  return (
    <>
    <div className="vin-print-modal-overlay" onClick={onClose}>
      <div className="vin-print-modal-card" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="vin-print-modal-header">
          <div className="vin-print-modal-header-left">
            <div className="vin-print-icon-badge">
              <Printer size={24} />
            </div>
            <div>
              <h2 className="vin-print-modal-title">Print Monitor Log</h2>
              <p className="vin-print-modal-subtitle">
                Current Evacuee Monitoring • Relief Pack Distribution Evidence Sheet
              </p>
            </div>
          </div>
          <button
            type="button"
            className="vin-print-modal-close-btn"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="vin-print-modal-body">
          {/* Filter Controls */}
          <div className="vin-print-filter-grid">
            {/* 1. Center */}
            <div className="vin-print-field">
              <label className="vin-print-label">
                <Building size={14} style={{ flexShrink: 0 }} />
                <span>Center</span>
              </label>
              <select
                className="vin-print-select"
                value={activeCenter}
                onChange={(e) => {
                  setSelectedCenter(e.target.value);
                  setSelectedBarangay('');
                  setSelectedPurok('');
                }}
              >
                {centers.map((c) => (
                  <option key={c.id || c.displayName} value={c.displayName || c.name}>
                    {c.displayName || c.name}
                  </option>
                ))}
              </select>
            </div>

            {/* 2. Barangay */}
            <div className="vin-print-field">
              <label className="vin-print-label">
                <MapPin size={14} style={{ flexShrink: 0 }} />
                <span>Barangay</span>
              </label>
              <select
                className="vin-print-select"
                value={effectiveBarangay}
                disabled={availableBarangays.length === 0}
                onChange={(e) => {
                  setSelectedBarangay(e.target.value);
                  setSelectedPurok('');
                }}
              >
                {availableBarangays.length === 0 ? (
                  <option value="">No assigned barangay</option>
                ) : (
                  availableBarangays.map((b) => (
                    <option key={b} value={b}>
                      Barangay {b}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* 3. Purok */}
            <div className="vin-print-field">
              <label className="vin-print-label">
                <Compass size={14} style={{ flexShrink: 0 }} />
                <span>Purok / Sitio</span>
              </label>
              <select
                className="vin-print-select"
                value={effectivePurok}
                disabled={!effectiveBarangay || availablePuroks.length === 0}
                onChange={(e) => setSelectedPurok(e.target.value)}
              >
                {!effectiveBarangay || availablePuroks.length === 0 ? (
                  <option value="">No assigned purok</option>
                ) : (
                  availablePuroks.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {/* Status Summary Banner */}
          <div className="vin-print-summary-box">
            <div className="vin-print-summary-left">
              <div className="vin-print-summary-title">
                {effectiveBarangay
                  ? `${activeCenter} • Barangay ${effectiveBarangay} (${effectivePurok || 'All Puroks'})`
                  : `${activeCenter} • No assigned barangay`}
              </div>
              <div className="vin-print-summary-meta">
                Active Evacuee Monitoring • Columns: <strong>Head of Family, Room, QR Stub Code, Signature</strong>
              </div>
            </div>
            <div className="vin-print-summary-badge">
              {filteredRecords.length > 0 ? (
                <>
                  <Users size={14} style={{ display: 'inline', marginRight: 5, verticalAlign: 'middle' }} />
                  {filteredRecords.length.toLocaleString()} {filteredRecords.length === 1 ? 'Household' : 'Households'} Found
                </>
              ) : (
                <span style={{ color: '#ffffff', fontWeight: 700 }}>No available households</span>
              )}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="vin-print-modal-footer">
          <button type="button" className="vin-btn-secondary" onClick={onClose}>
            Cancel
          </button>

          <button
            type="button"
            className="vin-btn-pdf-download"
            onClick={() => handleOpenDocument(true)}
            disabled={filteredRecords.length === 0}
          >
            <FileDown size={16} />
            <span>Download PDF</span>
          </button>

          <button
            type="button"
            className="vin-btn-print-primary"
            onClick={() => handleOpenDocument(false)}
            disabled={filteredRecords.length === 0}
          >
            <Eye size={16} />
            <span>Print Preview ({filteredRecords.length})</span>
          </button>
        </div>
      </div>
    </div>
    <ConfirmModal
      isOpen={Boolean(printError)}
      title="Unable to open print preview"
      message={printError}
      confirmLabel="OK"
      variant="info"
      showCancelButton={false}
      onConfirm={() => setPrintError('')}
      onCancel={() => setPrintError('')}
    />
    </>
  );
}
