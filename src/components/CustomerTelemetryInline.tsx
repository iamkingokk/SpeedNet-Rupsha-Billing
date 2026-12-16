import { Check, Copy, ExternalLink, Eye, EyeOff, KeyRound, Settings2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Customer, MikrotikSession } from '../types/portal';
import {
  buildCustomerRouterWebLink,
  classifyOpticalSignal,
  formatCombinedBpsRate,
  formatDbm,
  formatDistanceMeters,
  getCustomerNetworkTelemetry,
  type CustomerNetworkTelemetry,
  type MikrotikSessionIndex,
} from '../utils/network';
import { resolveCoreColorInfo } from '../utils/networkTopology';

export async function copyRouterPasswordText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

interface RouterWebAccessChipsProps {
  customer: Customer;
  liveIp?: string | null;
  onEditRouter?: (customer: Customer) => void;
  showEmptySetupButton?: boolean;
}

export function RouterWebAccessChips({
  customer,
  liveIp,
  onEditRouter,
  showEmptySetupButton = false,
}: RouterWebAccessChipsProps) {
  const [showPass, setShowPass] = useState(false);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const routerLink = buildCustomerRouterWebLink({
    liveIp,
    customIp: customer.routerWebIp,
    port: customer.routerWebPort,
    protocol: customer.routerWebProtocol,
  });

  const savedPassword = customer.routerWebPassword?.trim() || '';
  const hasSavedPort =
    customer.routerWebPort !== undefined &&
    customer.routerWebPort !== null &&
    Number.isInteger(customer.routerWebPort);
  const hasAnyRouterConfig = Boolean(
    customer.routerWebIp || hasSavedPort || customer.routerWebProtocol || savedPassword
  );

  if (!routerLink && !hasSavedPort && !savedPassword) {
    if (!showEmptySetupButton || !onEditRouter) {
      return null;
    }
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onEditRouter(customer);
        }}
        title="রাউটার Login Port, HTTP/HTTPS ও Web Password যোগ করুন"
        className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-slate-900/40 px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:border-sky-400 hover:text-sky-700 dark:hover:text-sky-300 transition-colors whitespace-nowrap"
      >
        <Settings2 className="h-3 w-3 shrink-0" />
        <span>Set Port / Pass</span>
      </button>
    );
  }

  async function handleCopyPassword(e: React.MouseEvent) {
    e.stopPropagation();
    if (!savedPassword) return;
    const ok = await copyRouterPasswordText(savedPassword);
    if (ok) {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1 whitespace-nowrap">
        {routerLink ? (
          <>
            <a
              href={routerLink.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title={`রাউটার ওপেন করুন: ${routerLink.url}`}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono-num text-[11px] font-bold transition-colors ${
                routerLink.protocol === 'https'
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/20 dark:text-emerald-200'
                  : 'border-sky-500/35 bg-sky-500/10 text-sky-800 hover:bg-sky-500/20 dark:text-sky-200'
              }`}
            >
              <span
                className={`rounded px-1 text-[9px] font-extrabold uppercase tracking-tight ${
                  routerLink.protocol === 'https'
                    ? 'bg-emerald-600/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-sky-600/15 text-sky-700 dark:text-sky-300'
                }`}
              >
                {routerLink.protocol}
              </span>
              <span>{routerLink.displayAddress}</span>
              <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-75" />
            </a>

            <a
              href={routerLink.alternateUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title={`${routerLink.alternateProtocol.toUpperCase()} দিয়ে ওপেন করুন: ${routerLink.alternateUrl}`}
              className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200/90 dark:border-slate-700 bg-white/85 dark:bg-slate-900/70 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-slate-600 dark:text-slate-300 hover:border-emerald-500/50 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors"
            >
              {routerLink.alternateProtocol}
              <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-65" />
            </a>
          </>
        ) : hasSavedPort ? (
          <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 px-2 py-0.5 font-mono-num text-[10.5px] font-bold text-slate-600 dark:text-slate-300">
            {(customer.routerWebProtocol || 'http').toUpperCase()} :{customer.routerWebPort}
          </span>
        ) : null}

        {onEditRouter && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onEditRouter(customer);
            }}
            title="রাউটার Login Port, HTTP/HTTPS ও Web Password সেট বা এডিট করুন"
            className={`inline-flex items-center gap-0.5 rounded-lg border px-1.5 py-0.5 text-[10px] font-bold transition-colors ${
              hasAnyRouterConfig
                ? 'border-slate-200/90 dark:border-slate-700 bg-white/80 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400 hover:border-sky-400 hover:text-sky-700 dark:hover:text-sky-300'
                : 'border-dashed border-sky-400/70 bg-sky-500/[0.06] text-sky-700 dark:text-sky-300 hover:bg-sky-500/15'
            }`}
          >
            <Settings2 className="h-2.5 w-2.5 shrink-0" />
            {!hasAnyRouterConfig && <span>Port/Pass</span>}
          </button>
        )}
      </div>

      {savedPassword && (
        <div className="flex items-center gap-1">
          <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono-num text-[10.5px] font-bold text-amber-800 dark:text-amber-200">
            <KeyRound className="h-2.5 w-2.5 shrink-0 opacity-80" />
            <span className="max-w-[110px] truncate">
              {showPass ? savedPassword : '••••••'}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowPass((v) => !v);
              }}
              title={showPass ? 'পাসওয়ার্ড লুকান' : 'পাসওয়ার্ড দেখুন'}
              aria-label={showPass ? 'Hide router password' : 'Show router password'}
              className="p-0.5 rounded hover:bg-amber-500/20 text-amber-700 dark:text-amber-300"
            >
              {showPass ? <EyeOff className="h-2.5 w-2.5" /> : <Eye className="h-2.5 w-2.5" />}
            </button>
            <button
              type="button"
              onClick={(e) => void handleCopyPassword(e)}
              title="রাউটার ওয়েব পাসওয়ার্ড কপি করুন"
              aria-label="Copy router web password"
              className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-[9.5px] font-extrabold transition-colors ${
                copied
                  ? 'bg-emerald-600 text-white'
                  : 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-900 dark:text-amber-100'
              }`}
            >
              {copied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </span>
        </div>
      )}
    </div>
  );
}

interface CustomerTelemetryInlineProps {
  customer: Customer;
  mikrotikSessions: MikrotikSession[];
  precomputedTelemetry?: CustomerNetworkTelemetry;
  sessionIndex?: MikrotikSessionIndex;
  onEditRouter?: (customer: Customer) => void;
}

export function CustomerTelemetryInline({
  customer,
  mikrotikSessions,
  precomputedTelemetry,
  sessionIndex,
  onEditRouter,
}: CustomerTelemetryInlineProps) {
  const tel =
    precomputedTelemetry ??
    getCustomerNetworkTelemetry(customer, mikrotikSessions, sessionIndex);
  const manualPowerDbm =
    customer.manualPowerDbm !== undefined &&
    customer.manualPowerDbm !== null &&
    Number.isFinite(customer.manualPowerDbm)
      ? customer.manualPowerDbm
      : null;
  const signal = classifyOpticalSignal(manualPowerDbm);
  const coreInfo = resolveCoreColorInfo(customer.fiberCoreColor);
  const hasDistanceData = tel.tjDistanceMeters !== null && tel.tjDistanceMeters !== undefined;
  const hasTrafficData =
    tel.uploadBytes !== null ||
    tel.downloadBytes !== null ||
    tel.uploadRateBps !== null ||
    tel.downloadRateBps !== null;
  const hasRouterAccessInfo = Boolean(
    tel.ipAddress ||
      customer.routerWebIp ||
      customer.routerWebPort !== undefined ||
      customer.routerWebPassword
  );

  if (
    !tel.hasMikrotikMatch &&
    !hasDistanceData &&
    manualPowerDbm === null &&
    !coreInfo &&
    !tel.tjNumber &&
    !hasRouterAccessInfo
  ) {
    return null;
  }

  const signalColor =
    signal.level === 'good'
      ? 'text-emerald-700 dark:text-emerald-300'
      : signal.level === 'weak'
        ? 'text-amber-700 dark:text-amber-300'
        : signal.level === 'critical' || signal.level === 'high'
          ? 'text-rose-600 dark:text-rose-400'
          : 'text-slate-600 dark:text-slate-400';

  const totalSpeed = formatCombinedBpsRate(tel.uploadRateBps, tel.downloadRateBps) || '--';

  return (
    <div className="mt-1 space-y-0.5 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
      {tel.hasMikrotikMatch &&
        (tel.uptime || tel.downtime || hasTrafficData) && (
          <>
            {(tel.online === true && tel.uptime) ||
            (tel.online === false && tel.downtime) ? (
              <p
                className={`truncate font-mono-num font-semibold ${
                  tel.online === true
                    ? 'text-emerald-700/90 dark:text-emerald-300/90'
                    : 'text-rose-600/90 dark:text-rose-400/90'
                }`}
              >
                {tel.online === true ? `Up ${tel.uptime}` : `Down ${tel.downtime}`}
              </p>
            ) : null}
            {hasTrafficData && (
              <p className="truncate font-mono-num font-semibold text-sky-700 dark:text-sky-300">
                Network Speed {totalSpeed}
              </p>
            )}
          </>
        )}

      {hasRouterAccessInfo && (
        <RouterWebAccessChips
          customer={customer}
          liveIp={tel.ipAddress}
          onEditRouter={onEditRouter}
        />
      )}

      {(manualPowerDbm !== null || coreInfo || hasDistanceData || tel.tjNumber) && (
        <p className="truncate sm:whitespace-normal flex flex-wrap items-center gap-x-1.5">
          {manualPowerDbm !== null && (
            <span className={`font-mono-num font-bold ${signalColor}`}>
              Power {formatDbm(manualPowerDbm)}
            </span>
          )}
          {coreInfo && (
            <span className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-300">
              {manualPowerDbm !== null ? '· ' : ''}
              <span
                className="inline-block h-2 w-2 rounded-full border border-slate-400/60"
                style={{ backgroundColor: coreInfo.hex }}
              />
              {coreInfo.shortLabel} ({coreInfo.name})
            </span>
          )}
          {(tel.tjNumber || hasDistanceData) && (
            <span className="font-mono-num font-semibold text-indigo-700 dark:text-indigo-300">
              {manualPowerDbm !== null || coreInfo ? '· ' : ''}
              {[
                tel.tjNumber || 'TJ',
                hasDistanceData ? formatDistanceMeters(tel.tjDistanceMeters) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
        </p>
      )}
    </div>
  );
}
