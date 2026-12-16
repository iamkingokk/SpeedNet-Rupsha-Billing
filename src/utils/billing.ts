import type { Customer, ExpiryCategory, PaymentReceipt } from '../types/portal';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const SHORT_MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  sept: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

export const MERCHANT_NUMBER = '01400003080';
export const HELPLINE_NUMBER = '01986068012';
export const BRAND_NAME = 'SpeedNet Rupsha';
export const NEW_CONNECTION_TAG_LABEL = 'নিউ কানেকশন';
export const DEFAULT_NEW_CONNECTION_DAYS = 30;

/**
 * Returns local calendar YYYY-MM-DD for a Date (defaults to today).
 */
export function getLocalISODate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns current Bangladesh (Asia/Dhaka, UTC+6) calendar date as YYYY-MM-DD,
 * preventing off-by-one day bugs when deployed on UTC serverless platforms like Vercel.
 */
export function getBangladeshISODate(date: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Fallback to fixed UTC+6 offset
  }
  const bd = new Date(date.getTime() + 6 * 60 * 60 * 1000);
  return `${bd.getUTCFullYear()}-${String(bd.getUTCMonth() + 1).padStart(2, '0')}-${String(bd.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Parses common ISP spreadsheet and Google Sheets date formats into YYYY-MM-DD.
 * Handles: YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, "28 November 2026", "28-Nov-2026",
 * JS Date strings ("Mon Jan 04 2027 00:00:00 GMT+0600 (...)"), RFC 2822, and Excel serial numbers.
 */
export function parseFlexibleDate(input: unknown): string | null {
  if (input === null || input === undefined) return null;

  // Excel numeric date serial (days since 1899-12-30)
  if (typeof input === 'number' && Number.isFinite(input) && input > 20000 && input < 80000) {
    const utcMs = Date.UTC(1899, 11, 30) + Math.round(input) * 86400000;
    const d = new Date(utcMs);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }

  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return getLocalISODate(input);
  }

  const raw = String(input).trim().replace(/^'+/, '');
  if (!raw) return null;

  // Strip time suffix if present (e.g., "2026-11-28 23:59:59" or "28-11-2026 10:00")
  const datePart = raw.split(/[T ]/)[0].trim();

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(datePart);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    const mNum = Number(m);
    const dNum = Number(d);
    if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
      return `${y}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
    }
  }

  // DD-MM-YYYY or DD/MM/YYYY
  const dmyMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(datePart);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    const dNum = Number(d);
    const mNum = Number(m);
    if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
      return `${y}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
    }
  }

  // JS Date.prototype.toString() from Google Sheets / Apps Script:
  // e.g. "Mon Jan 04 2027 00:00:00 GMT+0600 (孟加拉標準時間)" or "Sat Nov 28 2026 00:00:00 GMT+0600 (Bangladesh Standard Time)"
  const jsDateMatch =
    /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+([A-Za-z]{3,9})\s+(\d{1,2})\s+(\d{4})\b/i.exec(raw);
  if (jsDateMatch) {
    const monthKey = jsDateMatch[1].slice(0, 3).toLowerCase();
    const day = Number(jsDateMatch[2]);
    const year = Number(jsDateMatch[3]);
    if (monthKey in SHORT_MONTHS && day >= 1 && day <= 31) {
      return `${year}-${String(SHORT_MONTHS[monthKey] + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // RFC 2822: "Mon, 04 Jan 2027 00:00:00 GMT"
  const rfcMatch =
    /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})\b/i.exec(raw);
  if (rfcMatch) {
    const day = Number(rfcMatch[1]);
    const monthKey = rfcMatch[2].slice(0, 3).toLowerCase();
    const year = Number(rfcMatch[3]);
    if (monthKey in SHORT_MONTHS && day >= 1 && day <= 31) {
      return `${year}-${String(SHORT_MONTHS[monthKey] + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // "28 November 2026" or "28-Nov-2026" or "28 Nov 2026"
  const textMatch = /^(\d{1,2})[\s-]+([A-Za-z]+)[\s,-]+(\d{4})/.exec(raw);
  if (textMatch) {
    const day = Number(textMatch[1]);
    const monthKey = textMatch[2].slice(0, 3).toLowerCase();
    const year = Number(textMatch[3]);
    if (monthKey in SHORT_MONTHS && day >= 1 && day <= 31) {
      return `${year}-${String(SHORT_MONTHS[monthKey] + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // "Nov 28, 2026"
  const mdyTextMatch = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/.exec(raw);
  if (mdyTextMatch) {
    const monthKey = mdyTextMatch[1].slice(0, 3).toLowerCase();
    const day = Number(mdyTextMatch[2]);
    const year = Number(mdyTextMatch[3]);
    if (monthKey in SHORT_MONTHS && day >= 1 && day <= 31) {
      return `${year}-${String(SHORT_MONTHS[monthKey] + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  return null;
}

/**
 * Parses an ISO YYYY-MM-DD (or flexible Google Sheets / JS Date) string into UTC midnight ms for exact calendar day math.
 */
function isoToUtcDayMs(iso: string): number | null {
  const normalized = /^\d{4}-\d{2}-\d{2}/.test((iso || '').trim())
    ? iso.trim()
    : parseFlexibleDate(iso) || '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(normalized);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = Date.UTC(year, month, day);
  return Number.isNaN(dt) ? null : dt;
}

/**
 * Formats YYYY-MM-DD (or Google Sheets / JS Date string) as "28 November 2026" (matching WhatsApp templates & Paid Customers view).
 */
export function formatLongDate(iso: string): string {
  const normalized = /^\d{4}-\d{2}-\d{2}/.test((iso || '').trim())
    ? iso.trim()
    : parseFlexibleDate(iso) || '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(normalized);
  if (!match) return iso || '—';
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (monthIdx < 0 || monthIdx > 11) return iso;
  return `${day} ${MONTH_NAMES[monthIdx]} ${year}`;
}

/**
 * Formats YYYY-MM-DD (or Google Sheets / JS Date string) as "25-11-2026" (matching Accounts Desk receipt table).
 */
export function formatDDMMYYYY(iso: string): string {
  const normalized = /^\d{4}-\d{2}-\d{2}/.test((iso || '').trim())
    ? iso.trim()
    : parseFlexibleDate(iso) || '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(normalized);
  if (!match) return iso || '—';
  return `${match[3]}-${match[2]}-${match[1]}`;
}

/**
 * Adds exact calendar days to an ISO YYYY-MM-DD date string.
 */
export function addDaysToISO(iso: string, days: number): string {
  const ms = isoToUtcDayMs(iso);
  if (ms === null) return iso;
  const target = new Date(ms + days * 86400000);
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(target.getUTCDate()).padStart(2, '0')}`;
}

/** Overall upcoming & due-alert lookahead window in days (Today + 1..3 days). */
export const UPCOMING_EXPIRY_ALERT_DAYS = 3;

/**
 * Signed integer days from referenceDate to expDate.
 * < 0 => expired; 0 => expires today; 1..3 => expiring in 1..3 days.
 */
export function getDaysUntilExpiry(expDate: string, referenceDate: string): number {
  const expMs = isoToUtcDayMs(expDate);
  const refMs = isoToUtcDayMs(referenceDate);
  if (expMs === null || refMs === null) return 999;
  return Math.round((expMs - refMs) / 86400000);
}

export function getExpiryCategory(expDate: string, referenceDate: string): ExpiryCategory {
  const diff = getDaysUntilExpiry(expDate, referenceDate);
  if (diff < 0) return 'expired';
  if (diff === 0) return 'today';
  if (diff === 1) return '1d';
  if (diff === 2) return '2d';
  if (diff === 3) return '3d';
  return 'safe';
}

/**
 * Compares two date strings chronologically (earliest expiry date first, invalid dates last).
 */
export function compareExpDateAscending(expA: string, expB: string): number {
  const msA = isoToUtcDayMs(expA);
  const msB = isoToUtcDayMs(expB);
  if (msA === null && msB === null) return 0;
  if (msA === null) return 1;
  if (msB === null) return -1;
  return msA - msB;
}

/**
 * Sorts customer-like rows serially by expDate ascending (e.g. 7 Dec -> 8 Dec -> 9 Dec),
 * breaking identical dates numerically by custId.
 */
export function sortCustomersByExpiryAsc<T extends Pick<Customer, 'expDate' | 'custId'>>(
  list: T[]
): T[] {
  return [...list].sort((a, b) => {
    const diff = compareExpDateAscending(a.expDate, b.expDate);
    if (diff !== 0) return diff;
    return String(a.custId || '').localeCompare(String(b.custId || ''), undefined, {
      numeric: true,
    });
  });
}

const BENGALI_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

export function toBengaliDigits(input: number | string): string {
  return String(input).replace(/\d/g, (d) => BENGALI_DIGITS[Number(d)] ?? d);
}

export function fromBengaliDigits(input: string): string {
  return input.replace(/[০-৯]/g, (ch) => {
    const idx = BENGALI_DIGITS.indexOf(ch);
    return idx >= 0 ? String(idx) : ch;
  });
}

/**
 * Normalizes Bangladeshi mobile numbers across Bengali digits, spaces/dashes, +880/880 prefix, or 10-digit 1XXXXXXXXX.
 */
export function normalizeBdMobile(mobile: string): string {
  const ascii = fromBengaliDigits(mobile);
  let digits = ascii.replace(/\D/g, '');
  if (digits.startsWith('8801') && digits.length === 13) {
    digits = digits.slice(2);
  } else if (digits.startsWith('1') && digits.length === 10) {
    digits = `0${digits}`;
  }
  return digits.slice(0, 15);
}

export function getExpiryRemainingLabel(expDate: string, referenceDate: string): {
  short: string;
  bengali: string;
  isExpired: boolean;
  days: number;
} {
  const diff = getDaysUntilExpiry(expDate, referenceDate);
  if (diff < 0) {
    const overdue = Math.abs(diff);
    return {
      short: `Expired (${overdue}d ago)`,
      bengali: `${toBengaliDigits(overdue)} দিন আগে শেষ`,
      isExpired: true,
      days: diff,
    };
  }
  if (diff === 0) {
    return { short: 'Today', bengali: 'আজকে মেয়াদ শেষ', isExpired: false, days: 0 };
  }
  if (diff === 1) {
    return { short: '1 Day Left', bengali: 'শেষ হতে ১ দিন বাকি', isExpired: false, days: 1 };
  }
  return {
    short: `${diff} Days Left`,
    bengali: `শেষ হতে ${toBengaliDigits(diff)} দিন বাকি`,
    isExpired: false,
    days: diff,
  };
}

/**
 * Formats the Bengali expiry status label specifically for Discord Webhook reminders.
 */
export function getDiscordExpiryStatusLabel(expDate: string, referenceDate: string): string {
  const diff = getDaysUntilExpiry(expDate, referenceDate);
  if (diff < 0) {
    return `মেয়াদ শেষ (${toBengaliDigits(Math.abs(diff))} দিন আগে)`;
  }
  if (diff === 0) {
    return 'আজ মেয়াদ শেষ হবে';
  }
  return `আসন্ন মেয়াদ শেষ হবে ${toBengaliDigits(diff)} দিন পরে`;
}

/**
 * Signed integer calendar days from fromIso to toIso (toIso - fromIso).
 * Returns null if either date is invalid.
 */
export function getDaysBetweenISO(fromIso: string, toIso: string): number | null {
  const fromMs = isoToUtcDayMs(fromIso);
  const toMs = isoToUtcDayMs(toIso);
  if (fromMs === null || toMs === null) return null;
  return Math.round((toMs - fromMs) / 86400000);
}

/**
 * Subtracts exact calendar months from an ISO YYYY-MM-DD date (clamping end-of-month safely).
 * Example: 2026-12-27 minus 1 month => 2026-11-27.
 */
export function subtractCalendarMonths(iso: string, months: number): string | null {
  const normalized = /^\d{4}-\d{2}-\d{2}/.test((iso || '').trim())
    ? iso.trim()
    : parseFlexibleDate(iso) || '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(normalized);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const totalMonths = year * 12 + monthIdx - Math.max(0, Math.round(months));
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIdx = ((totalMonths % 12) + 12) % 12;
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonthIdx + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);
  return `${targetYear}-${String(targetMonthIdx + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export interface PaymentAgoLabel {
  daysAgo: number;
  bengali: string;
  short: string;
  dateFormatted: string;
}

/**
 * Returns a Bengali + short English payment-age status label from lastPaymentDate to referenceDate.
 * Example: paid on 2026-11-27, viewed/updated on 2026-11-30 => "পেমেন্ট করেছে ৩ দিন আগে" ("Paid 3d ago").
 */
export function getPaymentAgoLabel(
  lastPaymentDate: string | undefined,
  referenceDate: string
): PaymentAgoLabel | null {
  if (!lastPaymentDate || !referenceDate) return null;
  const daysAgo = getDaysBetweenISO(lastPaymentDate, referenceDate);
  if (daysAgo === null) return null;
  const dateFormatted = formatLongDate(lastPaymentDate);
  if (daysAgo < 0) {
    return {
      daysAgo,
      bengali: `পেমেন্ট তারিখ: ${dateFormatted}`,
      short: `Paid ${dateFormatted}`,
      dateFormatted,
    };
  }
  if (daysAgo === 0) {
    return {
      daysAgo: 0,
      bengali: 'আজ পেমেন্ট করেছে',
      short: 'Paid today',
      dateFormatted,
    };
  }
  return {
    daysAgo,
    bengali: `পেমেন্ট করেছে ${toBengaliDigits(daysAgo)} দিন আগে`,
    short: `Paid ${daysAgo}d ago`,
    dateFormatted,
  };
}

/**
 * Resolves the effective payment date for a Paid customer:
 * - Uses explicit `lastPaymentDate` when present and from the current billing cycle (<=45 days before expDate,
 *   or matching a multi-month receipt).
 * - Otherwise infers it from `subtractCalendarMonths(expDate, 1)` (clamped to `referenceDate` if in the future)
 *   so imported/Google Sheet Paid customers always display "পেমেন্ট করেছে X দিন আগে".
 */
export function resolveCustomerPaymentDate(
  customer: Pick<Customer, 'custId' | 'lastPaymentDate' | 'expDate' | 'balance' | 'status'>,
  referenceDate: string,
  receipts: PaymentReceipt[] = []
): string | undefined {
  const normalizedExplicit = parseFlexibleDate(customer.lastPaymentDate) || undefined;
  if (!isCustomerPaid(customer, referenceDate)) {
    return normalizedExplicit;
  }

  const key = String(customer.custId || '').trim().toLowerCase();
  const normalizedExp = parseFlexibleDate(customer.expDate) || customer.expDate;

  if (normalizedExplicit) {
    const hasMultiMonthReceipt =
      Boolean(key) &&
      receipts.some(
        (r) =>
          String(r.custId || '').trim().toLowerCase() === key &&
          r.extendDays > 35 &&
          (parseFlexibleDate(r.newExpDate) || r.newExpDate) === normalizedExp
      );
    if (hasMultiMonthReceipt) {
      return normalizedExplicit;
    }

    const cycleGap = getDaysBetweenISO(normalizedExplicit, normalizedExp);
    if (cycleGap !== null && cycleGap >= 0 && cycleGap <= 45) {
      return normalizedExplicit;
    }
  }

  const inferred = subtractCalendarMonths(normalizedExp, 1);
  if (!inferred) return normalizedExplicit;
  const daysFromRef = getDaysBetweenISO(referenceDate, inferred);
  if (daysFromRef !== null && daysFromRef > 0) {
    return referenceDate;
  }
  return inferred;
}

export function getCustomerPaymentAgoLabel(
  customer: Pick<Customer, 'custId' | 'lastPaymentDate' | 'expDate' | 'balance' | 'status'>,
  referenceDate: string,
  receipts: PaymentReceipt[] = []
): PaymentAgoLabel | null {
  if (!isCustomerPaid(customer, referenceDate)) return null;
  const effectiveDate = resolveCustomerPaymentDate(customer, referenceDate, receipts);
  return getPaymentAgoLabel(effectiveDate, referenceDate);
}

/**
 * Returns remaining days (>= 0) while a customer's automatic 30-day "নিউ কানেকশন" tag is active,
 * or null once expired / absent.
 */
export function getNewConnectionRemainingDays(
  customer: Pick<Customer, 'newConnectionUntil'>,
  referenceDate: string
): number | null {
  if (!customer.newConnectionUntil || !referenceDate) return null;
  const remaining = getDaysBetweenISO(referenceDate, customer.newConnectionUntil);
  if (remaining === null || remaining < 0) return null;
  return remaining;
}

export function isNewConnectionCustomer(
  customer: Pick<Customer, 'newConnectionUntil'>,
  referenceDate: string
): boolean {
  return getNewConnectionRemainingDays(customer, referenceDate) !== null;
}

/**
 * Computes customer due amount.
 * Per MikroTik/Radius spec: negative balance (e.g. -525) means 525 Taka due.
 * If balance is 0 and customer is already expired/expiring within 5 days without paying,
 * their payable amount for reminder/collection is netBill if balance < 0 else 0 for due ledger.
 */
export function getCustomerDueAmount(customer: Pick<Customer, 'balance' | 'netBill'>): number {
  if (customer.balance < 0) {
    return Math.abs(Math.round(customer.balance));
  }
  return 0;
}

/**
 * Amount to show in WhatsApp reminder (uses due if negative balance, otherwise netBill).
 */
export function getReminderBillAmount(customer: Pick<Customer, 'balance' | 'netBill'>): number {
  const due = getCustomerDueAmount(customer);
  return due > 0 ? due : Math.max(0, Math.round(customer.netBill));
}

/**
 * A customer is considered Paid when balance >= 0 (e.g. 0), status is not Disabled,
 * and their connection has not expired yet (expDate >= referenceDate).
 * Negative balance (e.g. -525) is strictly Due, never Paid.
 */
export function isCustomerPaid(
  customer: Pick<Customer, 'balance' | 'status' | 'expDate'>,
  referenceDate?: string
): boolean {
  if (customer.status === 'Disabled') return false;
  if (customer.balance < 0) return false;
  if (referenceDate) {
    return getDaysUntilExpiry(customer.expDate, referenceDate) >= 0;
  }
  return true;
}

export function getEffectiveCustomerStatus(
  customer: Pick<Customer, 'expDate' | 'status'>,
  referenceDate: string
): 'Active' | 'Expiring Soon' | 'Expired' | 'Disabled' {
  if (customer.status === 'Disabled') return 'Disabled';
  const diff = getDaysUntilExpiry(customer.expDate, referenceDate);
  if (diff < 0) return 'Expired';
  if (diff <= UPCOMING_EXPIRY_ALERT_DAYS) return 'Expiring Soon';
  return 'Active';
}

export function formatTaka(amount: number): string {
  const rounded = Math.round(amount);
  return `৳ ${rounded.toLocaleString('en-US')}`;
}

/**
 * Extracts normalized YYYY-MM month key from any supported date string.
 */
export function getYearMonthKey(dateInput: string | undefined): string | null {
  if (!dateInput) return null;
  const trimmed = String(dateInput).trim();
  const normalized = /^\d{4}-\d{2}-\d{2}/.test(trimmed)
    ? trimmed
    : parseFlexibleDate(trimmed) || '';
  const match = /^(\d{4})-(\d{2})/.exec(normalized);
  return match ? `${match[1]}-${match[2]}` : null;
}

/**
 * Formats a date string as "December 2026" for running-month revenue labels.
 */
export function formatMonthYear(dateInput: string): string {
  const key = getYearMonthKey(dateInput);
  if (!key) return dateInput || 'Current Month';
  const [year, month] = key.split('-');
  const monthIdx = Number(month) - 1;
  if (monthIdx < 0 || monthIdx > 11) return dateInput;
  return `${MONTH_NAMES[monthIdx]} ${year}`;
}

export interface RunningMonthPaidBreakdown {
  monthKey: string | null;
  grossPaidAmount: number;
  paidCustKeys: Set<string>;
  customerAmounts: Map<string, number>;
}

/**
 * Aggregates gross paid amount and unique paid customer keys strictly for the running month:
 * 1) Payment receipts dated in the running month (`receipt.paymentDate` in `YYYY-MM`).
 * 2) Active, non-due customers (`balance >= 0`, `status !== 'Disabled'`) who either:
 *    - have `lastPaymentDate` in the running month, OR
 *    - have no `lastPaymentDate` (or a stale prior-cycle `lastPaymentDate` >45 days before `expDate`
 *      not from a multi-month receipt) and their `expDate` is 1 month ahead of the running month
 *      (e.g., paid in December => `expDate` in January).
 */
export function getRunningMonthPaidBreakdown(
  customers: Customer[],
  receipts: PaymentReceipt[],
  referenceDate: string
): RunningMonthPaidBreakdown {
  const monthKey = getYearMonthKey(referenceDate);
  const paidCustKeys = new Set<string>();
  const customerAmounts = new Map<string, number>();
  let grossPaidAmount = 0;

  if (!monthKey) {
    return { monthKey: null, grossPaidAmount: 0, paidCustKeys, customerAmounts };
  }

  const multiMonthReceiptKeys = new Set<string>();

  for (const r of receipts) {
    const key = String(r.custId || '').trim().toLowerCase();
    if (key && r.extendDays > 35) {
      const normalizedNewExp = parseFlexibleDate(r.newExpDate) || r.newExpDate;
      multiMonthReceiptKeys.add(`${key}|${normalizedNewExp}`);
    }
    if (getYearMonthKey(r.paymentDate) !== monthKey) continue;
    const amt = Math.max(0, Math.round(r.amount));
    grossPaidAmount += amt;
    if (key) {
      paidCustKeys.add(key);
      customerAmounts.set(key, (customerAmounts.get(key) || 0) + amt);
    }
  }

  for (const c of customers) {
    if (c.status === 'Disabled') continue;
    if (getCustomerDueAmount(c) > 0) continue;
    const key = String(c.custId || '').trim().toLowerCase();
    if (!key || paidCustKeys.has(key)) continue;

    const amt = Math.max(0, Math.round(c.netBill));
    const explicitMonth = getYearMonthKey(c.lastPaymentDate);
    if (explicitMonth === monthKey) {
      grossPaidAmount += amt;
      paidCustKeys.add(key);
      customerAmounts.set(key, amt);
      continue;
    }

    // Active paid customer without a running-month receipt: check if their expiry is in the next month
    // (e.g. paid in December 2026 => expDate in January 2027) when lastPaymentDate is missing or stale.
    if (!isCustomerPaid(c, referenceDate)) continue;

    const normalizedExp = parseFlexibleDate(c.expDate) || c.expDate;
    if (multiMonthReceiptKeys.has(`${key}|${normalizedExp}`)) continue;

    const cycleGapDays = c.lastPaymentDate
      ? getDaysBetweenISO(c.lastPaymentDate, c.expDate)
      : null;
    const isMissingOrStalePayDate =
      !explicitMonth || (cycleGapDays !== null && cycleGapDays > 45);

    if (!isMissingOrStalePayDate) continue;

    const inferredPayDate = subtractCalendarMonths(c.expDate, 1);
    if (getYearMonthKey(inferredPayDate || undefined) === monthKey) {
      grossPaidAmount += amt;
      paidCustKeys.add(key);
      customerAmounts.set(key, amt);
    }
  }

  return { monthKey, grossPaidAmount, paidCustKeys, customerAmounts };
}

export const REVENUE_SHARE_RATE = 0.5;

export interface DashboardMetrics {
  totalCustomers: number;
  /** Full 100% net bill sum across all customers */
  totalNetBill: number;
  /** Target 50% revenue on totalNetBill (e.g., 20,000 net bill => 10,000) */
  myRevenue: number;
  /** Running month full 100% gross paid amount */
  receivedGrossMoney: number;
  /** Running month My Revenue (50% share of paid amount collected in the running month) */
  receivedMoney: number;
  /** Unique customers who paid in the running month */
  receivedCustomerCount: number;
  /** Full 100% due balance across all due customers */
  totalDue: number;
  dueCustomerCount: number;
  expiredCount: number;
  expiringSoonCount: number;
  bucketCounts: Record<Exclude<ExpiryCategory, 'safe'>, number>;
}

export function calculateDashboardMetrics(
  customers: Customer[],
  receipts: PaymentReceipt[],
  referenceDate: string
): DashboardMetrics {
  const bucketCounts: Record<Exclude<ExpiryCategory, 'safe'>, number> = {
    expired: 0,
    today: 0,
    '1d': 0,
    '2d': 0,
    '3d': 0,
  };

  let totalNetBill = 0;
  let totalDue = 0;
  let dueCustomerCount = 0;

  for (const c of customers) {
    totalNetBill += Math.max(0, Math.round(c.netBill));
    const due = getCustomerDueAmount(c);
    if (due > 0) {
      totalDue += due;
      dueCustomerCount += 1;
    }

    const cat = getExpiryCategory(c.expDate, referenceDate);
    if (cat !== 'safe') {
      bucketCounts[cat] += 1;
    }
  }

  const expiringSoonCount =
    bucketCounts.today +
    bucketCounts['1d'] +
    bucketCounts['2d'] +
    bucketCounts['3d'];

  const monthlyPaid = getRunningMonthPaidBreakdown(customers, receipts, referenceDate);
  const myRevenue = Math.round(totalNetBill * REVENUE_SHARE_RATE);
  const receivedMoney = Math.round(monthlyPaid.grossPaidAmount * REVENUE_SHARE_RATE);

  return {
    totalCustomers: customers.length,
    totalNetBill,
    myRevenue,
    receivedGrossMoney: monthlyPaid.grossPaidAmount,
    receivedMoney,
    receivedCustomerCount: monthlyPaid.paidCustKeys.size,
    totalDue,
    dueCustomerCount,
    expiredCount: bucketCounts.expired,
    expiringSoonCount,
    bucketCounts,
  };
}

export interface NoticeTickerItem {
  id: string;
  custId: string;
  name: string;
  isExpired: boolean;
  dueAmount: number;
  statusText: string;
}

/**
 * Builds single-line notice bar items for all non-disabled customers who are Expired
 * and/or have a Due balance, ordered most urgent / earliest expiry first.
 */
export function buildNoticeTickerItems(
  customers: Customer[],
  referenceDate: string
): NoticeTickerItem[] {
  const matched: Array<NoticeTickerItem & { days: number }> = [];

  for (const c of customers) {
    if (c.status === 'Disabled') continue;
    const days = getDaysUntilExpiry(c.expDate, referenceDate);
    const isExpired = days < 0;
    const dueAmount = getCustomerDueAmount(c);
    if (!isExpired && dueAmount <= 0) continue;

    let statusText = '';
    if (isExpired && dueAmount > 0) {
      statusText = `Expired & Due ${formatTaka(dueAmount)}`;
    } else if (isExpired) {
      const rem = getExpiryRemainingLabel(c.expDate, referenceDate);
      statusText = rem.short;
    } else {
      statusText = `Due ${formatTaka(dueAmount)}`;
    }

    matched.push({
      id: c.id,
      custId: c.custId,
      name: c.name,
      isExpired,
      dueAmount,
      statusText,
      days,
    });
  }

  matched.sort((a, b) => {
    if (a.isExpired !== b.isExpired) return a.isExpired ? -1 : 1;
    if (a.days !== b.days) return a.days - b.days;
    return b.dueAmount - a.dueAmount;
  });

  return matched.map(({ days: _days, ...item }) => item);
}

export interface PaidMetrics {
  paidCustomersCount: number;
  paidBillsTotal: number;
  totalReceiptsCount: number;
  todayCollectedAmount: number;
  todayTransactionsCount: number;
}

export function calculatePaidMetrics(
  customers: Customer[],
  receipts: PaymentReceipt[],
  referenceDate: string
): PaidMetrics {
  const paidCustomers = customers.filter((c) => isCustomerPaid(c, referenceDate));
  const paidBillsTotal = paidCustomers.reduce((sum, c) => sum + Math.max(0, Math.round(c.netBill)), 0);

  const todayReceipts = receipts.filter((r) => r.paymentDate === referenceDate);
  const todayCollectedAmount = todayReceipts.reduce((sum, r) => sum + Math.round(r.amount), 0);

  return {
    paidCustomersCount: paidCustomers.length,
    paidBillsTotal,
    totalReceiptsCount: receipts.length,
    todayCollectedAmount,
    todayTransactionsCount: todayReceipts.length,
  };
}

/**
 * Generates an invoice number matching screenshot pattern: SPNET-YYMM-XXXX
 */
export function generateInvoiceNo(paymentDate: string, existingNos: Set<string>): string {
  const match = /^(\d{4})-(\d{2})/.exec(paymentDate);
  const yy = match ? match[1].slice(2) : '26';
  const mm = match ? match[2] : '11';
  for (let attempt = 0; attempt < 25; attempt++) {
    const suffix = String(Math.floor(1000 + Math.random() * 9000));
    const candidate = `SPNET-${yy}${mm}-${suffix}`;
    if (!existingNos.has(candidate)) return candidate;
  }
  return `SPNET-${yy}${mm}-${Date.now().toString().slice(-4)}`;
}

/**
 * Normalizes Bangladeshi mobile numbers for WhatsApp wa.me links (8801XXXXXXXXX).
 */
export function normalizeBdMobileForWhatsApp(mobile: string): string {
  const digits = fromBengaliDigits(String(mobile || '')).replace(/\D/g, '');
  if (digits.startsWith('880') && digits.length >= 13) return digits;
  if (digits.startsWith('01') && digits.length === 11) return `88${digits}`;
  if (digits.startsWith('1') && digits.length === 10) return `880${digits}`;
  return digits;
}

export function sanitizePhoneForTel(mobile: string): string {
  return fromBengaliDigits(String(mobile || '')).replace(/[^\d+]/g, '');
}

export function buildWhatsAppUrl(mobile: string, message: string): string {
  const phone = normalizeBdMobileForWhatsApp(mobile);
  const encoded = encodeURIComponent(message);
  return phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

/**
 * Exact Bengali Due Reminder WhatsApp template requested by user.
 * When expiring today (referenceDate matches expDate), uses the exact 12:00 PM shutoff wording.
 */
export function buildDueReminderMessage(
  customer: Pick<Customer, 'name' | 'custId' | 'expDate' | 'netBill' | 'balance'>,
  referenceDate?: string
): string {
  const expFormatted = formatLongDate(customer.expDate);
  const amount = getReminderBillAmount(customer);
  const isExpiringToday =
    Boolean(referenceDate) && getDaysUntilExpiry(customer.expDate, referenceDate!) === 0;

  const warningLine = isExpiringToday
    ? `⚠️ ${expFormatted} তারিখের মধ্যে বিল পরিশোধ না করলে আপনার সংযোগটি স্বয়ংক্রিয়ভাবে বিচ্ছিন্ন হয়ে যাবে। দুপুর ১২ টায়`
    : `⚠️ আগামী (${expFormatted}) তারিখের মধ্যে বিল পরিশোধ না করলে আপনার সংযোগটি স্বয়ংক্রিয়ভাবে বিচ্ছিন্ন হয়ে যাবে।`;

  return `🔔 স্পিডনেট রূপসা — মাসিক বিল রিমাইন্ডার

👤 গ্রাহকের নাম: ${customer.name}
🆔 ইন্টারনেট আইডি: ${customer.custId}
📅 মেয়াদ শেষের তারিখ: (${expFormatted})
💰 বিলের পরিমাণ: ${amount}/-

${warningLine}

💳 বিল পরিশোধের নিয়ম (বিকাশ / নগদ):
১. অ্যাপ থেকে Payment অপশনে যান
২. মার্চেন্ট নম্বর দিন: ${MERCHANT_NUMBER}
৩. টাকার পরিমাণ দিন: ${amount}
৪. রেফারেন্সে লিখুন: ${customer.custId}
৫. পিন দিয়ে পেমেন্ট সম্পন্ন করুন

📞 হেল্পলাইন: ${HELPLINE_NUMBER}
🌐 ${BRAND_NAME}`;
}

/**
 * Exact Bengali Expired Reminder WhatsApp template requested by user.
 */
export function buildExpiredReminderMessage(customer: Pick<Customer, 'name' | 'custId' | 'expDate' | 'netBill' | 'balance'>): string {
  const expFormatted = formatLongDate(customer.expDate);
  const amount = getReminderBillAmount(customer);

  return `🚫 স্পিডনেট রূপসা — সংযোগ বিচ্ছিন্নকরণ বিজ্ঞপ্তি

👤 গ্রাহকের নাম: ${customer.name}
🆔 ইন্টারনেট আইডি: ${customer.custId}
📅 মেয়াদ শেষ হবেঃ (${expFormatted})

⚠️ নির্ধারিত সময়ের মধ্যে মাসিক বিল পরিশোধ না করায় আপনার ইন্টারনেট সংযোগটি সাময়িকভাবে বিচ্ছিন্ন হয়ে গেছে। সংযোগটি  সচল রাখতে অনুগ্রহ করে (${amount}/-) বিল পরিশোধ করুন।

💳 বিল পরিশোধের নিয়ম (বিকাশ / নগদ):
১. অ্যাপ থেকে Payment অপশনে যান
২. মার্চেন্ট নম্বর দিন: ${MERCHANT_NUMBER}
৩. টাকার পরিমাণ দিন: ${amount}
৪. রেফারেন্সে লিখুন: ${customer.custId}
৫. পিন দিয়ে পেমেন্ট সম্পন্ন করুন

📞 হেল্পলাইন: ${HELPLINE_NUMBER}
🌐 ${BRAND_NAME}`;
}

/**
 * Picks the exact Bengali WhatsApp template based on referenceDate:
 * - Expired (< 0 days): Disconnection notice
 * - Today (0 days): 12 PM today disconnection reminder
 * - Upcoming (1+ days): Upcoming expiry reminder
 */
export function buildCustomerReminderMessage(
  customer: Pick<Customer, 'name' | 'custId' | 'expDate' | 'netBill' | 'balance'>,
  referenceDate: string
): string {
  if (getDaysUntilExpiry(customer.expDate, referenceDate) < 0) {
    return buildExpiredReminderMessage(customer);
  }
  return buildDueReminderMessage(customer, referenceDate);
}

/**
 * Exact Bengali Payment Confirmation WhatsApp template requested by user.
 */
export function buildPaymentConfirmationMessage(params: {
  name: string;
  custId: string;
  amount: number;
  newExpDate: string;
}): string {
  const expFormatted = formatLongDate(params.newExpDate);
  const roundedAmount = Math.round(params.amount);

  return `✅ স্পিডনেট রূপসা — বিল পরিশোধের নিশ্চিতকরণ
----------------------------------------
👤 গ্রাহকের নাম: ${params.name}
🆔 ইন্টারনেট আইডি: ${params.custId}
💰 পরিশোধিত বিল: ${roundedAmount}/-
📅 পরবর্তী মেয়াদ শেষ: (${expFormatted})

🎉 আপনার মাসিক ইন্টারনেট বিল সফলভাবে গৃহীত হয়েছে। নিরবচ্ছিন্ন ইন্টারনেট সেবা উপভোগ করার জন্য আন্তরিক ধন্যবাদ।

📌 দ্রষ্টব্য: আপনার সংযোগটি পূর্বের ন্যায় সচল রয়েছে। পরবর্তী বিলের মেয়াদ শেষ হওয়ার পূর্বেই আপনাকে পুনরায় অবহিত করা হবে।`;
}

/**
 * Exact consolidated Due Customer Summary List requested by user:
 * SpeedNet Rupsha Due customer list (Total)
 * Name: ...
 * Mobile: ...
 * Due: ...
 */
export function buildDueSummaryListMessage(dueCustomers: Customer[]): string {
  const eligible = dueCustomers.filter((c) => getCustomerDueAmount(c) > 0);
  const totalDue = eligible.reduce((sum, c) => sum + getCustomerDueAmount(c), 0);

  if (eligible.length === 0) {
    return `${BRAND_NAME} Due customer list (Total: 0 | ৳ 0)\n\nNo due customers found.`;
  }

  const header = `${BRAND_NAME} Due customer list (Total: ${eligible.length} | ৳ ${totalDue.toLocaleString('en-US')})`;
  const entries = eligible.map((c) => {
    const due = getCustomerDueAmount(c);
    return `Name: ${c.name}\nMobile: ${c.mobile}\nDue: ${due}/-`;
  });

  return `${header}\n\n${entries.join('\n\n')}`;
}
