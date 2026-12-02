import { useContext, useState } from 'react';
import {
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  X,
} from 'lucide-react';
import { EventContext } from '../../context/eventContext.js';
import { downloadExcelBackup } from '../../lib/backupService.js';
import AdminAccountInformationPanel from './AdminAccountInformationPanel.jsx';
import './Settings.css';

export default function Settings() {
  const { selectedEvent } = useContext(EventContext);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [toastMessage, setToastMessage] = useState(null);
  const [toastType, setToastType] = useState('success');
  const hasActiveOperation = Boolean(
    selectedEvent?.id &&
    selectedEvent?.status === 'Active' &&
    selectedEvent.id !== 'default-active-event'
  );

  const showToast = (msg, type = 'success') => {
    setToastMessage(msg);
    setToastType(type);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleExportExcel = async () => {
    setExportingExcel(true);
    try {
      const result = await downloadExcelBackup(selectedEvent);
      showToast(
        `Downloaded ${result.operationName} masterlist: ${result.householdsCount} households across ${result.centersCount} evacuation centers.`
      );
    } catch (err) {
      console.error('Error generating current-operation masterlist:', err);
      showToast(`Export failed: ${err?.message || 'Unknown error'}`, 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  return (
    <div className="vin-settings-page">
      {/* Header */}
      <header className="vin-settings-header">
        <div className="vin-settings-header-text">
          <span className="vin-settings-eyebrow">WORKSPACE CONFIGURATION</span>
          <h1 className="vin-settings-title">Settings</h1>
          <p className="vin-settings-desc">
            Manage administrator credentials and export current-operation evacuee rosters.
          </p>
        </div>
      </header>

      {/* Toast Notification */}
      {toastMessage && (
        <div
          className="vin-toast-banner"
          style={{
            margin: '0 0 20px 0',
            backgroundColor: toastType === 'error' ? '#fef2f2' : '#f5f3ff',
            color: toastType === 'error' ? '#991b1b' : '#6b21a8',
            borderColor: toastType === 'error' ? '#fecaca' : '#ddd6fe',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {toastType === 'error' ? (
              <AlertCircle size={18} color="#dc2626" />
            ) : (
              <CheckCircle2 size={18} color="#7c3aed" />
            )}
            <span>{toastMessage}</span>
          </div>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToastMessage(null)}
            style={{
              background: 'none',
              border: 'none',
              color: toastType === 'error' ? '#991b1b' : '#6b21a8',
              cursor: 'pointer',
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      <main className="vin-settings-card">
        <AdminAccountInformationPanel />

        <section className="vin-settings-section">
          <div className="vin-section-header">
            <FileSpreadsheet className="vin-section-icon" size={20} />
            <div>
              <h2 className="vin-section-title">Current Operation Evacuee Masterlist</h2>
              <p className="vin-section-subtitle">
                Download a formatted roster for the selected active evacuation operation.
              </p>
            </div>
          </div>

          <div className="vin-backup-notice">
            <strong>Export scope</strong>
            <p>
              Only evacuees assigned to the current active operation are included. Each evacuation center
              with evacuees gets a separate worksheet, and the household head appears once per family.
            </p>
            <p>
              The workbook contains the formatted masterlist only—no raw database tables, inactive
              households, or past operations.
            </p>
            <p className="vin-backup-privacy-note">
              The file contains personal and assistance information. Store it only in approved,
              access-controlled storage.
            </p>
          </div>

          <div className="vin-backup-actions-grid single">
            <div className="vin-backup-card">
              <div className="vin-backup-card-head">
                <div className="vin-backup-card-icon excel">
                  <FileSpreadsheet size={22} />
                </div>
                <div>
                  <h3 className="vin-backup-card-title">Current Operation Excel Masterlist (.xlsx)</h3>
                  <p className="vin-backup-card-desc">
                    Color-coded column headers, household/member rows, barangay, and one worksheet per
                    evacuation center with current evacuees.
                  </p>
                </div>
              </div>
              <p className="vin-backup-operation-note" aria-live="polite">
                {hasActiveOperation
                  ? `Active operation: ${selectedEvent.event_name}`
                  : 'No active operation is selected. Start or select an active operation to export.'}
              </p>
              <button
                type="button"
                className="vin-btn-export-backup excel"
                onClick={handleExportExcel}
                disabled={exportingExcel || !hasActiveOperation}
              >
                <FileSpreadsheet size={16} />
                <span>{exportingExcel ? 'Generating Masterlist...' : 'Download Masterlist (.xlsx)'}</span>
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
