import { Component, Suspense, useState, useEffect } from 'react';
import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import {
  Wifi,
  WifiOff,
  User,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { MOBILE_NAV_ITEMS } from './mobileNavConfig';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import { CenterSelectSheet } from '../../components/CenterSelectSheet.jsx';
import { useMobileCenter } from '../../context/MobileCenterContext.jsx';
import { logoutMobileSession } from '../../auth/userAuth.jsx';
import { getPendingMutationsCount, SYNC_QUEUE_EVENT } from '../../lib/offlineDb.js';
import { syncNow } from '../../lib/syncService.js';
import { hasActiveEvacuationOperation, useActiveEvent } from '../../lib/evacuationEventService.js';
import mswoLogo from '../../assets/mswdo logo.png';
import './MobileLayout.css';

class MobileSectionErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    console.error('Mobile section failed to render:', error);
  }

  render() {
    if (this.state.error) {
      return (
        <section className="vin-mobile-section-error" role="alert">
          <AlertCircle size={28} aria-hidden="true" />
          <h2>This section could not be opened</h2>
          <p>{this.state.error.message || 'An unexpected error occurred while loading this section.'}</p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload App
          </button>
        </section>
      );
    }

    return this.props.children;
  }
}

export default function MobileLayout({ children }) {
  const navigate = useNavigate();
  const { activeEvent, loading: operationLoading } = useActiveEvent();
  const hasActiveOperation = hasActiveEvacuationOperation(activeEvent);
  const [showNoActiveOperationDialog, setShowNoActiveOperationDialog] = useState(false);
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [autoSyncResult, setAutoSyncResult] = useState(null);
  const [showReconnectPrompt, setShowReconnectPrompt] = useState(false);
  const {
    centers,
    assignedCenter,
    setAssignedCenter,
    isCenterPickerOpen,
    closeCenterPicker,
  } = useMobileCenter({ loadCenters: false });

  // Dynamic Online/Offline detector
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true
  );
  const [pendingCount, setPendingCount] = useState(0);

  useEffect(() => {
    if (operationLoading) return;
    setShowNoActiveOperationDialog(!hasActiveOperation);
  }, [operationLoading, hasActiveOperation]);

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    setLogoutError('');
    try {
      await logoutMobileSession();
      setShowLogoutModal(false);
      navigate('/login', { replace: true });
    } catch (error) {
      setLogoutError(error.message || 'Could not sign out. Please try again.');
    } finally {
      setIsLoggingOut(false);
    }
  };

  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true);
      const pending = await getPendingMutationsCount();
      setPendingCount(pending);
      if (pending === 0) return;
      if (localStorage.getItem('mswdo_manual_sync') === 'false') {
        const result = await syncNow();
        if (result.status === 'success') setAutoSyncResult(result);
      } else {
        setShowReconnectPrompt(true);
      }
    };
    const handleOffline = () => setIsOnline(false);
    const updatePending = () => {
      getPendingMutationsCount().then(setPendingCount).catch(() => {});
    };
    const handleAutoSyncComplete = (event) => {
      const result = event.detail;
      if (result?.status === 'success' && ((result.flushed || 0) > 0 || (result.failures || []).length > 0)) {
        setAutoSyncResult(result);
      }
    };

    updatePending();

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(SYNC_QUEUE_EVENT, updatePending);
    window.addEventListener('vinzons-sync-state-changed', updatePending);
    window.addEventListener('vinzons-auto-sync-complete', handleAutoSyncComplete);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(SYNC_QUEUE_EVENT, updatePending);
      window.removeEventListener('vinzons-sync-state-changed', updatePending);
      window.removeEventListener('vinzons-auto-sync-complete', handleAutoSyncComplete);
    };
  }, []);

  return (
    <div className="vin-mobile-root">
      <div className="vin-mobile-shell">
        {/* Sticky Mobile Topbar */}
        <header className="vin-mobile-topbar">
          <div className="vin-mobile-brand">
            <img src={mswoLogo} alt="MSWDO Logo" className="vin-mobile-brand-logo" />
            <div className="vin-mobile-brand-text">
              <h1 className="vin-mobile-brand-title">MSWDO - Vinzons</h1>
            </div>
          </div>

          <div className="vin-mobile-topbar-actions">
            <button
              type="button"
              onClick={() => navigate('/mobile/sync-status')}
              className={`vin-mobile-status-pill ${isOnline ? 'online' : 'offline'}`}
              style={{ border: 'none', cursor: 'pointer' }}
              title="Click to view Sync Status"
            >
              {isOnline ? <Wifi size={14} /> : <WifiOff size={14} />}
              <span>
                {isOnline ? 'Online' : 'Offline'}
                {pendingCount > 0 ? ` (${pendingCount})` : ''}
              </span>
            </button>

            <button
              type="button"
              className="vin-mobile-profile-btn"
              onClick={() => navigate('/mobile/profile')}
              aria-label="Go to profile"
            >
              <User size={20} />
            </button>
          </div>
        </header>

        {/* Dynamic Page Viewport */}
        <main className="vin-mobile-content">
          {!operationLoading && !hasActiveOperation && (
            <div className="vin-mobile-operation-notice" role="status">
              <AlertCircle size={20} aria-hidden="true" />
              <div>
                <strong>No active operation</strong>
                <span>Contact your admin to start an operation. You can still view records and sync, but new evacuation activity is disabled.</span>
              </div>
            </div>
          )}
          <MobileSectionErrorBoundary>
            {children || (
              <Suspense fallback={(
                <div
                  role="status"
                  aria-live="polite"
                  style={{ minHeight: '35vh', display: 'grid', placeItems: 'center', color: '#6b21a8', fontWeight: 600 }}
                >
                  Loading section…
                </div>
              )}>
                <Outlet />
              </Suspense>
            )}
          </MobileSectionErrorBoundary>
        </main>

        {/* Bottom Navigation Bar */}
        <nav className="vin-mobile-bottom-nav">
          {MOBILE_NAV_ITEMS.map((item) => {
            const IconComponent = item.icon;
            return (
              <NavLink
                key={item.id}
                to={item.path}
                className={({ isActive }) =>
                  `vin-mobile-nav-item ${isActive ? 'active' : ''}`
                }
              >
                <IconComponent size={20} />
                <span className="vin-mobile-nav-label">{item.label}</span>
              </NavLink>
            );
          })}
        </nav>
      </div>

      {showNoActiveOperationDialog && !operationLoading && !hasActiveOperation && (
        <div
          className="vin-mob-sheet-overlay vin-mobile-operation-dialog-overlay"
          role="presentation"
        >
          <section
            className="vin-mob-sheet-content vin-mobile-operation-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="vin-no-active-operation-title"
            aria-describedby="vin-no-active-operation-message"
          >
            <div className="vin-mobile-operation-dialog-icon">
              <AlertCircle size={28} aria-hidden="true" />
            </div>
            <h2 id="vin-no-active-operation-title">No active operation</h2>
            <p id="vin-no-active-operation-message">
              An admin must start an operation before you can register households, assign rooms, record monitoring, or issue relief goods. You can still view records and sync this device.
            </p>
            <button type="button" autoFocus onClick={() => setShowNoActiveOperationDialog(false)}>
              Understood
            </button>
          </section>
        </div>
      )}

      {/* Custom Logout Confirmation Dialog */}
      {showReconnectPrompt && (
        <div className="vin-mob-sheet-overlay" style={{ zIndex: 1190, alignItems: 'center', padding: 20 }}>
          <section role="dialog" aria-modal="true" aria-labelledby="reconnect-title" className="vin-mob-sheet-content" style={{ maxWidth: 420, borderRadius: 20 }}>
            <h2 id="reconnect-title" className="vin-mob-sheet-title">You’re back online</h2>
            <p style={{ color: '#475569', lineHeight: 1.5 }}>
              There are {pendingCount} offline change(s) waiting on this device. Would you like to sync them now?
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
              <button type="button" onClick={() => setShowReconnectPrompt(false)} style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: '9px 12px', background: '#fff', color: '#475569', fontWeight: 700 }}>Not now</button>
              <button type="button" onClick={() => {
                setShowReconnectPrompt(false);
                localStorage.setItem('mswdo_manual_sync', 'false');
                syncNow().then((result) => { if (result.status === 'success') setAutoSyncResult(result); });
              }} style={{ border: '1px solid #7c3aed', borderRadius: 8, padding: '9px 12px', background: '#fff', color: '#6b21a8', fontWeight: 700 }}>Enable auto-sync</button>
              <button type="button" className="vin-mob-sheet-submit-btn" onClick={() => {
                setShowReconnectPrompt(false);
                syncNow().then((result) => { if (result.status === 'success') setAutoSyncResult(result); });
              }}>Sync now</button>
            </div>
          </section>
        </div>
      )}

      {autoSyncResult && (
        <div className="vin-mob-sheet-overlay" onClick={() => setAutoSyncResult(null)} style={{ zIndex: 1200, alignItems: 'center', padding: 20 }}>
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="auto-sync-title"
            className="vin-mob-sheet-content"
            onClick={(event) => event.stopPropagation()}
            style={{ maxWidth: 420, borderRadius: 20 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              {autoSyncResult.failures?.length
                ? <AlertCircle size={24} color="#b45309" />
                : <CheckCircle2 size={24} color="#15803d" />}
              <h2 id="auto-sync-title" className="vin-mob-sheet-title" style={{ margin: 0 }}>
                {autoSyncResult.failures?.length ? 'Sync needs attention' : 'Offline data synced'}
              </h2>
            </div>
            {autoSyncResult.failures?.length ? (
              <p style={{ color: '#475569', lineHeight: 1.5 }}>
                {autoSyncResult.flushed || 0} record(s) synced. {autoSyncResult.failures.length} record(s) need review, including {autoSyncResult.failures.filter((failure) => failure.duplicate).length} duplicate(s). Open Sync Status to see which record failed, edit its details, or remove it from the upload queue.
              </p>
            ) : (
              <p style={{ color: '#475569', lineHeight: 1.5 }}>
                {autoSyncResult.flushed} offline record(s) uploaded successfully. Your device is now up to date.
              </p>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              {autoSyncResult.failures?.length > 0 && (
                <button type="button" className="vin-mob-sheet-submit-btn" onClick={() => { setAutoSyncResult(null); navigate('/mobile/sync-status'); }}>
                  Review records
                </button>
              )}
              <button type="button" onClick={() => setAutoSyncResult(null)} style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: '9px 14px', background: '#fff', color: '#475569', fontWeight: 700 }}>
                Done
              </button>
            </div>
          </section>
        </div>
      )}

      <ConfirmModal
        isOpen={showLogoutModal}
        title="Log Out"
        message={logoutError || 'Are you sure you want to log out of your MSWDO account?'}
        confirmLabel={isLoggingOut ? 'Signing out...' : 'Log Out'}
        cancelLabel="Cancel"
        variant="warning"
        onConfirm={handleLogout}
        onCancel={() => {
          setShowLogoutModal(false);
          setLogoutError('');
        }}
      />

      {/* Global Evacuation Center Bottom Sheet Switcher */}
      {isCenterPickerOpen && (
        <CenterSelectSheet
          selected={assignedCenter}
          centersList={centers}
          onSelect={(centerName) => {
            const center = centers.find((item) => item.displayName === centerName) ||
              centers.find((item) => item.name === centerName);
            setAssignedCenter(centerName, center?.id || null);
          }}
          onClose={closeCenterPicker}
          showAllOption={false}
        />
      )}
    </div>
  );
}
