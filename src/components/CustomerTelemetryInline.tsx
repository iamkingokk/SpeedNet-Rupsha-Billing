import type {
  Customer,
  MikrotikSession,
  VsolOnuRecord,
} from '../types/portal';
import {
  classifyOltOnuDiagnostic,
  classifyOpticalSignal,
  formatCombinedBpsRate,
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
  const liveOnuDbm =
    tel.onuRxDbm !== undefined && tel.onuRxDbm !== null && Number.isFinite(tel.onuRxDbm)
      ? tel.onuRxDbm
      : null;
  const effectivePowerDbm = liveOnuDbm ?? manualPowerDbm;
  const signal = classifyOpticalSignal(effectivePowerDbm);
  const onuDiagnostic =
    tel.hasOltMatch && tel.onuStatus
      ? classifyOltOnuDiagnostic({
          status: tel.onuStatus,
          onuRxDbm: tel.onuRxDbm,
          powerStatus: tel.onuStatus === 'DyingGasp' ? 'DyingGasp' : undefined,
        })
      : null;

  const coreInfo = resolveCoreColorInfo(customer.fiberCoreColor);
  const effectiveDistance = tel.distanceMeters ?? tel.totalOltDistanceMeters;
  const hasDistanceData = effectiveDistance !== null || tel.tjDistanceMeters !== null;
  const hasTrafficData =
    tel.uploadBytes !== null ||
    tel.downloadBytes !== null ||
    tel.uploadRateBps !== null ||
    tel.downloadRateBps !== null;

  if (
    !tel.hasMikrotikMatch &&
    !tel.hasOltMatch &&
    !hasDistanceData &&
    effectivePowerDbm === null &&
    !coreInfo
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
        (tel.uptime || tel.downtime || tel.ipAddress || hasTrafficData) && (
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
          {hasTrafficData && (
            <span className="font-mono-num font-semibold text-sky-700 dark:text-sky-300">
              {(tel.uptime || tel.downtime || tel.ipAddress) ? ' · ' : ''}
              {`Network Speed ${totalSpeed}`}
            </span>
          )}
        </p>
      )}

      {(effectivePowerDbm !== null ||
        onuDiagnostic !== null ||
        tel.hasOltMatch ||
        coreInfo ||
        hasDistanceData ||
        tel.tjNumber) && (
        <p className="truncate sm:whitespace-normal flex flex-wrap items-center gap-x-1.5">
          {effectivePowerDbm !== null && (
            <span className={`font-mono-num font-bold ${signalColor}`}>
              {liveOnuDbm !== null ? 'ONU ' : 'Power '}
              {formatDbm(effectivePowerDbm)}
            </span>
          )}
          {onuDiagnostic &&
            (onuDiagnostic.bucket === 'loss_high_db' || onuDiagnostic.bucket === 'normal_off') && (
              <span
                className={`font-semibold ${
                  onuDiagnostic.bucket === 'loss_high_db'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {effectivePowerDbm !== null ? '· ' : ''}
                {onuDiagnostic.bucket === 'loss_high_db' ? 'LOS (High dB)' : 'User Off'}
              </span>
            )}
          {tel.hasOltMatch && tel.ponPort && (
            <span className="font-mono-num font-semibold text-teal-700 dark:text-teal-300">
              {(effectivePowerDbm !== null || onuDiagnostic) ? '· ' : ''}
              {tel.ponPort}
              {tel.onuId ? `/${tel.onuId}` : ''}
            </span>
          )}
          {effectiveDistance !== null && (
            <span className="font-mono-num font-bold text-sky-700 dark:text-sky-300">
              {(effectivePowerDbm !== null || onuDiagnostic || tel.hasOltMatch) ? '· ' : ''}
              {formatDistanceMeters(effectiveDistance)}
            </span>
          )}
          {coreInfo && (
            <span className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-300">
              {(effectivePowerDbm !== null ||
                onuDiagnostic ||
                tel.hasOltMatch ||
                effectiveDistance !== null)
                ? '· '
                : ''}
              <span
                className="inline-block h-2 w-2 rounded-full border border-slate-400/60"
                style={{ backgroundColor: coreInfo.hex }}
              />
              {coreInfo.shortLabel} ({coreInfo.name})
            </span>
          )}
          {(tel.tjNumber || tel.oltToTjMeters !== null || tel.tjDistanceMeters !== null) && (
            <span className="font-mono-num font-semibold text-indigo-700 dark:text-indigo-300">
              {(effectivePowerDbm !== null ||
                onuDiagnostic ||
                tel.hasOltMatch ||
                effectiveDistance !== null ||
                coreInfo)
                ? '· '
                : ''}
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
