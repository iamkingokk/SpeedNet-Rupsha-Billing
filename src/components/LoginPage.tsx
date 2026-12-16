import {
  CheckCircle2,
  Cloud,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Moon,
  Phone,
  ShieldCheck,
  Sun,
  User,
  Wifi,
} from 'lucide-react';
import { useState } from 'react';
import { api, setAuthToken } from '../api/client';
import type { EmployeePublic } from '../types/portal';
import { fromBengaliDigits, normalizeBdMobile } from '../utils/billing';
import { isAndroidLocalApp, isElectronDesktopApp } from '../utils/serverEndpoint';
import { PWAInstallButton } from './PWAInstallButton';

interface LoginPageProps {
  needsSetup: boolean;
  sheetsWarning?: string | null;
  darkMode: boolean;
  onToggleTheme: () => void;
  onAuthSuccess: (employee: EmployeePublic) => void;
  onOnlineDbConnected?: () => Promise<void> | void;
}

export function LoginPage({
  needsSetup,
  sheetsWarning,
  darkMode,
  onToggleTheme,
  onAuthSuccess,
  onOnlineDbConnected,
}: LoginPageProps) {
  const isLocalRuntime = isElectronDesktopApp() || isAndroidLocalApp();

  // On fresh unclaimed installs, default to connecting an existing Online Google Sheet first
  const [setupMode, setSetupMode] = useState<'connect' | 'create'>('connect');

  // Online DB connect fields
  const [appsScriptUrl, setAppsScriptUrl] = useState('');
  const [neonDatabaseUrl, setNeonDatabaseUrl] = useState('');
  const [connectingDb, setConnectingDb] = useState(false);
  const [connectSuccess, setConnectSuccess] = useState<string | null>(null);

  // Admin setup / Staff login fields
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConnectOnlineDb(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setConnectSuccess(null);
    const trimmedUrl = appsScriptUrl.trim();
    if (!trimmedUrl) {
      setError('আপনার Google Apps Script Web App (/exec) URL দিন।');
      return;
    }
    setConnectingDb(true);
    try {
      const res = await api.connectOnlineDatabase({
        appsScriptUrl: trimmedUrl,
        neonDatabaseUrl: neonDatabaseUrl.trim() || undefined,
      });
      setConnectSuccess(res.message);
      await onOnlineDbConnected?.();
      if (res.needsSetup) {
        setSetupMode('create');
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'অনলাইন Google Sheet কানেক্ট করা যায়নি। URL যাচাই করে আবার চেষ্টা করুন।'
      );
    } finally {
      setConnectingDb(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const cleanedMobile = normalizeBdMobile(mobile);
    const cleanedPin = fromBengaliDigits(pin).trim();

    if (cleanedMobile.length < 10) {
      setError('সঠিক ১১ সংখ্যার মোবাইল নম্বর দিন।');
      return;
    }
    if (needsSetup && cleanedPin.length < 4) {
      setError('কমপক্ষে ৪ সংখ্যার পিন (PIN) সেট করুন।');
      return;
    }
    if (!cleanedPin) {
      setError('আপনার কর্মচারী পিন (PIN) দিন।');
      return;
    }

    setSubmitting(true);
    try {
      const result = needsSetup
        ? await api.setupAdmin({ name: name.trim(), mobile: cleanedMobile, pin: cleanedPin })
        : await api.login({ mobile: cleanedMobile, pin: cleanedPin });

      setAuthToken(result.token);
      onAuthSuccess(result.employee);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'লগইন সফল হয়নি। মোবাইল নম্বর ও পিন যাচাই করুন।');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="portal-canvas min-h-screen flex flex-col justify-between p-4 sm:p-6">
      <div className="flex items-center justify-between max-w-5xl w-full mx-auto">
        <div className="flex items-center gap-2.5">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-lg shadow-emerald-600/30">
            <Wifi className="h-5 w-5" />
          </div>
          <div>
            <span className="text-base font-extrabold tracking-tight text-slate-900 dark:text-white block leading-tight">
              SpeedNet Rupsha
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              স্পিডনেট রূপসা বিলিং পোর্টাল
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <PWAInstallButton variant="login" />
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            className="glass-panel flex h-10 w-10 items-center justify-center rounded-xl text-slate-700 dark:text-amber-300 hover:scale-[1.03] transition-transform"
          >
            {darkMode ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
        </div>
      </div>

      <main className="flex-1 flex items-center justify-center py-8">
        <div className="glass-panel w-full max-w-md rounded-3xl p-6 sm:p-8 shadow-xl">
          <div className="mb-5">
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 mb-1">
              {needsSetup
                ? setupMode === 'connect'
                  ? 'Connect Existing Online Database · অনলাইন শিট কানেক্ট'
                  : 'First-Time Admin Setup · প্রথমবার সেটআপ'
                : 'Employee Portal Sign In · কর্মচারী লগইন'}
            </p>
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              {needsSetup
                ? setupMode === 'connect'
                  ? 'Connect Online Database'
                  : 'Create Admin Access'
                : 'Sign in with Mobile'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
              {needsSetup
                ? setupMode === 'connect'
                  ? 'আগে থেকে Google Sheet ডাটাবেজ থাকলে শুধু Apps Script URL দিন — আপনার আগের Admin, স্টাফ ও সকল গ্রাহক অটো লোড হয়ে যাবে!'
                  : 'নতুন করে শুরু করতে নিচে আপনার মোবাইল নম্বর দিয়ে ৪+ সংখ্যার একটি অ্যাডমিন পিন (PIN) সেট করুন।'
                : 'আপনার রেজিস্টার্ড কর্মচারী মোবাইল নম্বর ও পিন দিয়ে বিলিং ড্যাশবোর্ডে প্রবেশ করুন।'}
            </p>
          </div>

          {needsSetup && (
            <div className="mb-5 grid grid-cols-2 gap-1.5 rounded-2xl bg-slate-100/90 dark:bg-slate-800/80 p-1">
              <button
                type="button"
                onClick={() => {
                  setSetupMode('connect');
                  setError(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-bold transition-all ${
                  setupMode === 'connect'
                    ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Cloud className="h-3.5 w-3.5" />
                Connect Online Sheet
              </button>
              <button
                type="button"
                onClick={() => {
                  setSetupMode('create');
                  setError(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-bold transition-all ${
                  setupMode === 'create'
                    ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Create New Admin
              </button>
            </div>
          )}

          {connectSuccess && (
            <div
              role="status"
              className="mb-4 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-200 leading-relaxed flex items-start gap-2"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
              <span>{connectSuccess}</span>
            </div>
          )}

          {sheetsWarning && (
            <div
              role="status"
              className="mb-4 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:text-amber-200 leading-relaxed"
            >
              {sheetsWarning}
            </div>
          )}

          {needsSetup && setupMode === 'connect' ? (
            <form onSubmit={handleConnectOnlineDb} className="space-y-4">
              <div>
                <label
                  htmlFor="connect-apps-script"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Google Apps Script Web App URL (/exec)
                </label>
                <div className="relative">
                  <Link2 className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="connect-apps-script"
                    type="url"
                    value={appsScriptUrl}
                    onChange={(e) => setAppsScriptUrl(e.target.value)}
                    required
                    className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-xs font-mono text-slate-900 dark:text-white"
                    placeholder="https://script.google.com/macros/s/.../exec"
                  />
                </div>
              </div>

              {isLocalRuntime && (
                <div>
                  <label
                    htmlFor="connect-neon-url"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Neon PostgreSQL URL{' '}
                    <span className="font-normal text-slate-500">(ঐচ্ছিক · লাইভ সিঙ্কের জন্য)</span>
                  </label>
                  <div className="relative">
                    <Database className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      id="connect-neon-url"
                      type="password"
                      value={neonDatabaseUrl}
                      onChange={(e) => setNeonDatabaseUrl(e.target.value)}
                      className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-xs font-mono text-slate-900 dark:text-white"
                      placeholder="postgresql://user:pass@ep-xxxx.aws.neon.tech/neondb?sslmode=require"
                    />
                  </div>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={connectingDb}
                className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-60 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-emerald-600/25 transition-all active:scale-[0.98]"
              >
                <Cloud className="h-4 w-4" />
                {connectingDb
                  ? 'অনলাইন ডাটাবেজ লোড হচ্ছে...'
                  : 'Connect & Load Online Database'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {needsSetup && (
                <div>
                  <label
                    htmlFor="setup-name"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Admin Name (অ্যাডমিনের নাম)
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      id="setup-name"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                      className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm text-slate-900 dark:text-white"
                      placeholder="আপনার নাম লিখুন"
                    />
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="login-mobile"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Employee Mobile Number (মোবাইল নম্বর)
                </label>
                <div className="relative">
                  <Phone className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="login-mobile"
                    type="tel"
                    inputMode="tel"
                    autoFocus
                    autoComplete="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    required
                    className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm font-mono-num text-slate-900 dark:text-white"
                    placeholder="01XXXXXXXXX"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-pin"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {needsSetup ? 'Set Admin PIN (নতুন পিন সেট করুন)' : 'Employee PIN (পিন কোড)'}
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="login-pin"
                    type={showPin ? 'text' : 'password'}
                    autoComplete={needsSetup ? 'new-password' : 'current-password'}
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                    required
                    minLength={needsSetup ? 4 : 1}
                    className="glass-input w-full rounded-xl pl-10 pr-11 py-2.5 text-sm font-mono-num text-slate-900 dark:text-white"
                    placeholder={needsSetup ? 'Set 4+ digit PIN' : 'Enter your PIN'}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPin((v) => !v)}
                    aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                  >
                    {showPin ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-60 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-emerald-600/25 transition-all active:scale-[0.98]"
              >
                <ShieldCheck className="h-4 w-4" />
                {submitting
                  ? 'Please wait...'
                  : needsSetup
                    ? 'Save Admin PIN & Enter Portal'
                    : 'Login to Billing Portal'}
              </button>
            </form>
          )}

          <div className="mt-6 pt-4 border-t border-slate-200/70 dark:border-slate-800 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
            <span>Role-based section access · Online Database Ready</span>
          </div>
        </div>
      </main>

      <footer className="text-center text-xs text-slate-500 dark:text-slate-500">
        SpeedNet Rupsha · Broadband Billing &amp; Customer Desk
      </footer>
    </div>
  );
}
