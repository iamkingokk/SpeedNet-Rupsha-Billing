import {
  AlertTriangle,
  BadgeCheck,
  Bell,
  BellRing,
  FileCode2,
  GitFork,
  LayoutDashboard,
  Network,
  Router,
  UploadCloud,
  UserCog,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import type { EmployeePublic, NavSection } from '../types/portal';
import { PWAInstallButton } from './PWAInstallButton';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  employee: EmployeePublic;
  alertCount: number;
  notifBadgeCount?: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

interface NavItemDef {
  id: NavSection;
  label: string;
  bengali: string;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItemDef[] = [
  { id: 'dashboard', label: 'Dashboard', bengali: 'ড্যাশবোর্ড', icon: LayoutDashboard },
  { id: 'dueAlert', label: 'Due Alert', bengali: 'বকেয়া ও মেয়াদ এলার্ট', icon: AlertTriangle },
  { id: 'notifications', label: 'Live Alerts & Phone Push', bengali: 'লাইভ এলার্ট ও ফোন পুশ', icon: Bell },
  { id: 'paidCustomers', label: 'Paid Customers', bengali: 'পেইড গ্রাহক', icon: BadgeCheck },
  { id: 'customers', label: 'Customers', bengali: 'গ্রাহক তালিকা', icon: Users },
  { id: 'pon', label: 'PON', bengali: 'পন ও এরিয়া গ্রুপ', icon: Network },
  { id: 'networkDiagram', label: 'Network Diagram', bengali: 'ম্যানুয়াল ফাইবার টপোলজি · পাওয়ার ও কোর', icon: GitFork },
  { id: 'mikrotik', label: 'MikroTik API', bengali: 'রাউটার API ও লাইভ সেশন', icon: Router },
  { id: 'dataUpload', label: 'Data Upload', bengali: 'ডাটা আপলোড', icon: UploadCloud },
  { id: 'appsScript', label: 'Apps Script', bengali: 'গুগল শিট API', icon: FileCode2 },
  { id: 'discord', label: 'Discord', bengali: 'ডিসকর্ড ওয়েবহুক', icon: BellRing },
  { id: 'employees', label: 'Employee', bengali: 'কর্মচারী ও রোল', icon: UserCog },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  employee,
  alertCount,
  notifBadgeCount = 0,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const permittedItems = NAV_ITEMS.filter((item) => employee.permissions[item.id]);

  const navContent = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-3 px-4 py-4 border-b border-slate-200/60 dark:border-slate-700/50">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-lg shadow-emerald-600/30">
            <Wifi className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-extrabold tracking-tight text-slate-900 dark:text-white truncate">
              SpeedNet Rupsha
            </p>
            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 truncate">
              স্পিডনেট রূপসা বিলিং
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav aria-label="Main navigation" className="flex-1 overflow-y-auto px-2.5 py-3.5 space-y-1">
        {permittedItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 text-left transition-all duration-150 ${
                isActive
                  ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-lg shadow-emerald-600/25'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-white/60 dark:hover:bg-white/[0.08]'
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                <Icon
                  className={`h-4.5 w-4.5 shrink-0 ${
                    isActive ? 'text-white' : 'text-slate-500 dark:text-slate-400'
                  }`}
                />
                <span className="min-w-0">
                  <span className="block text-[13px] font-bold leading-tight truncate whitespace-nowrap">
                    {item.label}
                  </span>
                  <span
                    className={`block text-[11px] leading-tight truncate mt-0.5 ${
                      isActive ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {item.bengali}
                  </span>
                </span>
              </span>

              {item.id === 'dueAlert' && alertCount > 0 && (
                <span
                  className={`font-mono-num text-xs font-extrabold shrink-0 ${
                    isActive
                      ? 'text-white'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {alertCount}
                </span>
              )}

              {item.id === 'notifications' && notifBadgeCount > 0 && (
                <span
                  className={`font-mono-num text-[11px] font-extrabold shrink-0 rounded-full px-1.5 py-0.5 ${
                    isActive
                      ? 'bg-white/25 text-white'
                      : 'bg-rose-600 text-white'
                  }`}
                >
                  {notifBadgeCount > 99 ? '99+' : notifBadgeCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t border-slate-200/60 dark:border-slate-700/50">
        <PWAInstallButton variant="menu" />
        <div className="rounded-2xl bg-white/55 dark:bg-slate-900/50 border border-white/70 dark:border-slate-700/60 px-3.5 py-2.5 text-xs">
          <p className="font-bold text-slate-900 dark:text-white truncate">{employee.name}</p>
          <p className="font-mono-num text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
            {employee.mobile} · {employee.role}
          </p>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/55 backdrop-blur-sm lg:hidden no-print"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] lg:static lg:z-auto lg:w-64 lg:shrink-0 glass-sidebar lg:sticky lg:top-3 lg:my-3 lg:ml-3 lg:h-[calc(100vh-1.5rem)] lg:rounded-3xl h-screen transition-transform duration-200 ease-out no-print ${
          mobileOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        {navContent}
      </aside>
    </>
  );
}
