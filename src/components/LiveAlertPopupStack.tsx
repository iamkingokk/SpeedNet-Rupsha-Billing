import {
  AlertTriangle,
  Bell,
  Clock,
  Crosshair,
  Megaphone,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { NetworkNotificationEvent } from '../utils/networkNotifications';

export interface LiveAlertPopupItem {
  id: string;
  event: NetworkNotificationEvent;
  createdAtMs: number;
  durationMs: number;
}

interface LiveAlertPopupStackProps {
  popups: LiveAlertPopupItem[];
  onDismiss: (id: string) => void;
  onDismissAll: () => void;
  onLocateCustomer?: (event: NetworkNotificationEvent) => void;
}

function LivePopupCard({
  item,
  onDismiss,
  onLocateCustomer,
}: {
  item: LiveAlertPopupItem;
  onDismiss: (id: string) => void;
  onLocateCustomer?: (event: NetworkNotificationEvent) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (hovered) return;
    const elapsed = Date.now() - item.createdAtMs;
    const remaining = Math.max(1200, item.durationMs - elapsed);
    const timer = window.setTimeout(() => {
      onDismiss(item.id);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [hovered, item.createdAtMs, item.durationMs, item.id, onDismiss]);

  const ev = item.event;
  const isStillOffline = ev.messageTemplate === 'connection_still_offline';
  const isOffline = ev.type === 'connection_down' && !isStillOffline;
  const isOnline = ev.type === 'connection_online';
  const isBroadcast = ev.type === 'admin_broadcast';

  const tone = isStillOffline
    ? {
        stripe: 'bg-amber-500',
        badge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
        iconBg: 'bg-amber-500/15 text-amber-600 dark:text-amber-300',
        border: 'border-amber-300/80 dark:border-amber-700/70',
        label: '2nd Reminder · Still Offline',
      }
    : isOffline
      ? {
          stripe: 'bg-rose-500',
          badge: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
          iconBg: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
          border: 'border-rose-300/80 dark:border-rose-700/70',
          label: 'User Offline',
        }
      : isOnline
        ? {
            stripe: 'bg-emerald-500',
            badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
            iconBg: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
            border: 'border-emerald-300/80 dark:border-emerald-700/70',
            label: 'Back Online',
          }
        : isBroadcast
          ? {
              stripe: 'bg-indigo-500',
              badge: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
              iconBg: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400',
              border: 'border-indigo-300/80 dark:border-indigo-700/70',
              label: 'Admin Notice',
            }
          : {
              stripe: 'bg-sky-500',
              badge: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
              iconBg: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
              border: 'border-sky-300/80 dark:border-sky-700/70',
              label: 'Live Alert',
            };

  const canLocate = Boolean(
    onLocateCustomer && !isBroadcast && (ev.customerId || ev.pppoeUsername || ev.customerName)
  );

  return (
    <div
      role="alert"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`pointer-events-auto relative overflow-hidden rounded-2xl border ${tone.border} bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl shadow-2xl shadow-slate-950/15 transition-all duration-300 ease-out ${
        entered ? 'translate-x-0 opacity-100' : 'translate-x-12 opacity-0'
      }`}
    >
      {/* Left status accent stripe */}
      <span className={`absolute inset-y-0 left-0 w-1.5 ${tone.stripe}`} />

      <div className="pl-4 pr-3 py-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${tone.iconBg}`}
            >
              {isStillOffline ? (
                <AlertTriangle className="h-4 w-4" />
              ) : isOffline ? (
                <WifiOff className="h-4 w-4" />
              ) : isOnline ? (
                <Wifi className="h-4 w-4" />
              ) : isBroadcast ? (
                <Megaphone className="h-4 w-4" />
              ) : (
                <Bell className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wide ${tone.badge}`}
                >
                  {tone.label}
                </span>
                {ev.downTime && (
                  <span className="inline-flex items-center gap-0.5 font-mono-num text-[10px] font-bold text-slate-500 dark:text-slate-400">
                    <Clock className="h-2.5 w-2.5" />
                    {ev.downTime}
                  </span>
                )}
              </div>
              <p className="text-xs font-extrabold text-slate-900 dark:text-white leading-snug mt-1 break-words">
                {ev.title || ev.customerName}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onDismiss(item.id)}
            aria-label="Dismiss notification"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 whitespace-pre-line break-words pl-10.5">
          {ev.body}
        </p>

        {(ev.pppoeUsername || ev.tjLabel || ev.tjCoreColor || ev.fiberCoreColor || ev.ponPort || canLocate) && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 pl-10.5 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              {ev.pppoeUsername && (
                <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-slate-700 dark:text-slate-300 truncate max-w-[140px]">
                  {ev.pppoeUsername}
                </span>
              )}
              {ev.tjLabel && (
                <span className="rounded-md bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                  {ev.tjLabel}
                </span>
              )}
              {ev.tjCoreColor && (
                <span className="rounded-md bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300">
                  TJ Core: {ev.tjCoreColor}
                </span>
              )}
              {ev.fiberCoreColor && (
                <span className="rounded-md bg-teal-500/12 px-1.5 py-0.5 text-[10px] font-bold text-teal-700 dark:text-teal-300">
                  Drop: {ev.fiberCoreColor}
                  {ev.splitterPort ? ` · P${ev.splitterPort}` : ''}
                </span>
              )}
            </div>

            {canLocate && onLocateCustomer && (
              <button
                type="button"
                onClick={() => {
                  onLocateCustomer(ev);
                  onDismiss(item.id);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1 text-[10.5px] font-extrabold text-white shadow-xs transition-colors"
              >
                <Crosshair className="h-3 w-3" />
                Locate
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function LiveAlertPopupStack({
  popups,
  onDismiss,
  onDismissAll,
  onLocateCustomer,
}: LiveAlertPopupStackProps) {
  if (popups.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed top-16 sm:top-20 right-3 sm:right-5 z-[180] w-[calc(100vw-1.5rem)] max-w-sm flex flex-col gap-2.5 pointer-events-none no-print"
    >
      {popups.length > 1 && (
        <div className="flex justify-end pointer-events-auto">
          <button
            type="button"
            onClick={onDismissAll}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 px-3 py-1 text-[10.5px] font-extrabold text-slate-600 dark:text-slate-300 hover:text-rose-600 shadow-md backdrop-blur-md transition-colors"
          >
            <X className="h-3 w-3" />
            Clear all ({popups.length})
          </button>
        </div>
      )}

      {popups.slice(0, 4).map((item) => (
        <LivePopupCard
          key={item.id}
          item={item}
          onDismiss={onDismiss}
          onLocateCustomer={onLocateCustomer}
        />
      ))}
    </div>
  );
}
