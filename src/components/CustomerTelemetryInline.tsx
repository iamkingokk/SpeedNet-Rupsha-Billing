import type {
  Customer,
  MikrotikSession,
  VsolOnuRecord,
} from '../types/portal';
import {
  classifyOpticalSignal,
  formatBpsRate,
  formatBytesCompact,
  formatDbm,
  formatDistanceMeters,
  getCustomerNetworkTelemetry,
  type CustomerNetworkTelemetry,
  type MikrotikSessionIndex,
} from '../utils/network';
import { resolveCoreColorInfo } from '../utils/networkTopology';

interface CustomerTelemetryInlineProps {
  customer: Customer;
  mikrotikSessions: MikrotikSession[];
  oltOnus?: VsolOnuRecord[];
  precomputedTelemetry?: CustomerNetworkTelemetry;
  sessionIndex?: MikrotikSessionIndex;
}

export function CustomerTelemetryInline({
  customer,
  mikrotikSessions,
  oltOnus = [],
  precomputedTelemetry,
  sessionIndex,
}: CustomerTelemetryInlineProps) {
  const tel =
    precomputedTelemetry ??
    getCustomerNetworkTelemetry(customer, mikrotikSessions, oltOnus, sessionIndex);
  const manualPowerDbm =
    customer.manualPowerDbm !== undefined &&
    customer.manualPowerDbm !== null &&
    Number.isFinite(customer.manualPowerDbm)
      ? customer.manualPowerDbm
      : null;
  const manualSignal = classifyOpticalSignal(manualPowerDbm);
  const coreInfo = resolveCoreColorInfo(customer.fiberCoreColor);
  const hasDistanceData =
    tel.totalOltDistanceMeters !== null || tel.tjDistanceMeters !== null;

  if (
    !tel.hasMikrotikMatch &&
    !hasDistanceData &&
    manualPowerDbm === null &&
    !coreInfo
  ) {
    return null;
  }

  const signalColor =
    manualSignal.level === 'good'
      ? 'text-emerald-700 dark:text-emerald-300'
      : manualSignal.level === 'weak'
        ? 'text-amber-700 dark:text-amber-300'
        : manualSignal.level === 'critical' || manualSignal.level === 'high'
          ? 'text-rose-600 dark:text-rose-400'
          : 'text-slate-600 dark:text-slate-400';

  const ulRate = formatBpsRate(tel.uploadRateBps);
  const dlRate = formatBpsRate(tel.downloadRateBps);

  return (
    <div className="mt-1 space-y-0.5 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
      {(tel.hasMikrotikMatch && (tel.uptime || tel.downtime || tel.ipAddress || tel.uploadBytes !== null || tel.downloadBytes !== null)) && (
        <p className="truncate sm:whitespace-normal">
          {tel.online === true && tel.uptime && (
            <span className="font-mono-num text-emerald-700/90 dark:text-emerald-300/90 font-semibold">
              {`Up ${tel.uptime}`}
            </span>
          )}
          {tel.online === false && tel.downtime && (
            <span className="font-mono-num text-rose-600/90 dark:text-rose-400/90 font-semibold">
              {`Down ${tel.downtime}`}
            </span>
          )}
          {tel.ipAddress && (
            <span className="font-mono-num font-semibold text-slate-700 dark:text-slate-300">
              {(tel.uptime || tel.downtime) ? ` · IP ${tel.ipAddress}` : `IP ${tel.ipAddress}`}
            </span>
          )}
          {(tel.uploadBytes !== null || tel.downloadBytes !== null) && (
            <span className="font-mono-num font-semibold text-sky-700 dark:text-sky-300">
              {(tel.uptime || tel.downtime || tel.ipAddress) ? ' · ' : ''}
              {`↑ ${formatBytesCompact(tel.uploadBytes)}`}
              {ulRate ? ` (${ulRate})` : ''}
              {' / '}
              {`↓ ${formatBytesCompact(tel.downloadBytes)}`}
              {dlRate ? ` (${dlRate})` : ''}
            </span>
          )}
        </p>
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
          {tel.totalOltDistanceMeters !== null && (
            <span className="font-mono-num font-bold text-sky-700 dark:text-sky-300">
              {(manualPowerDbm !== null || coreInfo) ? '· ' : ''}
              {formatDistanceMeters(tel.totalOltDistanceMeters)}
            </span>
          )}
          {(tel.tjNumber || tel.oltToTjMeters !== null || tel.tjDistanceMeters !== null) && (
            <span className="font-mono-num font-semibold text-indigo-700 dark:text-indigo-300">
              {(manualPowerDbm !== null || coreInfo || tel.totalOltDistanceMeters !== null) ? '· ' : ''}
              {[
                tel.tjNumber || 'TJ',
                tel.oltToTjMeters !== null ? `OLT→TJ ${formatDistanceMeters(tel.oltToTjMeters)}` : null,
                tel.tjDistanceMeters !== null
                  ? `+${formatDistanceMeters(tel.tjDistanceMeters)}`
                  : null,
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
