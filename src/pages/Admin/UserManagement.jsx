import { useState, useMemo } from 'react';
import {
  Plus, Shield, UserCheck, X, Edit2, Trash2, CheckCircle2, AlertCircle, ChevronDown,
  ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, KeyRound, Eye, EyeOff,
} from 'lucide-react';
import './UserManagement.css';
import { useEvacuationCenters, isCenterMatch } from '../../lib/evacuationCenters.js';
import { AdminFilterModal, AdminFilterBar } from '../../components/AdminFilterModal.jsx';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import {
  CenterSelectSheet,
  RoleSelectSheet,
  ChoiceSelectSheet,
} from '../../components/CenterSelectSheet.jsx';
import {
  useUserAccounts,
  createUserAccount,
  updateUserAccount,
  updateUserPassword,
  deleteUserAccount,
  MSWDO_ROLES,
} from '../../lib/userAccountService.js';
import { useAdminCenterFilter } from '../../hooks/useAdminCenterFilter.js';
import { useRegisterAdminRefresh } from '../../hooks/useRegisterAdminRefresh.js';
import { ADMIN_POLLING_INTERVAL_MS } from '../../lib/adminRefreshConfig.js';

const ROLES = [
  'All Roles',
  ...MSWDO_ROLES,
];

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

function getCenterSelection(selectedCenter, centers) {
  if (selectedCenter === 'All Centers (Command)') {
    return { assignedCenter: selectedCenter, assignedCenterId: null };
  }
  const center = centers.find((item) =>
    item.displayName === selectedCenter || item.name === selectedCenter
  );
  return {
    assignedCenter: selectedCenter,
    assignedCenterId: center?.id || null,
  };
}

