import { useEffect, useState } from 'react';
import { User, Lock, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import {
  clearMobileSession,
  getMobilePostLoginRoute,
  loginMobileSession,
  verifyMobileSession,
} from '../../auth/userAuth.jsx';
import { getCurrentMobileAccount } from '../../lib/userAccountService.js';
import { supabase } from '../../lib/supabase.js';
import mswdoLogo from '../../assets/mswdo logo.png';
import './MobileLogin.css';

export default function MobileLogin() {
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [formData, setFormData] = useState({
    email: '',
    password: '',
  });

  useEffect(() => {
    let active = true;

    const redirectVerifiedSession = async () => {
      try {
        const account = await verifyMobileSession();
        if (active && account) {
          navigate(getMobilePostLoginRoute(), { replace: true });
        }
      } catch (error) {
        if (error.status === 401 || error.status === 403) {
          const { error: signOutError } = await supabase.auth.signOut();
          if (signOutError) console.error('Could not clear an ineligible mobile session:', signOutError);
          clearMobileSession();
        }
        if (active) {
          setErrorMessage(error.message || 'Could not verify this mobile account.');
        }
      } finally {
        if (active) setIsCheckingSession(false);
      }
    };

    redirectVerifiedSession();
    return () => {
      active = false;
    };
  }, [navigate]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    setIsSubmitting(true);
    let authenticated = false;

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: formData.email.trim().toLowerCase(),
        password: formData.password,
      });
      if (error) throw error;
      authenticated = true;

      const account = await getCurrentMobileAccount();
      loginMobileSession(account);
      navigate(getMobilePostLoginRoute(), { replace: true });
    } catch (error) {
      if (authenticated) {
        const { error: signOutError } = await supabase.auth.signOut();
        if (signOutError) console.error('Could not clear an ineligible mobile session:', signOutError);
        clearMobileSession();
      }
      setErrorMessage(error.message || 'Sign in failed. Check your email and password.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSwitchToAdmin = () => {
    navigate('/admin/login');
  };

  return (
    <div className="vin-mobile-login-wrapper">
      <div className="vin-mobile-login-card">
        {/* Top Header */}
        <header className="vin-mobile-login-header">
          <div className="vin-mobile-login-logo-wrap">
            <img
              src={mswdoLogo}
              alt="MSWDO Vinzons Logo"
              className="vin-mobile-login-logo"
            />
          </div>
          <p className="vin-mobile-system-subtitle">Evacuee Management System</p>
          <h1 className="vin-mobile-system-title">MSWDO - Vinzons</h1>
        </header>

        {/* Login Form */}
        <div className="vin-mobile-login-body">
          <form className="vin-mobile-login-form" onSubmit={handleSubmit}>
            {/* Email Field */}
            <div className="vin-mobile-field-group">
              <label htmlFor="email" className="vin-mobile-field-label">
                EMAIL ADDRESS
              </label>
              <div className="vin-mobile-input-wrapper">
                <span className="vin-mobile-field-icon">
                  <User size={19} />
                </span>
                <input
                  id="email"
                  name="email"
                  type="email"
                  placeholder="Enter your User Management email"
                  value={formData.email}
                  onChange={handleChange}
                  autoComplete="username"
                  className="vin-mobile-input"
                  required
                  disabled={isCheckingSession || isSubmitting}
                />
              </div>
            </div>

            {/* Password Field */}
            <div className="vin-mobile-field-group">
              <label htmlFor="password" className="vin-mobile-field-label">
                PASSWORD
              </label>
              <div className="vin-mobile-input-wrapper">
                <span className="vin-mobile-field-icon">
                  <Lock size={19} />
                </span>
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Enter password"
                  value={formData.password}
                  onChange={handleChange}
                  autoComplete="current-password"
                  className="vin-mobile-input"
                  required
                  disabled={isCheckingSession || isSubmitting}
                />
                <button
                  type="button"
                  className="vin-mobile-eye-btn"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  disabled={isCheckingSession || isSubmitting}
                >
                  {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                </button>
              </div>
            </div>

            {errorMessage && (
              <p className="vin-mobile-login-error" role="alert">
                {errorMessage}
              </p>
            )}

            {/* Sign In Button */}
            <button
              type="submit"
              className="vin-mobile-submit-btn"
              disabled={isCheckingSession || isSubmitting}
            >
              {isCheckingSession ? 'Checking session...' : isSubmitting ? 'Signing in...' : 'Sign In'}
            </button>
          </form>

          {/* Switch to Admin Link Button */}
          <div className="vin-mobile-switch-box">
            <button
              type="button"
              className="vin-mobile-switch-link"
              onClick={handleSwitchToAdmin}
            >
              <ShieldCheck size={17} />
              <span>Switch to Admin</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
