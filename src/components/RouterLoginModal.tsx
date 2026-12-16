import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Router,
  Save,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Customer, RouterWebProtocol } from '../types/portal';
import {
  buildCustomerRouterWebLink,
  parseRouterWebEndpointInput,
  sanitizeRouterWebIp,
  sanitizeRouterWebPort,
} from '../utils/network';
import { copyRouterPasswordText } from './CustomerTelemetryInline';

interface RouterLoginModalProps {
  customer: Customer | null;
  liveIp?: string | null;
  isOnline?: boolean;
  onClose: () => void;
  onSave: (
    customer: Customer,
    patch: {
      routerWebIp: string | null;
      routerWebPort: number | null;
      routerWebProtocol: RouterWebProtocol | null;
      routerWebPassword: string | null;
    }
  ) => Promise<void>;
}

const PORT_PRESETS: Array<{ port: string; proto?: RouterWebProtocol }> = [
  { port: '80', proto: 'http' },
  { port: '443', proto: 'https' },
  { port: '2020' },
  { port: '8080', proto: 'http' },
  { port: '8443', proto: 'https' },
];

export function RouterLoginModal({
  customer,
  liveIp,
  isOnline = false,
  onClose,
  onSave,
}: RouterLoginModalProps) {
  const [protocol, setProtocol] = useState<RouterWebProtocol>('http');
  const [port, setPort] = useState('');
  const [password, setPassword] = useState('');
  const [customIp, setCustomIp] = useState('');
  const [showCustomIp, setShowCustomIp] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [copiedPass, setCopiedPass] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!customer) return;
    setProtocol(customer.routerWebProtocol || 'http');
    setPort(
      customer.routerWebPort !== undefined &&
        customer.routerWebPort !== null &&
        Number.isInteger(customer.routerWebPort)
        ? String(customer.routerWebPort)
        : ''
    );
    setPassword(customer.routerWebPassword || '');
    setCustomIp(customer.routerWebIp || '');
    setShowCustomIp(Boolean(customer.routerWebIp));
    setShowPassword(false);
    setCopiedPass(false);
    setSavedNotice(false);
    setError(null);
  }, [customer]);

  useEffect(() => {
    if (!customer) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [customer, onClose]);

  const routerLink = useMemo(() => {
    if (!customer) return null;
    return buildCustomerRouterWebLink({
      liveIp,
      customIp: showCustomIp ? customIp : '',
      port: sanitizeRouterWebPort(port),
      protocol,
    });
  }, [customer, customIp, liveIp, port, protocol, showCustomIp]);

  if (!customer) return null;

  const trimmedPassword = password.trim();

  async function handleCopyPassword() {
    if (!trimmedPassword) return;
    const ok = await copyRouterPasswordText(trimmedPassword);
    if (ok) {
      setCopiedPass(true);
      window.setTimeout(() => setCopiedPass(false), 1800);
    }
  }

  function handleLaunchRouter(targetUrl: string) {
    if (trimmedPassword) {
      void copyRouterPasswordText(trimmedPassword).then((ok) => {
        if (ok) {
          setCopiedPass(true);
          window.setTimeout(() => setCopiedPass(false), 2200);
        }
      });
    }
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customer) return;
    setError(null);
    setSavedNotice(false);
    setSaving(true);
    try {
      const cleanIp = showCustomIp ? sanitizeRouterWebIp(customIp) || null : null;
      const cleanPort = sanitizeRouterWebPort(port) ?? null;
      const cleanPass = password.trim().slice(0, 120) || null;
      const cleanProtocol: RouterWebProtocol | null =
        protocol === 'https' || cleanIp !== null || cleanPort !== null || cleanPass !== null
          ? protocol
          : null;

      await onSave(customer, {
        routerWebIp: cleanIp,
        routerWebPort: cleanPort,
        routerWebProtocol: cleanProtocol,
        routerWebPassword: cleanPass,
      });
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save router setup.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Router Login — ${customer.name}`}
        onClick={(e) => e.stopPropagation()}
        className="glass-panel w-full max-w-md rounded-2xl overflow-hidden shadow-2xl border border-slate-200/80 dark:border-slate-700/80"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 bg-white/60 dark:bg-slate-900/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/25">
              <Router className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0">
              <h3 className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                Login Router · {customer.name}
              </h3>
              <p className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 truncate">
                #{customer.custId}
                {customer.pppoeUsername ? ` · ${customer.pppoeUsername}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close router login"
            className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Auto MikroTik IP & One-Click Launch Box */}
          <div className="rounded-xl border border-sky-500/25 bg-sky-500/[0.05] dark:bg-sky-950/25 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                {liveIp ? (
                  <Wifi className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5 text-rose-500" />
                )}
                MikroTik Auto IP
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-num text-[11px] font-bold ${
                  liveIp
                    ? isOnline
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-slate-200/80 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                }`}
              >
                {liveIp || 'Offline / No IP'}
              </span>
            </div>

            {routerLink ? (
              <div className="space-y-2">
                <div className="rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-white/85 dark:bg-slate-900/70 px-3 py-2 flex items-center justify-between gap-2">
                  <span className="font-mono-num text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">
                    {routerLink.url}
                  </span>
                  <span className="text-[10px] font-bold uppercase text-slate-400 shrink-0">
                    {routerLink.source === 'custom' ? 'Custom' : 'Auto'}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleLaunchRouter(routerLink.url)}
                    className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-extrabold text-white shadow-sm transition-colors ${
                      routerLink.protocol === 'https'
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-sky-600 hover:bg-sky-700'
                    }`}
                  >
                    <Router className="h-3.5 w-3.5" />
                    <span>Open Router ({routerLink.protocol.toUpperCase()})</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => handleLaunchRouter(routerLink.alternateUrl)}
                    title={`Open via ${routerLink.alternateProtocol.toUpperCase()}: ${routerLink.alternateUrl}`}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/90 dark:bg-slate-900 px-3 py-2.5 text-xs font-extrabold uppercase text-slate-700 dark:text-slate-200 hover:border-emerald-500 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors shrink-0"
                  >
                    {routerLink.alternateProtocol}
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                কাস্টমার অনলাইন হলে MikroTik থেকে IP অটো চলে আসবে। নিচে Port ও Password সেটআপ করে সেভ করে রাখুন।
              </p>
            )}

            {trimmedPassword && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                <span className="inline-flex items-center gap-1.5 font-mono-num text-xs font-bold text-amber-900 dark:text-amber-200 truncate">
                  <KeyRound className="h-3.5 w-3.5 shrink-0" />
                  <span>{showPassword ? trimmedPassword : '••••••••'}</span>
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="rounded-lg p-1 text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                  >
                    {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyPassword()}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-extrabold transition-colors ${
                      copiedPass
                        ? 'bg-emerald-600 text-white'
                        : 'bg-amber-500/25 hover:bg-amber-500/35 text-amber-900 dark:text-amber-100'
                    }`}
                  >
                    {copiedPass ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedPass ? 'Copied!' : 'Copy Pass'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Setup Form (Saved per Customer) */}
          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Protocol
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['http', 'https'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setProtocol(p)}
                      className={`rounded-xl border py-2 text-xs font-extrabold uppercase transition-colors ${
                        protocol === p
                          ? p === 'https'
                            ? 'border-emerald-500 bg-emerald-600 text-white shadow-xs'
                            : 'border-sky-500 bg-sky-600 text-white shadow-xs'
                          : 'border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/60 text-slate-700 dark:text-slate-300 hover:border-sky-400'
                      }`}
                    >
                      {p}://
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  htmlFor="router-modal-port"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Login Port
                </label>
                <input
                  id="router-modal-port"
                  type="text"
                  inputMode="numeric"
                  value={port}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw.includes('://') || raw.includes('.')) {
                      const parsed = parseRouterWebEndpointInput(raw);
                      if (parsed.protocol) setProtocol(parsed.protocol);
                      if (parsed.port !== undefined) setPort(String(parsed.port));
                      if (parsed.ip && parsed.ip !== liveIp) {
                        setCustomIp(parsed.ip);
                        setShowCustomIp(true);
                      }
                      return;
                    }
                    setPort(raw.replace(/[^\d]/g, '').slice(0, 5));
                  }}
                  placeholder="e.g. 2020"
                  className="glass-input w-full rounded-xl px-3 py-2 text-sm font-mono-num"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Quick Port:
              </span>
              {PORT_PRESETS.map((preset) => (
                <button
                  key={preset.port}
                  type="button"
                  onClick={() => {
                    setPort(preset.port);
                    if (preset.proto) setProtocol(preset.proto);
                  }}
                  className={`rounded-lg border px-2 py-0.5 font-mono-num text-[11px] font-bold transition-colors ${
                    port === preset.port
                      ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                      : 'border-slate-300/80 dark:border-slate-700 bg-white/70 dark:bg-slate-900/50 text-slate-600 dark:text-slate-300 hover:border-sky-400'
                  }`}
                >
                  :{preset.port}
                </button>
              ))}
              {port && (
                <button
                  type="button"
                  onClick={() => setPort('')}
                  className="rounded-lg border border-slate-300/80 dark:border-slate-700 px-2 py-0.5 text-[11px] font-bold text-slate-500 hover:text-rose-600"
                >
                  Clear
                </button>
              )}
            </div>

            <div>
              <label
                htmlFor="router-modal-password"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
              >
                Router Web Password
              </label>
              <div className="relative">
                <input
                  id="router-modal-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="e.g. S1234567"
                  autoComplete="off"
                  className="glass-input w-full rounded-xl pl-3 pr-9 py-2 text-sm font-mono-num"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              {!showCustomIp ? (
                <button
                  type="button"
                  onClick={() => setShowCustomIp(true)}
                  className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-300 underline-offset-2 hover:underline"
                >
                  + Optional Static IP override (ডিফল্ট: MikroTik Auto IP)
                </button>
              ) : (
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="router-modal-custom-ip"
                      className="block text-[11px] font-bold text-slate-600 dark:text-slate-300"
                    >
                      Static IP Override (খালি রাখলে MikroTik Auto IP)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setCustomIp('');
                        setShowCustomIp(false);
                      }}
                      className="text-[10.5px] font-bold text-slate-400 hover:text-rose-600"
                    >
                      Use Auto IP
                    </button>
                  </div>
                  <input
                    id="router-modal-custom-ip"
                    type="text"
                    value={customIp}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw.includes('://') || /:\d{1,5}\/?$/.test(raw.trim())) {
                        const parsed = parseRouterWebEndpointInput(raw);
                        if (parsed.protocol) setProtocol(parsed.protocol);
                        if (parsed.port !== undefined) setPort(String(parsed.port));
                        if (parsed.ip) {
                          setCustomIp(parsed.ip);
                          return;
                        }
                      }
                      setCustomIp(raw);
                    }}
                    placeholder={liveIp ? `Auto: ${liveIp}` : 'e.g. 172.19.112.194'}
                    className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-mono-num"
                  />
                </div>
              )}
            </div>

            {error && (
              <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                {error}
              </p>
            )}
            {savedNotice && (
              <p className="text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                <Check className="h-3.5 w-3.5" />
                Router setup saved!
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2 text-xs font-bold text-white shadow-xs"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? 'Saving...' : 'Save Setup'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
