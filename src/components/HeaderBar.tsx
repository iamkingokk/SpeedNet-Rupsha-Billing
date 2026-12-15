import { LogOut, Menu, Moon, RefreshCw, Sun, Wifi } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EmployeePublic, NavSection } from '../types/portal';
import { PWAInstallButton } from './PWAInstallButton';

interface HeaderBarProps {
  activeSection: NavSection;
  employee: EmployeePublic;
  darkMode: boolean;
  refreshing: boolean;
  notificationSlot?: ReactNode;
  onToggleTheme: () => void;
  onRefresh: () => void;
  onLogout: () => void;
  onOpenMobileMenu: () => void;
}

const SECTION_META: Record<NavSection, { title: string; mobileTitle?: string; subtitle: string }> = {
  dashboard: { title: 'Dashboard', subtitle: 'সারসংক্ষেপ ও মেয়াদ সতর্কতা' },
  dueAlert: { title: 'Due Alert', subtitle: 'বকেয়া ও আসন্ন মেয়াদ' },
  notifications: { title: 'Live Alerts & Phone Push', subtitle: 'লাইভ এলার্ট ও কাস্টম মেসেজ সেটিংস' },
  accounts: { title: 'Paid Customers', subtitle: 'পেইড গ্রাহক ও ইনভয়েস' },
  paidCustomers: { title: 'Paid Customers', subtitle: 'পেইড গ্রাহক ও ইনভয়েস' },
  customers: { title: 'Customers', subtitle: 'সকল ইন্টারনেট গ্রাহক' },
  pon: { title: 'PON & Area', mobileTitle: 'PON', subtitle: 'পন ও এরিয়া গ্রুপ ব্যবস্থাপনা' },
  networkDiagram: {
    title: 'Network Diagram',
    mobileTitle: 'Diagram',
    subtitle: 'ম্যানুয়াল ফাইবার টপোলজি · পাওয়ার (dBm) · কোর কালার',
  },
  mikrotik: {
    title: 'MikroTik API',
    mobileTitle: 'MikroTik API',
    subtitle: 'Online / Offline · Uptime / Downtime · Remote IP · Upload / Download',
  },
  olt: {
    title: 'OLT Dashboard',
    mobileTitle: 'OLT',
    subtitle: 'Good dB · Weak dB · High-dB Loss · User Off · SNMP & MAC Sync',
  },
  dataUpload: { title: 'Data Upload', subtitle: '২৯ কলাম এক্সেল ও সিএসভি' },
  appsScript: { title: 'Apps Script', subtitle: 'গুগল শিট ডাটাবেজ API' },
  discord: { title: 'Discord Webhook', mobileTitle: 'Discord', subtitle: 'অটো রিমাইন্ডার ও ওয়েবহুক' },
  employees: { title: 'Employee', subtitle: 'কর্মচারী ও সেকশন পারমিশন' },
};

export function HeaderBar({
  activeSection,
  employee,
  darkMode,
  refreshing,
  notificationSlot,
  onToggleTheme,
  onRefresh,
  onLogout,
  onOpenMobileMenu,
}: HeaderBarProps) {
  const meta = SECTION_META[activeSection];

  return (
    <header className="glass-header sticky top-0 lg:top-3 z-30 lg:mx-6 lg:mt-3 lg:rounded-2xl px-3 sm:px-5 py-2.5 sm:py-3 flex items-center justify-between gap-2 no-print">
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="lg:hidden flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-600/25 active:scale-95 transition-transform"
        >
          <Wifi className="h-4.5 w-4.5" />
        </button>

        <div className="min-w-0">
          <div className="flex items-baseline gap-2 min-w-0">
            <h1 className="text-[15px] sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-white truncate leading-tight">
              {meta.mobileTitle ? (
                <>
                  <span className="sm:hidden">{meta.mobileTitle}</span>
                  <span className="hidden sm:inline">{meta.title}</span>
                </>
              ) : (
                meta.title
              )}
            </h1>
            <span className="hidden sm:inline text-xs text-slate-400 dark:text-slate-500">/</span>
            <span className="hidden sm:inline text-xs font-medium text-slate-600 dark:text-slate-300 truncate">
              {meta.subtitle}
            </span>
          </div>
          <p className="sm:hidden text-[11px] text-slate-600 dark:text-slate-300 truncate leading-tight">
            {meta.subtitle}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {notificationSlot}
        <PWAInstallButton variant="header" />

        <button
          type="button"
          onClick={onRefresh}
          aria-label="Refresh portal data"
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/80 dark:border-slate-700/80 bg-white/75 dark:bg-slate-800/75 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700 shadow-xs active:scale-95 transition-all"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/80 dark:border-slate-700/80 bg-white/75 dark:bg-slate-800/75 text-amber-600 dark:text-amber-300 hover:bg-white dark:hover:bg-slate-700 shadow-xs active:scale-95 transition-all"
        >
          {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <div className="hidden md:flex flex-col items-end pl-2 border-l border-slate-200/80 dark:border-slate-700/70">
          <span className="text-xs font-bold text-slate-900 dark:text-white leading-tight whitespace-nowrap">
            {employee.name}
          </span>
          <span className="text-[10px] font-bold tracking-wider text-emerald-700 dark:text-emerald-400 uppercase">
            {employee.role}
          </span>
        </div>

        <button
          type="button"
          onClick={onLogout}
          aria-label="Logout"
          className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/85 dark:bg-rose-950/40 px-2.5 sm:px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 active:scale-95 transition-all whitespace-nowrap shrink-0"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Logout</span>
        </button>

        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open menu drawer"
          className="hidden"
        >
          <Menu className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
