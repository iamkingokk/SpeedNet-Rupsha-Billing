import type { NetworkNotificationEvent } from './networkNotifications';

export type OsNotificationPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export interface NotificationSupportStatus {
  supported: boolean;
  permission: OsNotificationPermission;
  isIOS: boolean;
  isStandalone: boolean;
  needsInstallForIOS: boolean;
}

export function getOsNotificationSupport(): NotificationSupportStatus {
  if (typeof window === 'undefined') {
    return {
      supported: false,
      permission: 'unsupported',
      isIOS: false,
      isStandalone: false,
      needsInstallForIOS: false,
    };
  }

  // 1. Native Android Local App (@JavascriptInterface speednetAndroid)
  if (window.speednetAndroid?.isAvailable?.()) {
    const granted = Boolean(window.speednetAndroid.hasNotificationPermission?.());
    return {
      supported: true,
      permission: granted ? 'granted' : 'default',
      isIOS: false,
      isStandalone: true,
      needsInstallForIOS: false,
    };
  }

  // 2. Native Windows Desktop App (Electron speednetDesktop)
  if (window.speednetDesktop?.isElectron && window.speednetDesktop.showOsNotification) {
    return {
      supported: true,
      permission: 'granted',
      isIOS: false,
      isStandalone: true,
      needsInstallForIOS: false,
    };
  }

  const ua = window.navigator.userAgent || '';
  const isIOS =
    /iphone|ipad|ipod/i.test(ua) ||
    (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  const nav = window.navigator as Navigator & { standalone?: boolean };
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;

  const supported = 'Notification' in window;
  const permission: OsNotificationPermission = supported
    ? (Notification.permission as OsNotificationPermission)
    : 'unsupported';

  return {
    supported,
    permission,
    isIOS,
    isStandalone,
    needsInstallForIOS: isIOS && !isStandalone,
  };
}

export async function requestOsNotificationPermission(): Promise<OsNotificationPermission> {
  if (typeof window === 'undefined') return 'unsupported';

  if (window.speednetAndroid?.isAvailable?.()) {
    if (!window.speednetAndroid.hasNotificationPermission?.()) {
      window.speednetAndroid.requestNotificationPermission?.();
      await new Promise((resolve) => window.setTimeout(resolve, 600));
    }
    return window.speednetAndroid.hasNotificationPermission?.() ? 'granted' : 'default';
  }

  if (window.speednetDesktop?.isElectron && window.speednetDesktop.showOsNotification) {
    return 'granted';
  }

  if (!('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const result = await Notification.requestPermission();
    return result as OsNotificationPermission;
  } catch {
    return (Notification.permission as OsNotificationPermission) || 'default';
  }
}

/**
 * Dispatches a true OS-level pop-up notification on:
 * 1. Android Mobile App (.apk) via native Android NotificationManager (Heads-Up + Lock-Screen + Sound)
 * 2. Windows PC Desktop App (.exe) via Electron native Windows Toast Notification
 * 3. Web Browsers & PWAs (Chrome/Edge/Safari) without hanging on inactive Service Workers
 */
export async function showOsNotification(event: NetworkNotificationEvent): Promise<boolean> {
  if (typeof window === 'undefined') {
    return false;
  }

  // 1. Android Native APK bridge (instant Heads-Up Banner + Sound + Vibration + Lock-Screen)
  if (window.speednetAndroid?.showOsNotification) {
    try {
      return Boolean(
        window.speednetAndroid.showOsNotification(
          event.title,
          event.body,
          event.severity || 'info',
          event.id || ''
        )
      );
    } catch {
      // fall through
    }
  }

  // 2. Windows Electron Desktop App bridge (native Windows 10/11 Action Center Toast Pop-Up)
  if (window.speednetDesktop?.showOsNotification) {
    try {
      const shown = await window.speednetDesktop.showOsNotification({
        title: event.title,
        body: event.body,
        severity: event.severity || 'info',
        id: event.id || '',
      });
      if (shown) return true;
    } catch {
      // fall through
    }
  }

  // 3. Standard Web Browser / PWA Notification API
  if (!('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }

  const options: NotificationOptions & { vibrate?: number[]; renotify?: boolean } = {
    body: event.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: event.id,
    renotify: true,
    requireInteraction: event.severity === 'critical',
    vibrate: event.severity === 'critical' ? [220, 90, 220] : [120],
    data: {
      url: event.type === 'admin_broadcast' ? '/#dashboard' : '/#mikrotik',
      eventId: event.id,
      type: event.type,
    },
  };

  // Use Service Worker showNotification() ONLY when an active registration already exists.
  // Never await navigator.serviceWorker.ready when no SW is registered (it hangs forever on dev/localhost/Electron!).
  try {
    if ('serviceWorker' in navigator && typeof navigator.serviceWorker.getRegistration === 'function') {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.active && typeof reg.showNotification === 'function') {
        await reg.showNotification(event.title, options);
        return true;
      }
    }
  } catch {
    // Fall back to direct window Notification constructor below
  }

  try {
    const notif = new Notification(event.title, {
      body: event.body,
      icon: '/pwa-192x192.png',
      tag: event.id,
    });
    notif.onclick = () => {
      window.focus();
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}

/**
 * Plays a lightweight crisp Web Audio alert chime (no external sound files required).
 */
export function playAlertChime(severity: 'critical' | 'warning' | 'success'): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = severity === 'critical' ? 'triangle' : 'sine';
    const now = ctx.currentTime;
    if (severity === 'critical') {
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(660, now + 0.14);
    } else if (severity === 'warning') {
      osc.frequency.setValueAtTime(740, now);
      osc.frequency.setValueAtTime(740, now + 0.12);
    } else {
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.setValueAtTime(880, now + 0.11);
    }

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.34);
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 500);
  } catch {
    // Ignore autoplay restriction errors
  }
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    window.isSecureContext
  );
}

