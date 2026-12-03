import { useCallback, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Menu, RefreshCw } from 'lucide-react';
import Sidebar from './Sidebar';
import EventSelector from '../../components/EventSelector.jsx';
import { AdminRefreshContext } from '../../context/AdminRefreshContext.js';
import './AdminLayout.css';

/**
 * Reusable AdminLayout with sidebar navigation and responsive topbar.
 *
 * Can be used as a router layout route (`<Route element={<AdminLayout />} />`)
 * or as a page wrapper component (`<AdminLayout>{children}</AdminLayout>`).
 *
 * @param {Object} props
 * @param {React.ReactNode} [props.children] - Page content when used as a component wrapper.
 * @param {Object} [props.sidebarProps] - Custom props forwarded to the Sidebar component.
 * @param {React.ReactNode} [props.topbarLeft] - Optional custom node on top left.
 * @param {React.ReactNode} [props.topbarRight] - Optional custom node next to the event selector.
 * @param {string} [props.className] - Additional class names.
 */
export default function AdminLayout({
  children,
  sidebarProps = {},
  topbarLeft,
  topbarRight,
  className = '',
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [hasRefreshHandler, setHasRefreshHandler] = useState(false);
  const [refreshErrorState, setRefreshErrorState] = useState({ path: '', message: '' });
  const refreshHandlerRef = useRef(null);
  const location = useLocation();
  const isSettingsPage = location.pathname.startsWith('/admin/settings');
  const refreshError = refreshErrorState.path === location.pathname
    ? refreshErrorState.message
    : '';

  const registerRefresh = useCallback((handler) => {
    refreshHandlerRef.current = handler;
    setHasRefreshHandler(true);
    return () => {
      if (refreshHandlerRef.current === handler) {
        refreshHandlerRef.current = null;
        setHasRefreshHandler(false);
      }
    };
  }, []);

  const handleRefresh = async () => {
    if (!refreshHandlerRef.current || isRefreshing) return;
    setIsRefreshing(true);
    setRefreshErrorState({ path: location.pathname, message: '' });
    try {
      await refreshHandlerRef.current();
    } catch (error) {
      console.error('Could not refresh the current admin section:', error);
      setRefreshErrorState({
        path: location.pathname,
        message: error instanceof Error ? error.message : 'Unknown error.',
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  return (
    <div className={`vin-admin-layout ${className}`}>
      {/* Reusable Side Panel */}
      <Sidebar
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        {...sidebarProps}
      />

      {/* Main Content Area */}
      <div className="vin-admin-main">
        {/* Topbar */}
        <header className="vin-admin-topbar">
          <div className="vin-admin-topbar-left">
            <button
              type="button"
              className="vin-mobile-menu-btn"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={20} />
            </button>
            {topbarLeft}
          </div>

          <div className="vin-admin-topbar-right">
            <EventSelector />
            {!isSettingsPage && (
              <div className="vin-admin-refresh-wrap">
                <button
                  type="button"
                  className="vin-admin-refresh-btn"
                  onClick={handleRefresh}
                  disabled={isRefreshing || !hasRefreshHandler}
                  aria-label="Refresh current section"
                  title={refreshError ? `Refresh failed: ${refreshError}` : 'Refresh current section'}
                >
                  <RefreshCw size={16} className={isRefreshing ? 'is-spinning' : ''} />
                  <span>{isRefreshing ? 'Refreshing' : 'Refresh'}</span>
                </button>
                {refreshError && (
                  <span className="vin-admin-refresh-error" role="alert">
                    Refresh failed: {refreshError}
                  </span>
                )}
              </div>
            )}
            {topbarRight}
          </div>
        </header>

        {/* Page Content Viewport */}
        <AdminRefreshContext.Provider value={registerRefresh}>
          <main className="vin-admin-content">
            {children || <Outlet />}
          </main>
        </AdminRefreshContext.Provider>
      </div>
    </div>
  );
}
