import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  User,
} from 'lucide-react';
import { supabase } from '../../lib/supabase.js';
import {
  ADMIN_ACCOUNT_UPDATED_EVENT,
  getCurrentAdminAccount,
  updateUserAccount,
} from '../../lib/userAccountService.js';

const EMPTY_FORM = {
  fullName: '',
  email: '',
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
};

export default function AdminAccountInformationPanel() {
  const [adminAccount, setAdminAccount] = useState(null);
  const [isLoadingAdmin, setIsLoadingAdmin] = useState(true);
  const [adminAccountError, setAdminAccountError] = useState('');
  const [profileForm, setProfileForm] = useState(EMPTY_FORM);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const reloadAdminAccount = useCallback(async () => {
    setIsLoadingAdmin(true);
    setAdminAccountError('');
    try {
      const account = await getCurrentAdminAccount();
      if (!account) throw new Error('The administrator profile was not found.');
      setAdminAccount(account);
      setProfileForm((current) => ({
        ...current,
        fullName: account.name || '',
        email: account.email || '',
      }));
      return account;
    } catch (error) {
      setAdminAccountError(error.message || 'Could not load the administrator profile.');
      throw error;
    } finally {
      setIsLoadingAdmin(false);
    }
  }, []);

  useEffect(() => {
    const loadAccount = () => {
      reloadAdminAccount().catch((error) => {
        console.error('Could not load administrator profile:', error);
      });
    };

    loadAccount();
    window.addEventListener(ADMIN_ACCOUNT_UPDATED_EVENT, loadAccount);
    return () => {
      window.removeEventListener(ADMIN_ACCOUNT_UPDATED_EVENT, loadAccount);
    };
  }, [reloadAdminAccount]);

  const handleSaveProfile = async (event) => {
    event.preventDefault();
    setFeedback(null);

    if (!adminAccount) return;
    if (!profileForm.email.trim() || !profileForm.fullName.trim()) {
      setFeedback({
        type: 'error',
        message: 'Administrator name and email address are required.',
      });
      return;
    }

    if (!profileForm.currentPassword) {
      setFeedback({
        type: 'error',
        message: 'Enter your current password to verify your identity before saving.',
      });
      return;
    }

    const isChangingPassword = Boolean(profileForm.newPassword || profileForm.confirmPassword);
    if (isChangingPassword) {
      if (!profileForm.newPassword) {
        setFeedback({ type: 'error', message: 'Enter a new password.' });
        return;
      }
      if (profileForm.newPassword.length < 8) {
        setFeedback({
          type: 'error',
          message: 'New password must be at least 8 characters long.',
        });
        return;
      }
      if (profileForm.newPassword !== profileForm.confirmPassword) {
        setFeedback({
          type: 'error',
          message: 'New password and confirmation do not match.',
        });
        return;
      }
      if (profileForm.newPassword === profileForm.currentPassword) {
        setFeedback({
          type: 'error',
          message: 'New password cannot be the same as your current password.',
        });
        return;
      }
    }

    setIsSavingProfile(true);
    let savedProfile = false;
    try {
      const { error: verificationError } = await supabase.auth.signInWithPassword({
        email: adminAccount.email,
        password: profileForm.currentPassword,
      });
      if (verificationError) {
        throw new Error('The current password is incorrect. Please check and try again.');
      }

      const updatedAccount = await updateUserAccount(adminAccount.id, {
        name: profileForm.fullName.trim(),
        email: profileForm.email.trim(),
        role: adminAccount.role,
        assignedCenterId: adminAccount.assignedCenterId,
        status: adminAccount.status,
      });
      savedProfile = true;
      setAdminAccount(updatedAccount);

      if (isChangingPassword) {
        const { error: passwordError } = await supabase.auth.updateUser({
          password: profileForm.newPassword,
        });
        if (passwordError) {
          throw new Error(
            `Profile information was saved, but the password could not be updated: ${passwordError.message}`
          );
        }
      }

      setProfileForm((current) => ({
        ...current,
        fullName: updatedAccount.name || current.fullName,
        email: updatedAccount.email || current.email,
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      }));
      setFeedback({
        type: 'success',
        message: isChangingPassword
          ? 'Administrator information and password updated successfully.'
          : 'Administrator information saved successfully.',
      });
    } catch (error) {
      setFeedback({
        type: 'error',
        message: savedProfile
          ? `Profile was saved, but the password update failed: ${error.message}`
          : error.message || 'Could not update administrator information.',
      });
    } finally {
      setIsSavingProfile(false);
    }
  };

  const updateField = (field) => (event) => {
    setProfileForm((current) => ({ ...current, [field]: event.target.value }));
  };

  return (
    <section className="vin-settings-section vin-admin-account-section">
      <div className="vin-section-header">
        <ShieldCheck className="vin-section-icon" size={20} />
        <div>
          <h2 className="vin-section-title">Admin Account Information</h2>
          <p className="vin-section-subtitle">
            MSWDO Command and Operations Administrator Credentials
          </p>
        </div>
      </div>

      <div className="vin-admin-account-content">
        {adminAccount && (
          <div className="vin-admin-profile-card">
            <div className="vin-admin-profile-avatar">{adminAccount.initials || 'AD'}</div>
            <div className="vin-admin-profile-info">
              <span className="vin-admin-profile-name">{profileForm.fullName || adminAccount.name}</span>
              <span className="vin-admin-profile-role-badge">
                {adminAccount.role || 'MSWD Officer'} • System Administrator
              </span>
            </div>
          </div>
        )}

        {!adminAccount ? (
          <div
            className="vin-admin-account-load-state"
            role={isLoadingAdmin ? 'status' : 'alert'}
          >
            <p>
              {isLoadingAdmin
                ? 'Loading administrator profile…'
                : adminAccountError || 'Administrator profile is unavailable.'}
            </p>
            {!isLoadingAdmin && (
              <button
                type="button"
                className="vin-admin-btn-save-profile"
                onClick={() => reloadAdminAccount().catch((error) => {
                  console.error('Could not reload administrator profile:', error);
                })}
              >
                Retry
              </button>
            )}
          </div>
        ) : (
          <form
            onSubmit={handleSaveProfile}
            className="vin-admin-profile-body"
            autoComplete="off"
          >
            {feedback && (
              <div className={`vin-admin-account-feedback ${feedback.type}`} role="alert">
                {feedback.type === 'error'
                  ? <AlertCircle size={18} />
                  : <CheckCircle2 size={18} />}
                <span>{feedback.message}</span>
              </div>
            )}

            <div className="vin-admin-profile-group">
              <label className="vin-admin-profile-label" htmlFor="admin-email">
                Admin Email Address
              </label>
              <div className="vin-admin-profile-input-wrap">
                <Mail size={17} color="#7c3aed" />
                <input
                  id="admin-email"
                  type="email"
                  className="vin-admin-profile-input"
                  value={profileForm.email}
                  onChange={updateField('email')}
                  autoComplete="email"
                  required
                />
              </div>
            </div>

            <div className="vin-admin-profile-group">
              <label className="vin-admin-profile-label" htmlFor="admin-fullname">
                Administrator Name
              </label>
              <div className="vin-admin-profile-input-wrap">
                <User size={17} color="#7c3aed" />
                <input
                  id="admin-fullname"
                  type="text"
                  className="vin-admin-profile-input"
                  value={profileForm.fullName}
                  onChange={updateField('fullName')}
                  autoComplete="name"
                  required
                />
              </div>
            </div>

            <div className="vin-admin-profile-divider" />
            <h3 className="vin-admin-account-password-heading">
              <KeyRound size={16} />
              Change Password
            </h3>

            <div className="vin-admin-profile-group">
              <label className="vin-admin-profile-label" htmlFor="admin-current-password">
                Current Password <span className="vin-admin-account-required">*</span>
              </label>
              <div className="vin-admin-profile-input-wrap">
                <Lock size={17} color="#7c3aed" />
                <input
                  id="admin-current-password"
                  type={showCurrentPassword ? 'text' : 'password'}
                  className="vin-admin-profile-input"
                  value={profileForm.currentPassword}
                  onChange={updateField('currentPassword')}
                  placeholder="Enter current password to verify"
                  autoComplete="current-password"
                  name="current-password"
                  required
                />
                <button
                  type="button"
                  className="vin-admin-eye-toggle"
                  onClick={() => setShowCurrentPassword((visible) => !visible)}
                  aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                >
                  {showCurrentPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="vin-admin-profile-group">
              <label className="vin-admin-profile-label" htmlFor="admin-new-password">
                New Password
              </label>
              <div className="vin-admin-profile-input-wrap">
                <Lock size={17} color="#7c3aed" />
                <input
                  id="admin-new-password"
                  type={showNewPassword ? 'text' : 'password'}
                  className="vin-admin-profile-input"
                  value={profileForm.newPassword}
                  onChange={updateField('newPassword')}
                  placeholder="Enter new password (min. 8 characters)"
                  autoComplete="new-password"
                  name="new-password"
                />
                <button
                  type="button"
                  className="vin-admin-eye-toggle"
                  onClick={() => setShowNewPassword((visible) => !visible)}
                  aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                >
                  {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="vin-admin-profile-group">
              <label className="vin-admin-profile-label" htmlFor="admin-confirm-password">
                Confirm New Password
              </label>
              <div className="vin-admin-profile-input-wrap">
                <Lock size={17} color="#7c3aed" />
                <input
                  id="admin-confirm-password"
                  type={showConfirmPassword ? 'text' : 'password'}
                  className="vin-admin-profile-input"
                  value={profileForm.confirmPassword}
                  onChange={updateField('confirmPassword')}
                  placeholder="Confirm new password"
                  autoComplete="new-password"
                  name="confirm-password"
                />
                <button
                  type="button"
                  className="vin-admin-eye-toggle"
                  onClick={() => setShowConfirmPassword((visible) => !visible)}
                  aria-label={showConfirmPassword ? 'Hide password confirmation' : 'Show password confirmation'}
                >
                  {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="vin-admin-profile-footer">
              <button
                type="submit"
                className="vin-admin-btn-save-profile"
                disabled={isSavingProfile}
              >
                {isSavingProfile ? 'Saving Changes…' : 'Save Admin Information'}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
