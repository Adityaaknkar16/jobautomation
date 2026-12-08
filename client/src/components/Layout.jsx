import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  Bell,
  Briefcase,
  Coins,
  Compass,
  FileText,
  GraduationCap,
  Kanban,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Moon,
  Radar,
  Scale,
  Shield,
  Sliders,
  Sparkles,
  Sun,
  User,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/discover', label: 'Job Discovery', icon: Radar },
  { to: '/tracker', label: 'Job Tracker', icon: Kanban },
  { to: '/alerts', label: 'Alerts & Inbox', icon: Bell },
  { to: '/resume', label: 'Resumes & ATS', icon: FileText },
  { to: '/tailor', label: 'Resume Tailor', icon: Sparkles },
  { to: '/outreach', label: 'Emails & Snippets', icon: Mail },
  { to: '/networking', label: 'Networking', icon: Users },
  { to: '/interview-prep', label: 'Interview Prep', icon: GraduationCap },
  { to: '/offers', label: 'Offers & Comp', icon: Scale },
  { to: '/growth', label: 'Research & Sync', icon: Compass },
  { to: '/profile', label: 'Profile & Q&A', icon: User },
  { to: '/settings', label: 'AI Keys & Rules', icon: Sliders },
  { to: '/spending', label: 'AI Spending', icon: Coins },
  { to: '/security', label: 'Security & Privacy', icon: Shield },
];

export function Layout() {
  const { user, logout, isLoggingOut } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const navLinkClass = ({ isActive }) =>
    `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
      isActive
        ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
    }`;

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div className="space-y-6">
        <div className="flex items-center justify-between px-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white shadow-sm">
              <Briefcase className="h-5 w-5" />
            </div>
            <p className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
              JobPilot
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden dark:hover:bg-slate-800"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="space-y-1">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={navLinkClass}
              onClick={() => setMobileNavOpen(false)}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      </div>

      <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
        {!user?.twoFactorEnabled && (
          <NavLink
            to="/security"
            className="block rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 hover:bg-amber-100 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200"
          >
            Enable 2FA to protect your account.
          </NavLink>
        )}

        <div className="rounded-lg bg-slate-100/80 px-3 py-2.5 dark:bg-slate-800/60">
          <p className="truncate text-xs font-semibold text-slate-800 dark:text-slate-200">
            {user?.name}
          </p>
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">{user?.email}</p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            className="btn-secondary flex-1 justify-center px-3 py-2 text-xs"
            aria-label="Toggle color theme"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="h-4 w-4 text-amber-400" />
                <span>Light</span>
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-slate-600" />
                <span>Dark</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => logout()}
            disabled={isLoggingOut}
            className="btn-secondary flex-1 justify-center px-3 py-2 text-xs text-rose-600 hover:text-rose-700 dark:text-rose-400"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </div>
  );

  const themeSwitcher = (
    <div
      className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800"
      role="group"
      aria-label="Color theme"
    >
      <button
        type="button"
        onClick={() => theme !== 'light' && toggleTheme()}
        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
          theme === 'light'
            ? 'bg-white text-slate-900 shadow-sm'
            : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
        }`}
        aria-pressed={theme === 'light'}
      >
        <Sun className="h-3.5 w-3.5 text-amber-500" />
        <span>Light</span>
      </button>
      <button
        type="button"
        onClick={() => theme !== 'dark' && toggleTheme()}
        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
          theme === 'dark'
            ? 'bg-slate-900 text-white shadow-sm'
            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
        }`}
        aria-pressed={theme === 'dark'}
      >
        <Moon className="h-3.5 w-3.5 text-brand-500 dark:text-brand-400" />
        <span>Dark</span>
      </button>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:block dark:border-slate-800 dark:bg-slate-900">
        <div className="sticky top-0 h-screen overflow-y-auto">{sidebarContent}</div>
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-sm"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 h-full w-64 overflow-y-auto border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            {sidebarContent}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-slate-200 bg-white/90 px-4 py-2.5 backdrop-blur sm:px-6 lg:px-8 dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="text-sm font-bold text-slate-900 lg:hidden dark:text-white">
              JobPilot
            </span>
          </div>
          {themeSwitcher}
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
