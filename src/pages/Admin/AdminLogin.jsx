import { useState } from 'react';
import { User, Lock, Eye, EyeOff, Smartphone } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import mswdoLogo from '../../assets/mswdo logo.png';
import { getCurrentAdminAccount } from '../../lib/userAccountService.js';
import { supabase } from '../../lib/supabase.js';
import './AdminLogin.css';

export default function AdminLogin() {
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    setIsSigningIn(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error) throw error;
      await getCurrentAdminAccount();
      navigate('/admin/dashboard', { replace: true });
    } catch (error) {
      await supabase.auth.signOut();
      setErrorMessage(error.message || 'Sign in failed. Verify the account and try again.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSwitchToMobile = () => {
    navigate('/login');
  };

  return (
    <div className="vin-admin-login-wrapper">
      <div className="vin-admin-login-card">
        {/* Top Header */}
        <header className="vin-admin-login-header">
          <div className="vin-admin-login-logo-wrap">
            <img
              src={mswdoLogo}
              alt="MSWDO Vinzons Logo"
              className="vin-admin-login-logo"
            />
          </div>
          <p className="vin-admin-system-subtitle">Evacuee Management System</p>
          <h1 className="vin-admin-system-title">MSWDO - Vinzons</h1>
          <span className="vin-admin-badge">Admin Portal</span>
        </header>

        {/* Login Form */}
        <div className="vin-admin-login-body">
          <form className="vin-admin-login-form" onSubmit={handleSubmit}>
            {/* Username Field */}
            <div className="vin-admin-field-group">
              <label htmlFor="admin-username" className="vin-admin-field-label">
                ADMIN EMAIL
              </label>
              <div className="vin-admin-input-wrapper">
                <span className="vin-admin-field-icon">
                  <User size={19} />
                </span>
                <input
                  id="admin-username"
                  name="email"
                  type="email"
                  placeholder="Enter administrator email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username"
                  className="vin-admin-input"
                  required
                />
              </div>
            </div>

            {/* Password Field */}
            <div className="vin-admin-field-group">
              <label htmlFor="admin-password" className="vin-admin-field-label">
                PASSWORD
              </label>
              <div className="vin-admin-input-wrapper">
                <span className="vin-admin-field-icon">
                  <Lock size={19} />
                </span>
                <input
                  id="admin-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Enter password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  className="vin-admin-input"
                  required
                />
                <button
                  type="button"
                  className="vin-admin-eye-btn"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                </button>
              </div>
            </div>

            {/* Submit Button */}
            <button type="submit" className="vin-admin-submit-btn" disabled={isSigningIn}>
              {isSigningIn ? 'Signing in…' : 'Sign In as Admin'}
            </button>
            {errorMessage && (
              <p className="vin-admin-login-error" role="alert">{errorMessage}</p>
            )}
          </form>

          {/* Switch to Mobile link */}
          <div className="vin-admin-switch-box">
            <button
              type="button"
              className="vin-admin-switch-link"
              onClick={handleSwitchToMobile}
            >
              <Smartphone size={17} />
              <span>Switch to Mobile Web Login</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