export default function UserManagement() {
  const { centers, refetch: refreshCenters } = useEvacuationCenters({
    pollingIntervalMs: ADMIN_POLLING_INTERVAL_MS,
  });
  const { filterCenter, setFilterCenter, defaultFilterCenter } = useAdminCenterFilter(centers, { defaultAll: true });
  const {
    users,
    loading: usersLoading,
    error: usersError,
    refresh: refreshUsers,
  } = useUserAccounts(centers);
  const [filterRole, setFilterRole] = useState(ROLES[0]);
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  
  // Modals state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [deletingUser, setDeletingUser] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [isSavingUser, setIsSavingUser] = useState(false);
  const [isDeletingUser, setIsDeletingUser] = useState(false);
  const [editPassword, setEditPassword] = useState('');
  const [confirmEditPassword, setConfirmEditPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [showEditPassword, setShowEditPassword] = useState(false);
  const [showConfirmEditPassword, setShowConfirmEditPassword] = useState(false);

  // Form states
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'Social Welfare Officer II',
    assignedCenter: 'All Centers (Command)',
    assignedCenterId: null,
  });
  const [addErrors, setAddErrors] = useState({});

  const [editForm, setEditForm] = useState({
    name: '',
    email: '',
    role: 'Social Welfare Officer II',
    assignedCenter: 'All Centers (Command)',
    assignedCenterId: null,
    status: 'Active',
  });
  const [editErrors, setEditErrors] = useState({});

  // Pop up panel picker states: null | 'add' | 'edit'
  const [showRolePicker, setShowRolePicker] = useState(null);
  const [showCenterPicker, setShowCenterPicker] = useState(null);
  const [showStatusPicker, setShowStatusPicker] = useState(false);

  useRegisterAdminRefresh(async () => {
    await Promise.all([refreshCenters(), refreshUsers()]);
  });

  const validateForm = (data) => {
    const errors = {};
    if (!data.name || data.name.trim().length < 2) {
      errors.name = 'Full name is required (at least 2 characters).';
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!data.email || !emailRegex.test(data.email.trim())) {
      errors.email = 'Please enter a valid email address (e.g., name@domain.com).';
    }
    return errors;
  };

  const filtered = useMemo(() => {
    return users.filter((u) => {
      const matchRole = filterRole === 'All Roles' || u.role === filterRole;
      const matchCenter =
        filterCenter === 'All Centers' ||
        u.assignedCenter === filterCenter ||
        isCenterMatch(u.assignedCenter, filterCenter, centers);
      return matchRole && matchCenter;
    });
  }, [users, filterRole, filterCenter, centers]);

  const totalPages = Math.ceil(filtered.length / pageSize) || 1;
  const visiblePage = Math.min(currentPage, totalPages);
  const startIndex = (visiblePage - 1) * pageSize;
  const paginatedUsers = filtered.slice(startIndex, startIndex + pageSize);

  const handleAddUser = async (e) => {
    e.preventDefault();
    const errs = validateForm(form);
    if (form.password.length < 8) {
      errs.password = 'Initial password must be at least 8 characters.';
    }
    if (Object.keys(errs).length > 0) {
      setAddErrors(errs);
      return;
    }

    setIsSavingUser(true);
    try {
      const created = await createUserAccount(form, centers);
      setCurrentPage(1);
      setForm({
        name: '',
        email: '',
        password: '',
        role: 'Social Welfare Officer II',
        assignedCenter: 'All Centers (Command)',
        assignedCenterId: null,
      });
      setAddErrors({});
      setIsModalOpen(false);
      try {
        await refreshUsers();
        setDialog({
          type: 'success',
          title: 'User Registered',
          message: `${created.name} was registered successfully.`,
        });
      } catch (refreshError) {
        setDialog({
          type: 'error',
          title: 'User Registered, List Refresh Failed',
          message: `The account was created, but the list could not refresh: ${refreshError.message}`,
        });
      }
    } catch (error) {
      console.error('Could not create user account:', error);
      setDialog({ type: 'error', title: 'Registration Failed', message: error.message });
    } finally {
      setIsSavingUser(false);
    }
  };

  const handleStartEdit = (user) => {
    setEditingUser(user);
    setEditForm({
      name: user.name,
      email: user.email,
      role: user.role,
      assignedCenter: user.assignedCenter,
      assignedCenterId: user.assignedCenterId,
      status: user.status || 'Active',
    });
    setEditErrors({});
    setEditPassword('');
    setConfirmEditPassword('');
    setPasswordError('');
    setShowEditPassword(false);
    setShowConfirmEditPassword(false);
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    const errs = validateForm(editForm);
    if (Object.keys(errs).length > 0) {
      setEditErrors(errs);
      return;
    }

    const isChangingPassword = editingUser.roleType !== 'admin' && Boolean(editPassword || confirmEditPassword);
    if (isChangingPassword && editPassword.length < 8) {
      setPasswordError('Password must be at least 8 characters.');
      return;
    }
    if (isChangingPassword && editPassword !== confirmEditPassword) {
      setPasswordError('Password and confirmation do not match.');
      return;
    }

    setIsSavingUser(true);
    setPasswordError('');
    try {
      const updated = await updateUserAccount(editingUser.id, editForm, centers);
      if (isChangingPassword) {
        try {
          await updateUserPassword(editingUser.id, editPassword);
        } catch (error) {
          setPasswordError(`User details were saved, but the password could not be changed: ${error.message}`);
          return;
        }
      }
      setEditingUser(null);
      setEditPassword('');
      setConfirmEditPassword('');
      try {
        await refreshUsers();
        setDialog({
          type: 'success',
          title: 'User Updated',
          message: isChangingPassword
            ? `${updated.name}'s details and password were updated successfully.`
            : `${updated.name} was updated successfully.`,
        });
      } catch (refreshError) {
        setDialog({
          type: 'error',
          title: 'User Updated, List Refresh Failed',
          message: `The account was updated, but the list could not refresh: ${refreshError.message}`,
        });
      }
    } catch (error) {
      console.error('Could not update user account:', error);
      setDialog({ type: 'error', title: 'Update Failed', message: error.message });
    } finally {
      setIsSavingUser(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingUser || isDeletingUser) return;
    const target = deletingUser;
    setIsDeletingUser(true);
    try {
      await deleteUserAccount(target.id);
      setDeletingUser(null);
      try {
        await refreshUsers();
        setDialog({
          type: 'success',
          title: 'User Deleted',
          message: `${target.name} was deleted successfully.`,
        });
      } catch (refreshError) {
        setDialog({
          type: 'error',
          title: 'User Deleted, List Refresh Failed',
          message: `The account was deleted, but the list could not refresh: ${refreshError.message}`,
        });
      }
    } catch (error) {
      console.error('Could not delete user account:', error);
      setDialog({ type: 'error', title: 'Delete Failed', message: error.message });
    } finally {
      setIsDeletingUser(false);
    }
  };

  return (
    <div className="vin-users-page">
      {/* Header */}
      <header className="vin-users-header">
        <div className="vin-users-header-text">
          <span className="vin-users-eyebrow">ADMINISTRATION & ACCESS</span>
          <h1 className="vin-users-title">User Management</h1>
          <p className="vin-users-desc">
            Manage administrative personnel, field coordinators, relief staff, and role assignments.
          </p>
        </div>
        <button
          type="button"
          className="vin-add-user-btn"
          onClick={() => {
            setAddErrors({});
            setIsModalOpen(true);
          }}
        >
          <Plus size={18} />
          <span>Add New User</span>
        </button>
      </header>

      {/* Table Card */}
      <div className="vin-users-table-card">
        <div className="vin-users-toolbar">
          <AdminFilterBar
            hasActiveFilters={filterRole !== 'All Roles' || filterCenter !== 'All Centers'}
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
              filterRole !== 'All Roles' && {
                key: 'role',
                label: 'Role',
                value: filterRole,
                onRemove: () => {
                  setFilterRole('All Roles');
                  setCurrentPage(1);
                },
              },
            ]}
          />
        </div>

        <div
          className="vin-users-table-wrap"
          role="region"
          aria-label="User accounts"
          tabIndex={0}
        >
        <table className="vin-users-table">
          <thead>
            <tr>
              <th>USER NAME</th>
              <th>EMAIL ADDRESS</th>
              <th>ROLE</th>
              <th>ASSIGNED EVACUATION CENTER</th>
              <th>STATUS</th>
              <th style={{ textAlign: 'right' }}>ACTION</th>
            </tr>
          </thead>
          <tbody>
            {usersLoading ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
                  Loading user accounts…
                </td>
              </tr>
            ) : usersError ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '40px', color: '#b91c1c' }}>
                  <p role="alert">{usersError}</p>
                  <button
                    type="button"
                    className="vin-btn-submit"
                    onClick={() => refreshUsers().catch((error) => {
                      setDialog({ type: 'error', title: 'Could Not Load Users', message: error.message });
                    })}
                  >
                    Retry
                  </button>
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '40px', color: '#94a3b8' }}>
                  No users match the current filter criteria.
                </td>
              </tr>
            ) : (
              paginatedUsers.map((item) => (
                <tr key={item.id}>
                  <td>
                    <div className="vin-user-avatar-cell">
                      <div className="vin-user-avatar-circle">{item.initials}</div>
                      <span className="vin-user-name-text">{item.name}</span>
                    </div>
                  </td>
                  <td style={{ color: '#475569' }}>{item.email}</td>
                  <td>
                    <span className={`vin-role-badge ${item.roleType}`}>
                      {item.roleType === 'admin' ? <Shield size={13} /> : <UserCheck size={13} />}
                      {item.role}
                    </span>
                  </td>
                  <td style={{ color: '#475569' }}>{item.assignedCenter || 'All Centers (Command)'}</td>
                  <td>
                    <span className={`vin-status-tag ${item.status.toLowerCase() === 'active' ? 'active' : 'inactive'}`}>
                      {item.status}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' }}>
                      <button
                        type="button"
                        className="vin-user-row-btn edit"
                        onClick={() => handleStartEdit(item)}
                        title={item.roleType === 'admin' ? `Edit ${item.name}` : `Edit ${item.name} and change password`}
                        aria-label={item.roleType === 'admin' ? 'Edit administrator account' : 'Edit user account and password'}
                      >
                        <Edit2 size={15} />
                      </button>
                      <button
                        type="button"
                        className="vin-user-row-btn delete"
                        onClick={() => setDeletingUser(item)}
                        title={`Delete ${item.name}`}
                        aria-label="Delete user"
                      >
                        <Trash2 size={15} />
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

      {filtered.length > 0 && (
        <div className="vin-admin-pagination" style={{ flexWrap: 'wrap', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <span className="vin-pagination-info">
              Showing <strong>{(startIndex + 1).toLocaleString()}</strong>–<strong>{Math.min(startIndex + pageSize, filtered.length).toLocaleString()}</strong> of <strong>{filtered.length.toLocaleString()}</strong> users
            </span>

            <div className="vin-page-size-selector">
              <span>Rows:</span>
              <select
                className="vin-page-size-select"
                aria-label="Rows per page"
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
              disabled={visiblePage === 1}
              onClick={() => setCurrentPage(1)}
              title="First Page"
              aria-label="First page"
            >
              <ChevronsLeft size={16} />
            </button>

            <button
              type="button"
              className="vin-page-nav-icon-btn"
              disabled={visiblePage === 1}
              onClick={() => setCurrentPage(Math.max(1, visiblePage - 1))}
              title="Previous Page"
              aria-label="Previous page"
            >
              <ChevronLeft size={16} />
            </button>

            <div className="vin-page-numbers">
              {getPaginationItems(visiblePage, totalPages).map((item, index) => {
                if (item === '...') {
                  return (
                    <span key={`dots-${index}`} className="vin-page-ellipsis">
                      …
                    </span>
                  );
                }
                const pageNumber = Number(item);
                return (
                  <button
                    key={pageNumber}
                    type="button"
                    className={`vin-page-num-btn ${pageNumber === visiblePage ? 'active' : ''}`}
                    aria-current={pageNumber === visiblePage ? 'page' : undefined}
                    onClick={() => setCurrentPage(pageNumber)}
                  >
                    {pageNumber}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="vin-page-nav-icon-btn"
              disabled={visiblePage === totalPages}
              onClick={() => setCurrentPage(Math.min(totalPages, visiblePage + 1))}
              title="Next Page"
              aria-label="Next page"
            >
              <ChevronRight size={16} />
            </button>

            <button
              type="button"
              className="vin-page-nav-icon-btn"
              disabled={visiblePage === totalPages}
              onClick={() => setCurrentPage(totalPages)}
              title="Last Page"
              aria-label="Last page"
            >
              <ChevronsRight size={16} />
            </button>
          </div>
        </div>
      )}

      {/* ── ADD USER MODAL (With Form Validation) ── */}
      {isModalOpen && (
        <div className="vin-modal-overlay" onClick={() => !isSavingUser && setIsModalOpen(false)}>
          <div className="vin-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="vin-modal-head">
              <h2>Add New User</h2>
              <button
                type="button"
                className="vin-modal-close"
                onClick={() => !isSavingUser && setIsModalOpen(false)}
                disabled={isSavingUser}
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleAddUser}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '14px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Full Name *</label>
                <input
                  type="text"
                  placeholder="e.g. Maria Santos"
                  className="vin-form-input"
                  style={addErrors.name ? { borderColor: '#dc2626' } : {}}
                  value={form.name}
                  onChange={(e) => {
                    setForm({ ...form, name: e.target.value });
                    if (addErrors.name) setAddErrors({ ...addErrors, name: null });
                  }}
                />
                {addErrors.name && <span className="vin-form-error">{addErrors.name}</span>}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '14px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Email Address *</label>
                <input
                  type="email"
                  placeholder="msantos@vinzons.gov.ph"
                  className="vin-form-input"
                  style={addErrors.email ? { borderColor: '#dc2626' } : {}}
                  value={form.email}
                  onChange={(e) => {
                    setForm({ ...form, email: e.target.value });
                    if (addErrors.email) setAddErrors({ ...addErrors, email: null });
                  }}
                />
                {addErrors.email && <span className="vin-form-error">{addErrors.email}</span>}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '14px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Initial Password *</label>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  className="vin-form-input"
                  style={addErrors.password ? { borderColor: '#dc2626' } : {}}
                  value={form.password}
                  onChange={(e) => {
                    setForm({ ...form, password: e.target.value });
                    if (addErrors.password) setAddErrors({ ...addErrors, password: null });
                  }}
                />
                {addErrors.password && <span className="vin-form-error">{addErrors.password}</span>}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Role</label>
                <button
                  type="button"
                  className="vin-form-select"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    textAlign: 'left',
                    backgroundColor: '#ffffff',
                    width: '100%',
                  }}
                  onClick={() => setShowRolePicker('add')}
                >
                  <span style={{ fontWeight: 600, color: '#0f172a' }}>
                    {form.role}
                    {form.role === 'MSWD Officer' ? ' (Admin)' : form.role === 'Job Order' ? ' (Personnel)' : ''}
                  </span>
                  <ChevronDown size={16} color="#64748b" />
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '20px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Assigned Evacuation Center</label>
                <button
                  type="button"
                  className="vin-form-select"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    textAlign: 'left',
                    backgroundColor: '#ffffff',
                    width: '100%',
                  }}
                  onClick={() => setShowCenterPicker('add')}
                >
                  <span style={{ fontWeight: 600, color: '#0f172a' }}>{form.assignedCenter}</span>
                  <ChevronDown size={16} color="#64748b" />
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                <button
                  type="button"
                  className="vin-btn-cancel"
                  disabled={isSavingUser}
                  onClick={() => setIsModalOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="vin-btn-submit" disabled={isSavingUser}>
                  {isSavingUser ? 'Registering…' : 'Save User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── EDIT USER MODAL (With Form Validation) ── */}
      {editingUser && (
        <div className="vin-modal-overlay" onClick={() => !isSavingUser && setEditingUser(null)}>
          <div className="vin-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="vin-modal-head">
              <h2>Edit User Details</h2>
              <button
                type="button"
                className="vin-modal-close"
                onClick={() => !isSavingUser && setEditingUser(null)}
                disabled={isSavingUser}
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '14px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Full Name *</label>
                <input
                  type="text"
                  className="vin-form-input"
                  style={editErrors.name ? { borderColor: '#dc2626' } : {}}
                  value={editForm.name}
                  onChange={(e) => {
                    setEditForm({ ...editForm, name: e.target.value });
                    if (editErrors.name) setEditErrors({ ...editErrors, name: null });
                  }}
                />
                {editErrors.name && <span className="vin-form-error">{editErrors.name}</span>}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '14px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Email Address *</label>
                <input
                  type="email"
                  className="vin-form-input"
                  style={editErrors.email ? { borderColor: '#dc2626' } : {}}
                  value={editForm.email}
                  onChange={(e) => {
                    setEditForm({ ...editForm, email: e.target.value });
                    if (editErrors.email) setEditErrors({ ...editErrors, email: null });
                  }}
                />
                {editErrors.email && <span className="vin-form-error">{editErrors.email}</span>}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Role</label>
                <button
                  type="button"
                  className="vin-form-select"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    textAlign: 'left',
                    backgroundColor: '#ffffff',
                    width: '100%',
                  }}
                  onClick={() => setShowRolePicker('edit')}
                >
                  <span style={{ fontWeight: 600, color: '#0f172a' }}>
                    {editForm.role}
                    {editForm.role === 'MSWD Officer' ? ' (Admin)' : editForm.role === 'Job Order' ? ' (Personnel)' : ''}
                  </span>
                  <ChevronDown size={16} color="#64748b" />
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Account Status</label>
                <button
                  type="button"
                  className="vin-form-select"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    textAlign: 'left',
                    backgroundColor: '#ffffff',
                    width: '100%',
                  }}
                  onClick={() => setShowStatusPicker(true)}
                >
                  <span style={{ fontWeight: 600, color: '#0f172a' }}>
                    {editForm.status}
                  </span>
                  <ChevronDown size={16} color="#64748b" />
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '20px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>Assigned Evacuation Center</label>
                <button
                  type="button"
                  className="vin-form-select"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    textAlign: 'left',
                    backgroundColor: '#ffffff',
                    width: '100%',
                  }}
                  onClick={() => setShowCenterPicker('edit')}
                >
                  <span style={{ fontWeight: 600, color: '#0f172a' }}>{editForm.assignedCenter}</span>
                  <ChevronDown size={16} color="#64748b" />
                </button>
              </div>

              {editingUser.roleType !== 'admin' && (
                <section className="vin-user-password-section" aria-labelledby="vin-user-password-title">
                  <h3 id="vin-user-password-title"><KeyRound size={16} /> Change Password</h3>
                  <p>Set a new sign-in password for this account. The password must contain at least 8 characters.</p>
                  <label htmlFor="edit-user-password">New Password</label>
                  <div className="vin-user-password-input-wrap">
                    <input
                      id="edit-user-password"
                      type={showEditPassword ? 'text' : 'password'}
                      className="vin-form-input"
                      autoComplete="new-password"
                      value={editPassword}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.preventDefault();
                      }}
                      onChange={(event) => {
                        setEditPassword(event.target.value);
                        setPasswordError('');
                      }}
                    />
                    <button type="button" className="vin-user-password-eye" aria-label={showEditPassword ? 'Hide password' : 'Show password'} onClick={() => setShowEditPassword((show) => !show)}>
                      {showEditPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                  <label htmlFor="confirm-edit-user-password">Confirm New Password</label>
                  <div className="vin-user-password-input-wrap">
                    <input
                      id="confirm-edit-user-password"
                      type={showConfirmEditPassword ? 'text' : 'password'}
                      className="vin-form-input"
                      autoComplete="new-password"
                      value={confirmEditPassword}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.preventDefault();
                      }}
                      onChange={(event) => {
                        setConfirmEditPassword(event.target.value);
                        setPasswordError('');
                      }}
                    />
                    <button type="button" className="vin-user-password-eye" aria-label={showConfirmEditPassword ? 'Hide password confirmation' : 'Show password confirmation'} onClick={() => setShowConfirmEditPassword((show) => !show)}>
                      {showConfirmEditPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                  {passwordError && <span className="vin-form-error" role="alert">{passwordError}</span>}
                </section>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                <button
                  type="button"
                  className="vin-btn-cancel"
                  disabled={isSavingUser}
                  onClick={() => setEditingUser(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="vin-btn-submit" disabled={isSavingUser}>
                  {isSavingUser ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── DELETE USER CONFIRMATION MODAL (No native confirm popup) ── */}
      <ConfirmModal
        isOpen={Boolean(deletingUser)}
        title="Delete User"
        message={
          deletingUser
            ? `Are you sure you want to delete user "${deletingUser.name}" (${deletingUser.email})? This user will permanently lose access to the system.`
            : ''
        }
        confirmLabel={isDeletingUser ? 'Deleting…' : 'Delete User'}
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={handleConfirmDelete}
        onCancel={() => !isDeletingUser && setDeletingUser(null)}
      />

      {dialog && (
        <div className="vin-dialog-overlay" role="presentation" onClick={() => setDialog(null)}>
          <div
            className="vin-dialog-card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="user-management-dialog-title"
            aria-describedby="user-management-dialog-message"
            onClick={(event) => event.stopPropagation()}
          >
            <div className={`vin-dialog-icon-wrap ${dialog.type}`}>
              {dialog.type === 'error' ? <AlertCircle size={32} /> : <CheckCircle2 size={32} />}
            </div>
            <h3 className="vin-dialog-title" id="user-management-dialog-title">{dialog.title}</h3>
            <p className="vin-dialog-message" id="user-management-dialog-message">{dialog.message}</p>
            <button
              type="button"
              className={`vin-dialog-btn ${dialog.type}`}
              onClick={() => setDialog(null)}
              autoFocus
            >
              OK
            </button>
          </div>
        </div>
      )}

      {/* ── Mobile-Style Filter Modal (No room filter) ── */}
      {showFilterModal && (
        <AdminFilterModal
          isOpen={showFilterModal}
          title="Filter Users"
          hideRoom={true}
          statusOptions={ROLES.map((r) => ({ id: r, label: r }))}
          statusValue={filterRole}
          centerValue={filterCenter}
          defaultCenterValue={defaultFilterCenter}
          centersList={centers}
          resultCount={filtered.length}
          onApply={({ status, center }) => {
            setFilterRole(status);
            setFilterCenter(center);
            setCurrentPage(1);
          }}
          onClose={() => setShowFilterModal(false)}
        />
      )}

      {/* ── Role Select Sheet Popup Panel ── */}
      {showRolePicker && (
        <RoleSelectSheet
          selected={showRolePicker === 'add' ? form.role : editForm.role}
          onSelect={(selectedRole) => {
            if (showRolePicker === 'add') {
              setForm((prev) => ({ ...prev, role: selectedRole }));
            } else {
              setEditForm((prev) => ({ ...prev, role: selectedRole }));
            }
          }}
          onClose={() => setShowRolePicker(null)}
        />
      )}

      {/* ── Center Select Sheet Popup Panel ── */}
      {showCenterPicker && (
        <CenterSelectSheet
          selected={showCenterPicker === 'add' ? form.assignedCenter : editForm.assignedCenter}
          centersList={centers}
          allCentersLabel="All Centers (Command)"
          allCentersValue="All Centers (Command)"
          allCentersSub="Full administrative command & access across all centers"
          onSelect={(selectedCenter) => {
            if (showCenterPicker === 'add') {
              setForm((prev) => ({
                ...prev,
                ...getCenterSelection(selectedCenter, centers),
              }));
            } else {
              setEditForm((prev) => ({
                ...prev,
                ...getCenterSelection(selectedCenter, centers),
              }));
            }
          }}
          onClose={() => setShowCenterPicker(null)}
        />
      )}

      {/* ── Status Select Sheet Popup Panel ── */}
      {showStatusPicker && (
        <ChoiceSelectSheet
          selected={editForm.status}
          options={['Active', 'Inactive']}
          title="Select Account Status"
          onSelect={(selectedStatus) => {
            setEditForm((prev) => ({ ...prev, status: selectedStatus || 'Active' }));
          }}
          onClose={() => setShowStatusPicker(false)}
        />
      )}
    </div>
  );
}
