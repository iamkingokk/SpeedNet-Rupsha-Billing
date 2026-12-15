import {
  AlertTriangle,
  BadgeCheck,
  BellRing,
  LayoutDashboard,
  Menu,
} from 'lucide-react';
import type { EmployeePublic, NavSection } from '../types/portal';

interface MobileBottomNavProps {
  activeSection: NavSection;
  employee: EmployeePublic;
  alertCount: number;
  notifBadgeCount?: number;
  onSelectSection: (section: NavSection) => void;
  onOpenAlerts: () => void;
  onOpenDrawer: () => void;
}

export function MobileBottomNav({
  activeSection,
  employee,
  alertCount,
  notifBadgeCount = 0,
  onSelectSection,
  onOpenAlerts,
  onOpenDrawer,
}: MobileBottomNavProps) {
  const isDrawerSection =
    activeSection === 'customers' ||
    activeSection === 'pon' ||
    activeSection === 'networkDiagram' ||
    activeSection === 'mikrotik' ||
    activeSection === 'olt' ||
    activeSection === 'dataUpload' ||
    activeSection === 'appsScript' ||
    activeSection === 'discord' ||
    activeSection === 'notifications' ||
    activeSection === 'employees';

  return (
    <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 px-3 pb-[max(0.65rem,env(safe-area-inset-bottom))] pointer-events-none no-print">
      <nav
        aria-label="Mobile app navigation"
        className="glass-bottom-nav pointer-events-auto rounded-2xl px-1.5 py-1.5 max-w-md mx-auto"
      >
        <div className="grid grid-cols-5 items-center">
          {employee.permissions.dashboard ? (
            <button
              type="button"
              onClick={() => onSelectSection('dashboard')}
              aria-current={activeSection === 'dashboard' ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl transition-all active:scale-95 ${
                activeSection === 'dashboard'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold'
                  : 'text-slate-600 dark:text-slate-400 font-medium'
              }`}
            >
              <LayoutDashboard className="h-5 w-5" />
              <span className="text-[10px] leading-tight">Home</span>
            </button>
          ) : (
            <div />
          )}

          {employee.permissions.dueAlert ? (
            <button
              type="button"
              onClick={() => onSelectSection('dueAlert')}
              aria-current={activeSection === 'dueAlert' ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl transition-all active:scale-95 ${
                activeSection === 'dueAlert'
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 font-bold'
                  : 'text-slate-600 dark:text-slate-400 font-medium'
              }`}
            >
              <div className="relative">
                <AlertTriangle className="h-5 w-5" />
                {alertCount > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white font-mono-num text-[9px] font-bold flex items-center justify-center shadow-xs">
                    {alertCount > 99 ? '99+' : alertCount}
                  </span>
                )}
              </div>
              <span className="text-[10px] leading-tight">Due Alert</span>
            </button>
          ) : (
            <div />
          )}

          {employee.permissions.paidCustomers ? (
            <button
              type="button"
              onClick={() => onSelectSection('paidCustomers')}
              aria-current={activeSection === 'paidCustomers' ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl transition-all active:scale-95 ${
                activeSection === 'paidCustomers'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold'
                  : 'text-slate-600 dark:text-slate-400 font-medium'
              }`}
            >
              <BadgeCheck className="h-5 w-5" />
              <span className="text-[10px] leading-tight">Paid</span>
            </button>
          ) : (
            <div />
          )}

          <button
            type="button"
            onClick={onOpenAlerts}
            aria-label="Open Alerts and Push Notifications"
            className="relative flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-indigo-700 dark:text-indigo-300 font-semibold transition-all active:scale-95 touch-manipulation"
          >
            <div className="relative">
              <BellRing className="h-5 w-5" />
              {notifBadgeCount > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-indigo-600 text-white font-mono-num text-[9px] font-bold flex items-center justify-center shadow-xs">
                  {notifBadgeCount > 99 ? '99+' : notifBadgeCount}
                </span>
              )}
            </div>
            <span className="text-[10px] leading-tight">
              {employee.role === 'Admin' ? 'Push' : 'Alerts'}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenDrawer}
            aria-label="More sections menu"
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl transition-all active:scale-95 ${
              isDrawerSection
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold'
                : 'text-slate-600 dark:text-slate-400 font-medium'
            }`}
          >
            <Menu className="h-5 w-5" />
            <span className="text-[10px] leading-tight">More</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