export function detectDeviceLabel(): string {
  if (typeof window === 'undefined') return 'Web Device';
  const ua = window.navigator.userAgent || '';
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true;

  let os = 'Desktop';
  if (/android/i.test(ua)) os = 'Android';
  else if (/iphone/i.test(ua)) os = 'iPhone';
  else if (/ipad/i.test(ua)) os = 'iPad';
  else if (/windows/i.test(ua)) os = 'Windows';
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/opr\/|opera/i.test(ua)) browser = 'Opera';
  else if (/samsungbrowser/i.test(ua)) browser = 'Samsung';
  else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/safari/i.test(ua)) browser = 'Safari';

  return `${os} · ${browser}${isStandalone ? ' (PWA)' : ''}`;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function getActiveServiceWorkerRegistration(
  timeoutMs = 5000
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing && (existing.active || existing.installing || existing.waiting)) {
      const ready = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
      ]);
      return ready || existing;
    }
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
    ]);
  } catch {
    return null;
  }
}

export interface BrowserPushSubscriptionData {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  deviceLabel: string;
}

export async function subscribeBrowserToWebPush(
  vapidPublicKey: string
): Promise<{ ok: true; subscription: BrowserPushSubscriptionData } | { ok: false; error: string }> {
  if (!isWebPushSupported()) {
    return {
      ok: false,
      error: 'এই ব্রাউজারে ব্যাকগ্রাউন্ড Push সাপোর্ট নেই (HTTPS ও Chrome/Edge/Safari PWA ব্যবহার করুন)।',
    };
  }
  if (Notification.permission !== 'granted') {
    return { ok: false, error: 'প্রথমে Notification permission Allow দিন।' };
  }
  const reg = await getActiveServiceWorkerRegistration(6000);
  if (!reg || !reg.pushManager) {
    return { ok: false, error: 'Service Worker এখনো প্রস্তুত হয়নি — পেজটি একবার reload দিয়ে চেষ্টা করুন।' };
  }

  try {
    const appServerKey = urlBase64ToUint8Array(vapidPublicKey);
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey) {
      const existingKey = uint8ArrayToBase64Url(new Uint8Array(sub.options.applicationServerKey));
      if (existingKey !== vapidPublicKey) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      });
    }
    const json = sub.toJSON();
    const p256dh = json.keys?.p256dh || '';
    const auth = json.keys?.auth || '';
    if (!sub.endpoint || !p256dh || !auth) {
      return { ok: false, error: 'ব্রাউজার Push subscription key তৈরি করতে পারেনি।' };
    }
    return {
      ok: true,
      subscription: {
        endpoint: sub.endpoint,
        keys: { p256dh, auth },
        deviceLabel: detectDeviceLabel(),
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Push subscription চালু করা যায়নি।',
    };
  }
}

export async function unsubscribeBrowserFromWebPush(): Promise<string | null> {
  if (!isWebPushSupported()) return null;
  try {
    const reg = await getActiveServiceWorkerRegistration(3000);
    if (!reg || !reg.pushManager) return null;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return null;
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    return endpoint;
  } catch {
    return null;
  }
}
