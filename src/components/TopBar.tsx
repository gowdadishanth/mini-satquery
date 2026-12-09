import {
  Check,
  LogIn,
  LogOut,
  Moon,
  PanelLeft,
  PanelRight,
  Sun,
} from 'lucide-react';
import type { ThemeMode, WorkflowStep } from '@/types/satquery';
import type { UserSession } from './LoginScreen';

interface TopBarProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  activeStep: WorkflowStep;
  completedSteps: Record<WorkflowStep, boolean>;
  onSelectStep: (step: WorkflowStep) => void;
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  userSession: UserSession | null;
  onOpenLogin: () => void;
  onSignOut: () => void;
}

const STEPS: Array<{ step: WorkflowStep; label: string }> = [
  { step: 1, label: 'Mode' },
  { step: 2, label: 'Area' },
  { step: 3, label: 'Scenes' },
  { step: 4, label: 'Question' },
  { step: 5, label: 'Results' },
];

export default function TopBar({
  theme,
  onToggleTheme,
  activeStep,
  completedSteps,
  onSelectStep,
  leftOpen,
  rightOpen,
  onToggleLeft,
  onToggleRight,
  userSession,
  onOpenLogin,
  onSignOut,
}: TopBarProps) {
  return (
    <header
      className="h-12 shrink-0 flex items-center justify-between gap-2 px-3 border-b select-none z-30"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onToggleLeft}
          aria-label={leftOpen ? 'Collapse workflow panel' : 'Expand workflow panel'}
          aria-expanded={leftOpen}
          className="h-8 w-8 rounded flex items-center justify-center border transition-colors cursor-pointer"
          style={{
            backgroundColor: leftOpen ? 'var(--accent-teal-dim)' : 'var(--bg-surface)',
            borderColor: leftOpen ? 'var(--accent-teal)' : 'var(--border-subtle)',
            color: leftOpen ? 'var(--accent-teal)' : 'var(--text-secondary)',
          }}
          title={leftOpen ? 'Hide inputs panel' : 'Show inputs panel'}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 min-w-0">
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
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
          <div className="leading-tight truncate">
            <div className="flex items-center gap-2">
              <span
                className="font-semibold text-sm tracking-tight"
                style={{ color: 'var(--text-primary)' }}
              >
                SatyaDristi
              </span>
              <span
                className="hidden xl:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                EO-VLM Workbench
              </span>
            </div>
          </div>
        </div>
      </div>

      <nav
        aria-label="Analysis workflow steps"
        className="hidden md:flex items-center gap-1 overflow-x-auto"
      >
        {STEPS.map((item, idx) => {
          const isActive = activeStep === item.step;
          const isDone = completedSteps[item.step];
          return (
            <div key={item.step} className="flex items-center">
              <button
                type="button"
                onClick={() => onSelectStep(item.step)}
                className="flex items-center gap-1.5 px-2.5 h-8 rounded text-xs font-medium transition-colors cursor-pointer border"
                style={{
                  backgroundColor: isActive ? 'var(--accent-teal-dim)' : 'transparent',
                  borderColor: isActive ? 'var(--accent-teal)' : 'transparent',
                  color: isActive
                    ? 'var(--text-primary)'
                    : isDone
                      ? 'var(--text-secondary)'
                      : 'var(--text-muted)',
                }}
                aria-current={isActive ? 'step' : undefined}
              >
                <span
                  className="w-4 h-4 rounded-full text-[10px] font-mono flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor:
                      isDone || isActive ? 'var(--accent-teal)' : 'var(--bg-surface)',
                    color: isDone || isActive ? '#0B1220' : 'var(--text-muted)',
                    border:
                      !isDone && !isActive ? '1px solid var(--border-subtle)' : 'none',
                  }}
                >
                  {isDone && !isActive ? (
                    <Check className="w-2.5 h-2.5 stroke-[2.5]" />
                  ) : (
                    item.step
                  )}
                </span>
                <span>{item.label}</span>
              </button>
              {idx < STEPS.length - 1 && (
                <span
                  className="w-3 h-px mx-0.5"
                  style={{
                    backgroundColor: isDone ? 'var(--accent-teal)' : 'var(--border-subtle)',
                  }}
                  aria-hidden="true"
                />
              )}
            </div>
          );
        })}
      </nav>

      <div className="flex items-center gap-2 shrink-0">
        {userSession ? (
          <button
            type="button"
            onClick={onSignOut}
            className="h-8 px-2.5 rounded flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            title={`Signed in as ${userSession.name} (${userSession.email}) — click to sign out`}
          >
            <span className="hidden xl:inline max-w-24 truncate">
              {userSession.name}
            </span>
            <LogOut className="w-3.5 h-3.5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenLogin}
            className="h-8 px-2.5 rounded flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            title="Sign in to SatyaDristi"
          >
            <LogIn className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Sign In</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="h-8 w-8 rounded flex items-center justify-center border transition-colors cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={onToggleRight}
          aria-label={rightOpen ? 'Collapse analysis panel' : 'Expand analysis panel'}
          aria-expanded={rightOpen}
          className="h-8 w-8 rounded flex items-center justify-center border transition-colors cursor-pointer"
          style={{
            backgroundColor: rightOpen ? 'var(--accent-teal-dim)' : 'var(--bg-surface)',
            borderColor: rightOpen ? 'var(--accent-teal)' : 'var(--border-subtle)',
            color: rightOpen ? 'var(--accent-teal)' : 'var(--text-secondary)',
          }}
          title={rightOpen ? 'Hide query & results panel' : 'Show query & results panel'}
        >
          <PanelRight className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
