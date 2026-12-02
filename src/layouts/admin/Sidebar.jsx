import { useState } from 'react';
import { AlertCircle, LogOut, X } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import mswdoLogo from '../../assets/mswdo logo.png';
import { DEFAULT_ADMIN_NAV_SECTIONS } from './navConfig';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import { supabase } from '../../lib/supabase.js';
import './Sidebar.css';

export default function Sidebar({
  sections = DEFAULT_ADMIN_NAV_SECTIONS,
  activePath,
  onNavigate,
  mobileOpen = false,
  onCloseMobile,
  brand = {
    name: 'Vinzons.',
    subtitle: 'MSWDO OPERATIONS',
    href: '/admin/dashboard',
  },
  className = '',
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [showLogoutConfirmation, setShowLogoutConfirmation] = useState(false);
  const [popupDialog, setPopupDialog] = useState(null);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const currentPath = activePath || location.pathname || '/admin/dashboard';

  const handleLogout = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      setShowLogoutConfirmation(false);
      navigate('/admin/login');
    } catch (error) {
      setPopupDialog({
        type: 'error',
        title: 'Sign Out Failed',
        message: error.message || 'Could not sign out. Please try again.',
      });
    } finally {
      setIsSigningOut(false);
    }
  };

  const handleItemClick = (item, event) => {
    onNavigate?.(item, event);
    onCloseMobile?.();
  };

  return (
    <>
      <div
        className={`vin-sidebar-backdrop ${mobileOpen ? 'active' : ''}`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />

      <aside className={`vin-sidebar ${mobileOpen ? 'mobile-open' : ''} ${className}`}>
        <div className="vin-sidebar-header">
          <Link
            to={brand.href || '/admin/dashboard'}
            className="vin-sidebar-brand"
            onClick={(event) => handleItemClick({ path: brand.href }, event)}
          >
            <div className="vin-sidebar-logo-box">
              <img src={brand.logo || mswdoLogo} alt="MSWDO Logo" className="vin-sidebar-logo" />
            </div>
            <div className="vin-sidebar-brand-text">
              <span className="vin-brand-title">{brand.name}</span>
              <span className="vin-brand-subtitle">{brand.subtitle}</span>
            </div>
          </Link>

          {onCloseMobile && (
            <button
              type="button"
              className="vin-sidebar-close-btn"
              onClick={onCloseMobile}
              aria-label="Close navigation"
            >
              <X size={20} />
            </button>
          )}
        </div>

        <nav className="vin-sidebar-nav">
          {sections.map((section) => (
            <div key={section.id} className="vin-nav-group">
              {section.title && <div className="vin-nav-label">{section.title}</div>}
              {section.items.map((item) => {
                const IconComponent = item.icon;
                const isActive = currentPath === item.path ||
                  (item.path !== '/admin/dashboard' && currentPath.startsWith(item.path));

                return (
                  <Link
                    key={item.id}
                    to={item.path}
                    className={`vin-nav-item ${isActive ? 'active' : ''}`}
                    onClick={(event) => handleItemClick(item, event)}
                  >
                    {IconComponent && <IconComponent className="vin-nav-icon" size={19} />}
                    <span className="vin-nav-text">{item.label}</span>
                    {item.badge && <span className="vin-nav-badge">{item.badge}</span>}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="vin-sidebar-footer">
          <button
            type="button"
            className="vin-sidebar-logout-btn"
            onClick={() => setShowLogoutConfirmation(true)}
            title="Sign out of Admin Operations"
          >
            <LogOut size={16} />
            <span>Log Out</span>
          </button>
        </div>
      </aside>

      <ConfirmModal
        isOpen={showLogoutConfirmation}
        title="Sign Out"
        message="Are you sure you want to log out of MSWDO Operations?"
        confirmLabel={isSigningOut ? 'Signing Out…' : 'Log Out'}
        cancelLabel="Cancel"
        variant="warning"
        onConfirm={handleLogout}
        onCancel={() => setShowLogoutConfirmation(false)}
      />

      {popupDialog && (
        <div className="vin-dialog-overlay" onClick={() => setPopupDialog(null)}>
          <div className="vin-dialog-card" onClick={(event) => event.stopPropagation()}>
            <div className={`vin-dialog-icon-wrap ${popupDialog.type}`}>
              <AlertCircle size={32} />
            </div>
            <h3 className="vin-dialog-title">{popupDialog.title}</h3>
            <p className="vin-dialog-message">{popupDialog.message}</p>
            <button
              type="button"
              className={`vin-dialog-btn ${popupDialog.type}`}
              onClick={() => setPopupDialog(null)}
              autoFocus
            >
              OK
            </button>
          </div>
        </div>
      )}
    </>
  );
}
