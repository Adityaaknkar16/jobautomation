import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { ThemeProvider } from './context/ThemeContext.jsx';
import { Layout } from './components/Layout.jsx';
import { AuthPage } from './pages/AuthPage.jsx';
import { DashboardPage } from './pages/DashboardPage.jsx';
import { TrackerPage } from './pages/TrackerPage.jsx';
import { ResumePage } from './pages/ResumePage.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';
import { SecurityPage } from './pages/SecurityPage.jsx';
import { SpendingPage } from './pages/SpendingPage.jsx';
import { TailorPage } from './pages/TailorPage.jsx';
import { OutreachPage } from './pages/OutreachPage.jsx';
import { SettingsPage } from './pages/SettingsPage.jsx';
import { DiscoveryPage } from './pages/DiscoveryPage.jsx';
import { AlertsAndInboxPage } from './pages/AlertsAndInboxPage.jsx';
import { InterviewPrepPage } from './pages/InterviewPrepPage.jsx';
import { OffersPage } from './pages/OffersPage.jsx';
import { NetworkingPage } from './pages/NetworkingPage.jsx';
import { GrowthPage } from './pages/GrowthPage.jsx';

function AppRoutes() {
  const { user, isLoading } = useAuth();
  const isPanicLink =
    window.location.pathname === '/panic' && new URLSearchParams(window.location.search).has('token');

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500 dark:bg-slate-950 dark:text-slate-400">
        Loading JobPilot...
      </div>
    );
  }

  if (isPanicLink) {
    return (
      <Routes>
        <Route path="/panic" element={<AuthPage />} />
      </Routes>
    );
  }

  if (!user) {
    return (
      <Routes>
        <Route path="*" element={<AuthPage />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/discover" element={<DiscoveryPage />} />
        <Route path="/tracker" element={<TrackerPage />} />
        <Route path="/alerts" element={<AlertsAndInboxPage />} />
        <Route path="/resume" element={<ResumePage />} />
        <Route path="/tailor" element={<TailorPage />} />
        <Route path="/outreach" element={<OutreachPage />} />
        <Route path="/networking" element={<NetworkingPage />} />
        <Route path="/interview-prep" element={<InterviewPrepPage />} />
        <Route path="/offers" element={<OffersPage />} />
        <Route path="/growth" element={<GrowthPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/spending" element={<SpendingPage />} />
        <Route path="/security" element={<SecurityPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}
