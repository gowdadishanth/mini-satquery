import { useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Moon,
  Sun,
  User,
} from 'lucide-react';
import type { ThemeMode } from '@/types/satquery';

export interface UserSession {
  name: string;
  email: string;
  isGuest: boolean;
}

interface LoginScreenProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onAuthenticated: (session: UserSession) => void;
  onClose: () => void;
}

export default function LoginScreen({
  theme,
  onToggleTheme,
  onAuthenticated,
  onClose,
}: LoginScreenProps) {
  const [authTab, setAuthTab] = useState<'signin' | 'register'>('signin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 4) {
      setError('Password must be at least 4 characters.');
      return;
    }
    if (authTab === 'register' && fullName.trim().length < 2) {
      setError('Enter your name to create a local profile.');
      return;
    }

    const derivedName =
      authTab === 'register' && fullName.trim()
        ? fullName.trim()
        : cleanEmail.split('@')[0].replace(/[._-]+/g, ' ');

    const session: UserSession = {
      name: derivedName,
      email: cleanEmail,
      isGuest: false,
    };

    if (remember) {
      try {
        localStorage.setItem('satyadristi_user', JSON.stringify(session));
      } catch {
        // ignore storage restrictions
      }
    }
    onAuthenticated(session);
  };

  const handleGuestEnter = () => {
    const guest: UserSession = {
      name: 'Research Guest',
      email: 'guest@satyadristi.local',
      isGuest: true,
    };
    onAuthenticated(guest);
  };

  return (
    <motion.div
      key="login-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      className="fixed inset-0 z-40 flex flex-col justify-between p-4 sm:p-6 overflow-y-auto"
      style={{
        backgroundColor:
          theme === 'dark' ? 'rgba(11, 18, 32, 0.90)' : 'rgba(242, 245, 250, 0.92)',
      }}
    >
      {/* Top Utility Row */}
      <div className="flex items-center justify-between gap-2 max-w-5xl w-full mx-auto">
        <div className="flex items-center gap-2">
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="12"
              cy="12"
              r="8.5"
              stroke="var(--accent-teal)"
              strokeWidth="1.4"
              strokeOpacity="0.85"
            />
            <ellipse
              cx="12"
              cy="12"
              rx="10.5"
              ry="4.2"
              transform="rotate(-28 12 12)"
              stroke="var(--text-secondary)"
              strokeWidth="1.1"
              strokeOpacity="0.7"
            />
            <circle cx="12" cy="12" r="2.2" fill="var(--accent-teal)" />
            <circle cx="18.2" cy="7.8" r="1.4" fill="var(--accent-saffron)" />
          </svg>
          <span
            className="text-sm font-semibold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            SatyaDristi
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-2.5 rounded border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <span>Back to Map</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="h-8 w-8 rounded border flex items-center justify-center cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Center Auth Card */}
      <motion.div
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -12 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        className="w-full max-w-md mx-auto my-auto py-6"
      >
        <div
          className="rounded-lg border p-6 space-y-5 shadow-2xl"
          style={{
            backgroundColor: 'var(--bg-panel)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="space-y-1">
            <div
              className="text-[10px] font-mono uppercase tracking-widest"
              style={{ color: 'var(--accent-teal)' }}
            >
              Earth Observation Vision-Language Workbench
            </div>
            <h1
              className="text-xl font-semibold tracking-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              {authTab === 'signin' ? 'Sign in to SatyaDristi' : 'Create SatyaDristi profile'}
            </h1>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              Query Sentinel-2 optical and Sentinel-1 SAR imagery with plain-language questions.
            </p>
          </div>

          {/* Mode Toggle: Sign In / Create Account */}
          <div
            className="grid grid-cols-2 rounded border p-0.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                setAuthTab('signin');
                setError(null);
              }}
              className="h-8 rounded text-xs font-medium cursor-pointer transition-colors"
              style={{
                backgroundColor:
                  authTab === 'signin' ? 'var(--bg-panel)' : 'transparent',
                color:
                  authTab === 'signin' ? 'var(--text-primary)' : 'var(--text-muted)',
                border:
                  authTab === 'signin' ? '1px solid var(--border-subtle)' : 'none',
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthTab('register');
                setError(null);
              }}
              className="h-8 rounded text-xs font-medium cursor-pointer transition-colors"
              style={{
                backgroundColor:
                  authTab === 'register' ? 'var(--bg-panel)' : 'transparent',
                color:
                  authTab === 'register' ? 'var(--text-primary)' : 'var(--text-muted)',
                border:
                  authTab === 'register' ? '1px solid var(--border-subtle)' : 'none',
              }}
            >
              Register
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
            {authTab === 'register' && (
              <div className="space-y-1">
                <label
                  htmlFor="login-name"
                  className="text-xs font-medium block"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Full name
                </label>
                <div className="relative">
                  <User
                    className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    style={{ color: 'var(--text-muted)' }}
                  />
                  <input
                    id="login-name"
                    type="text"
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Dr. Ananya Rao"
                    className="w-full h-9 pl-9 pr-3 rounded border text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>
            )}

            <div className="space-y-1">
              <label
                htmlFor="login-email"
                className="text-xs font-medium block"
                style={{ color: 'var(--text-secondary)' }}
              >
                Email address
              </label>
              <div className="relative">
                <Mail
                  className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="researcher@institution.org"
                  className="w-full h-9 pl-9 pr-3 rounded border text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="login-password"
                className="text-xs font-medium block"
                style={{ color: 'var(--text-secondary)' }}
              >
                Password
              </label>
              <div className="relative">
                <Lock
                  className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={authTab === 'signin' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full h-9 pl-9 pr-9 rounded border text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="accent-[#3BA7A0]"
              />
              <span style={{ color: 'var(--text-secondary)' }}>
                Keep session active in this browser
              </span>
            </label>

            {error && (
              <div
                role="alert"
                className="rounded border p-2.5 flex items-start gap-2 text-xs"
                style={{
                  backgroundColor: 'var(--status-error-dim)',
                  borderColor: 'var(--status-error)',
                  color: 'var(--status-error)',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              className="w-full h-9 px-4 rounded text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--accent-teal)',
                color: '#0B1220',
              }}
            >
              <span>{authTab === 'signin' ? 'Sign In to Workbench' : 'Create Profile & Enter'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </form>

          <div className="relative flex items-center py-0.5">
            <div
              className="flex-1 h-px"
              style={{ backgroundColor: 'var(--border-subtle)' }}
            />
            <span
              className="px-2.5 text-[10px] font-mono uppercase"
              style={{ color: 'var(--text-muted)' }}
            >
              or
            </span>
            <div
              className="flex-1 h-px"
              style={{ backgroundColor: 'var(--border-subtle)' }}
            />
          </div>

          <button
            type="button"
            onClick={handleGuestEnter}
            className="w-full h-9 px-4 rounded border text-xs font-medium flex items-center justify-center gap-2 cursor-pointer transition-colors"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <span>Continue as Guest (Research Preview)</span>
          </button>
        </div>
      </motion.div>

      {/* Bottom Status Note */}
      <div
        className="text-center text-[11px] font-mono"
        style={{ color: 'var(--text-muted)' }}
      >
        SatyaDristi · Sentinel-2 Optical &amp; Sentinel-1 SAR Earth Observation Workbench
      </div>
    </motion.div>
  );
}
