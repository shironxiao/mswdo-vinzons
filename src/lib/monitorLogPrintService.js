import { openPrintWindow } from './stubPrintService.js';
import mswdoLogo from '../assets/mswdo logo.png';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFilename(str) {
  return String(str || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_');
}

/**
 * Builds printable HTML for the Evacuee Monitor Log (Relief Distribution Evidence Sheet).
 */
export function buildMonitorLogHtml({
  centerName = 'Evacuation Center',
  barangay = '',
  purok = 'All Puroks',
  records = [],
  autoPrint = false,
}) {
  const generatedDate = new Date().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  const logoSrc =
    typeof window !== 'undefined' && mswdoLogo && !/^data:|^https?:/i.test(mswdoLogo)
      ? new URL(mswdoLogo, window.location.origin).href
      : mswdoLogo;

  const displayBarangay = barangay
    ? (/^barangay\s+/i.test(barangay) ? barangay : `Barangay ${barangay}`)
    : 'All Assigned Barangays';

  const docTitle = `Relief_Distribution_Sheet_${sanitizeFilename(centerName)}_${sanitizeFilename(barangay || 'All')}_${sanitizeFilename(purok || 'All')}`;

  const rowsHtml = records
    .map((rec, idx) => {
      const headName = escapeHtml(rec.householdHead || 'Unnamed');
      const roomName = escapeHtml(rec.room || 'Unassigned');
      const stubCode = escapeHtml(rec.stubCode || rec.householdCode || `HH-${idx + 1}`);

      return `
        <tr>
          <td class="col-num">${idx + 1}</td>
          <td class="col-head">${headName}</td>
          <td class="col-room">${roomName}</td>
          <td class="col-code">${stubCode}</td>
          <td class="col-sig"></td>
        </tr>
      `;
    })
    .join('');

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8" />
      <title>${escapeHtml(docTitle)}</title>
      <style>
        @page {
          size: A4 portrait;
          margin: 12mm 10mm 14mm 10mm;
        }
        * {
          box-sizing: border-box;
          margin: 0;
          padding: 0;
        }
        body {
          font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          color: #0f172a;
          background: #f1f5f9;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .preview-toolbar {
          position: sticky;
          top: 0;
          z-index: 20;
          background: #1e1b4b;
          color: #ffffff;
          padding: 10px 20px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          box-shadow: 0 2px 8px rgba(15, 23, 42, 0.25);
        }
        .preview-toolbar-info {
          font-size: 13px;
          font-weight: 600;
        }
        .preview-toolbar-actions {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .preview-btn {
          border: none;
          border-radius: 8px;
          padding: 7px 14px;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
        }
        .preview-btn-print {
          background: #7c3aed;
          color: #ffffff;
        }
        .preview-btn-close {
          background: rgba(255, 255, 255, 0.14);
          color: #ffffff;
        }
        .sheet-page {
          width: 210mm;
          min-height: 297mm;
          margin: 16px auto;
          background: #ffffff;
          padding: 12mm 10mm;
          box-shadow: 0 4px 20px rgba(15, 23, 42, 0.12);
        }
        .doc-header {
          text-align: center;
          border-bottom: 1.5px solid #111827;
          padding-bottom: 8px;
          margin-bottom: 10px;
        }
        .doc-header-brand {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 10px;
        }
        .doc-logo {
          width: 42px;
          height: 42px;
          object-fit: contain;
        }
        .doc-agency {
          font-size: 16px;
          font-weight: 800;
          color: #111827;
          letter-spacing: 0.04em;
        }
        .doc-subagency {
          font-size: 10.5px;
          font-weight: 500;
          color: #4b5563;
          margin-top: 1px;
        }
        .doc-title {
          margin-top: 6px;
          font-size: 12px;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: #111827;
        }
        .meta-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 4px 16px;
          border-bottom: 1px solid #d1d5db;
          padding: 4px 2px 8px;
          margin-bottom: 10px;
          font-size: 11px;
        }
        .meta-item {
          display: flex;
          gap: 6px;
          line-height: 1.4;
        }
        .meta-label {
          font-weight: 600;
          color: #4b5563;
          white-space: nowrap;
        }
        .meta-value {
          font-weight: 700;
          color: #111827;
        }
        table.monitor-table {
          width: 100%;
          border-collapse: collapse;
          font-size: 11px;
        }
        table.monitor-table thead {
          display: table-header-group;
        }
        table.monitor-table th {
          background: transparent;
          color: #111827;
          font-weight: 700;
          text-transform: uppercase;
          font-size: 9.5px;
          letter-spacing: 0.05em;
          padding: 7px 6px;
          border: 1px solid #374151;
          border-bottom: 1.5px solid #111827;
          text-align: left;
        }
        table.monitor-table td {
          border: 1px solid #9ca3af;
          padding: 8px 6px;
          vertical-align: middle;
          height: 34px;
        }
        table.monitor-table tbody tr {
          break-inside: avoid;
        }
        .col-num {
          width: 28px;
          text-align: center !important;
          font-weight: 700;
          color: #475569;
        }
        .col-head {
          width: 31%;
          font-weight: 700;
          color: #0f172a;
        }
        .col-room {
          width: 18%;
          font-weight: 600;
          color: #334155;
        }
        .col-code {
          width: 21%;
          font-family: "Consolas", "Courier New", monospace;
          font-weight: 700;
          font-size: 10.5px;
          color: #0f172a;
        }
        .col-sig {
          width: 26%;
        }
        .signatories {
          display: flex;
          justify-content: flex-end;
          margin-top: 24px;
          padding-top: 8px;
          break-inside: avoid;
        }
        .sig-box {
          width: 240px;
          font-size: 11px;
          color: #334155;
        }
        .sig-line {
          margin-top: 32px;
          border-top: 1px solid #0f172a;
          padding-top: 4px;
          font-weight: 700;
          color: #0f172a;
          text-align: center;
        }
        .sig-role {
          font-size: 10px;
          color: #64748b;
          text-align: center;
        }
        @media print {
          body {
            background: #ffffff;
          }
          .no-print {
            display: none !important;
          }
          .sheet-page {
            width: 100%;
            min-height: auto;
            margin: 0;
            padding: 0;
            box-shadow: none;
          }
        }
      </style>
    </head>
    <body>
      <div class="preview-toolbar no-print">
        <div class="preview-toolbar-info">
          Print Preview — ${escapeHtml(centerName)} (${escapeHtml(displayBarangay)} • ${escapeHtml(purok || 'All Puroks')}) • ${records.length} Household(s)
        </div>
        <div class="preview-toolbar-actions">
          <button type="button" class="preview-btn preview-btn-print" onclick="window.print()">
            Print / Save as PDF
          </button>
          <button type="button" class="preview-btn preview-btn-close" onclick="window.close()">
            Close
          </button>
        </div>
      </div>

      <div class="sheet-page">
        <div class="doc-header">
          <div class="doc-header-brand">
            <img src="${escapeHtml(logoSrc)}" alt="MSWDO Vinzons Logo" class="doc-logo" />
            <div>
              <div class="doc-agency">MSWDO VINZONS</div>
              <div class="doc-subagency">Municipal Social Welfare and Development Office</div>
            </div>
          </div>
          <div class="doc-title">Relief Distribution Sheet</div>
        </div>

        <div class="meta-grid">
          <div class="meta-item">
            <span class="meta-label">Evacuation Center:</span>
            <span class="meta-value">${escapeHtml(centerName)}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Date:</span>
            <span class="meta-value">${escapeHtml(generatedDate)}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Barangay:</span>
            <span class="meta-value">${escapeHtml(displayBarangay)}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Purok / Sitio:</span>
            <span class="meta-value">${escapeHtml(purok || 'All Puroks')}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Total Households:</span>
            <span class="meta-value">${records.length}</span>
          </div>
        </div>

        <table class="monitor-table">
          <thead>
            <tr>
              <th class="col-num">#</th>
              <th class="col-head">Head of the Family</th>
              <th class="col-room">Room</th>
              <th class="col-code">QR Stub Code</th>
              <th class="col-sig">Signature of Household Head</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <div class="signatories">
          <div class="sig-box">
            <div>Noted by:</div>
            <div class="sig-line">MSWDO Officer — Vinzons</div>
            <div class="sig-role">Signature over Printed Name</div>
          </div>
        </div>
      </div>

      ${autoPrint ? `
      <script>
        window.onload = function() {
          setTimeout(function() {
            window.print();
          }, 250);
        };
      </script>` : ''}
    </body>
    </html>
  `;
}

export function openMonitorLogWindow(options) {
  const html = buildMonitorLogHtml(options);
  return openPrintWindow(html);
}
