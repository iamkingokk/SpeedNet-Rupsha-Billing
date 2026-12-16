import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToISO,
  buildCustomerReminderMessage,
  buildDueReminderMessage,
  buildDueSummaryListMessage,
  buildExpiredReminderMessage,
  buildNoticeTickerItems,
  buildPaymentConfirmationMessage,
  buildWhatsAppUrl,
  calculateDashboardMetrics,
  calculatePaidMetrics,
  DEFAULT_NEW_CONNECTION_DAYS,
  formatDDMMYYYY,
  formatLongDate,
  fromBengaliDigits,
  getCustomerDueAmount,
  getCustomerPaymentAgoLabel,
  getExpiryCategory,
  getExpiryRemainingLabel,
  getNewConnectionRemainingDays,
  getPaymentAgoLabel,
  isCustomerPaid,
  isNewConnectionCustomer,
  normalizeBdMobile,
  parseFlexibleDate,
  sortCustomersByExpiryAsc,
  subtractCalendarMonths,
} from './billing';
import type { Customer, PaymentReceipt } from '../types/portal';

const REF_DATE = '2026-11-28';

test('mobile and PIN normalization handles Bengali digits, +880 prefixes, and dashes', () => {
  assert.equal(normalizeBdMobile('+8801986068012'), '01986068012');
  assert.equal(normalizeBdMobile('8801986068012'), '01986068012');
  assert.equal(normalizeBdMobile('01986-068-012'), '01986068012');
  assert.equal(normalizeBdMobile('০১৯৮৬০৬৮০১২'), '01986068012');
  assert.equal(normalizeBdMobile('1986068012'), '01986068012');
  assert.equal(fromBengaliDigits('১২৩৪'), '1234');
});

test('date parsing and formatting handle ISO, DD-MM-YYYY, text dates, and Google Sheets JS Date strings', () => {
  assert.equal(parseFlexibleDate('2026-11-28'), '2026-11-28');
  assert.equal(parseFlexibleDate('28-11-2026'), '2026-11-28');
  assert.equal(parseFlexibleDate('28 November 2026'), '2026-11-28');
  assert.equal(
    parseFlexibleDate('Mon Jan 04 2027 00:00:00 GMT+0600 (孟加拉標準時間)'),
    '2027-01-04'
  );
  assert.equal(
    parseFlexibleDate('Sat Nov 28 2026 00:00:00 GMT+0600 (Bangladesh Standard Time)'),
    '2026-11-28'
  );
  assert.equal(
    formatLongDate('Mon Jan 04 2027 00:00:00 GMT+0600 (孟加拉標準時間)'),
    '4 January 2027'
  );
  assert.equal(
    getExpiryCategory('Sat Nov 28 2026 00:00:00 GMT+0600 (孟加拉標準時間)', '2026-12-03'),
    'expired'
  );
  assert.equal(
    getExpiryCategory('Sun Dec 06 2026 00:00:00 GMT+0600 (孟加拉標準時間)', '2026-12-03'),
    '3d'
  );
  assert.equal(
    getExpiryCategory('Tue Dec 08 2026 00:00:00 GMT+0600 (孟加拉標準時間)', '2026-12-03'),
    'safe'
  );
  assert.equal(formatLongDate('2026-11-28'), '28 November 2026');
  assert.equal(formatDDMMYYYY('2026-11-25'), '25-11-2026');
  assert.equal(addDaysToISO('2026-11-28', 30), '2026-12-28');
});

test('expiry categories map expired and 0..3 days accurately', () => {
  assert.equal(getExpiryCategory('2026-11-27', REF_DATE), 'expired');
  assert.equal(getExpiryCategory('2026-11-28', REF_DATE), 'today');
  assert.equal(getExpiryCategory('2026-11-29', REF_DATE), '1d');
  assert.equal(getExpiryCategory('2026-11-30', REF_DATE), '2d');
  assert.equal(getExpiryCategory('2026-12-01', REF_DATE), '3d');
  assert.equal(getExpiryCategory('2026-12-02', REF_DATE), 'safe');
  assert.equal(getExpiryCategory('2026-12-03', REF_DATE), 'safe');
  assert.equal(getExpiryCategory('2026-12-04', REF_DATE), 'safe');
  assert.equal(getExpiryRemainingLabel('2026-11-29', REF_DATE).bengali, 'শেষ হতে ১ দিন বাকি');
  assert.equal(getExpiryRemainingLabel('2026-12-01', REF_DATE).bengali, 'শেষ হতে ৩ দিন বাকি');
});

test('due calculation treats negative balance as positive due amount', () => {
  assert.equal(getCustomerDueAmount({ balance: -525, netBill: 525 }), 525);
  assert.equal(getCustomerDueAmount({ balance: 0, netBill: 525 }), 0);
  assert.equal(getCustomerDueAmount({ balance: 100, netBill: 525 }), 0);
});

test('Bengali WhatsApp templates match exact SpeedNet Rupsha wording', () => {
  const dueMsg = buildDueReminderMessage({
    name: 'Jakir Munsi',
    custId: '15011',
    expDate: '2026-11-28',
    netBill: 525,
    balance: -525,
  });
  assert.ok(dueMsg.includes('🔔 স্পিডনেট রূপসা — মাসিক বিল রিমাইন্ডার'));
  assert.ok(dueMsg.includes('👤 গ্রাহকের নাম: Jakir Munsi'));
  assert.ok(dueMsg.includes('🆔 ইন্টারনেট আইডি: 15011'));
  assert.ok(dueMsg.includes('📅 মেয়াদ শেষের তারিখ: (28 November 2026)'));
  assert.ok(dueMsg.includes('💰 বিলের পরিমাণ: 525/-'));
  assert.ok(dueMsg.includes('২. মার্চেন্ট নম্বর দিন: 01400003080'));
  assert.ok(dueMsg.includes('📞 হেল্পলাইন: 01986068012'));

  // Expiring today (exact 12 PM disconnection message)
  const todayMsg = buildCustomerReminderMessage(
    {
      name: 'Insan',
      custId: '15050',
      expDate: '2026-12-06',
      netBill: 525,
      balance: -525,
    },
    '2026-12-06'
  );
  assert.ok(todayMsg.includes('👤 গ্রাহকের নাম: Insan'));
  assert.ok(todayMsg.includes('📅 মেয়াদ শেষের তারিখ: (6 December 2026)'));
  assert.ok(
    todayMsg.includes(
      '⚠️ 6 December 2026 তারিখের মধ্যে বিল পরিশোধ না করলে আপনার সংযোগটি স্বয়ংক্রিয়ভাবে বিচ্ছিন্ন হয়ে যাবে। দুপুর ১২ টায়'
    )
  );

  // Already expired disconnection notice (বিচ্ছিন্ন হয়ে গেছে)
  const expMsg = buildCustomerReminderMessage(
    {
      name: 'Sakib',
      custId: '15012',
      expDate: '2026-11-28',
      netBill: 525,
      balance: -525,
    },
    '2026-12-06'
  );
  assert.ok(expMsg.includes('🚫 স্পিডনেট রূপসা — সংযোগ বিচ্ছিন্নকরণ বিজ্ঞপ্তি'));
  assert.ok(expMsg.includes('📅 মেয়াদ শেষ হবেঃ (28 November 2026)'));
  assert.ok(
    expMsg.includes(
      '⚠️ নির্ধারিত সময়ের মধ্যে মাসিক বিল পরিশোধ না করায় আপনার ইন্টারনেট সংযোগটি সাময়িকভাবে বিচ্ছিন্ন হয়ে গেছে। সংযোগটি  সচল রাখতে অনুগ্রহ করে (525/-) বিল পরিশোধ করুন।'
    )
  );

  // Also ensure direct call matches updated expired wording
  const directExpMsg = buildExpiredReminderMessage({
    name: 'Sakib',
    custId: '15012',
    expDate: '2026-11-28',
    netBill: 525,
    balance: -525,
  });
  assert.equal(expMsg, directExpMsg);

  const confMsg = buildPaymentConfirmationMessage({
    name: 'Seam',
    custId: '15000',
    amount: 400,
    newExpDate: '2027-01-24',
  });
  assert.ok(confMsg.includes('✅ স্পিডনেট রূপসা — বিল পরিশোধের নিশ্চিতকরণ'));
  assert.ok(confMsg.includes('👤 গ্রাহকের নাম: Seam'));
  assert.ok(confMsg.includes('💰 পরিশোধিত বিল: 400/-'));
  assert.ok(confMsg.includes('📅 পরবর্তী মেয়াদ শেষ: (24 January 2027)'));

  const url = buildWhatsAppUrl('01744755095', 'Test');
  assert.equal(url, 'https://wa.me/8801744755095?text=Test');
  assert.equal(buildWhatsAppUrl('০১৭৪৪৭৫৫০৯৫', 'Ok'), 'https://wa.me/8801744755095?text=Ok');
});

test('consolidated due customer summary list formats Name, Mobile, Due entries', () => {
  const customers: Customer[] = [
    {
      id: '1',
      custId: '15011',
      name: 'Jakir Munsi',
      mobile: '01711223344',
      packageName: '50 Mbps',
      netBill: 525,
      balance: -525,
      expDate: '2026-11-28',
      status: 'Active',
      updatedAt: '2026-11-28T00:00:00Z',
    },
    {
      id: '2',
      custId: '15000',
      name: 'Seam',
      mobile: '01744755095',
      packageName: '30 Mbps',
      netBill: 400,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      updatedAt: '2026-11-28T00:00:00Z',
    },
  ];
  const summary = buildDueSummaryListMessage(customers);
  assert.ok(summary.includes('SpeedNet Rupsha Due customer list (Total: 1 | ৳ 525)'));
  assert.ok(summary.includes('Name: Jakir Munsi\nMobile: 01711223344\nDue: 525/-'));
  assert.ok(!summary.includes('Seam'));
});

test('dashboard and paid metrics aggregate totals and buckets correctly', () => {
  const customers: Customer[] = [
    {
      id: '1',
      custId: '15000',
      name: 'Seam',
      mobile: '01744755095',
      packageName: '30Mbps',
      netBill: 400,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      updatedAt: '2026-11-25T00:00:00Z',
    },
    {
      id: '2',
      custId: '15011',
      name: 'Jakir Munsi',
      mobile: '01711223344',
      packageName: '50 Mbps',
      netBill: 525,
      balance: -525,
      expDate: '2026-11-28',
      status: 'Active',
      updatedAt: '2026-11-25T00:00:00Z',
    },
    {
      id: '3',
      custId: '15012',
      name: 'Rashed Khan',
      mobile: '01812345678',
      packageName: '50 Mbps',
      netBill: 600,
      balance: -600,
      expDate: '2026-11-26',
      status: 'Expired',
      updatedAt: '2026-11-25T00:00:00Z',
    },
  ];
  const receipts: PaymentReceipt[] = [
    {
      id: 'r1',
      invoiceNo: 'SPNET-2611-2276',
      custId: '15000',
      customerName: 'Seam',
      customerMobile: '01744755095',
      packageName: '30Mbps',
      amount: 400,
      method: 'Cash',
      paymentDate: REF_DATE,
      extendDays: 30,
      previousExpDate: '2026-11-25',
      newExpDate: '2026-12-25',
      receivedBy: 'Abdul Kader',
      receivedById: 'emp-admin',
      createdAt: '2026-11-28T09:00:00Z',
    },
  ];

  const dash = calculateDashboardMetrics(customers, receipts, REF_DATE);
  assert.equal(dash.totalNetBill, 1525);
  assert.equal(dash.myRevenue, 763);
  assert.equal(dash.receivedGrossMoney, 400);
  assert.equal(dash.receivedMoney, 200);
  assert.equal(dash.totalDue, 1125);
  assert.equal(dash.dueCustomerCount, 2);
  assert.equal(dash.expiredCount, 1);
  assert.equal(dash.bucketCounts.today, 1);

  const paid = calculatePaidMetrics(customers, receipts, REF_DATE);
  assert.equal(paid.paidCustomersCount, 1);
  assert.equal(paid.paidBillsTotal, 400);
  assert.equal(paid.totalReceiptsCount, 1);
  assert.equal(paid.todayCollectedAmount, 400);
});

test('merged receivedMoney tracks running month paid bills only (50% share) while totalDue stays 100%', () => {
  const customers: Customer[] = [
    {
      id: 'c1',
      custId: '20001',
      name: 'Paid User Nov',
      mobile: '01700000001',
      packageName: '50 Mbps',
      netBill: 12000,
      balance: 0,
      expDate: '2026-12-25',
      lastPaymentDate: '2026-11-20',
      status: 'Active',
      updatedAt: '2026-11-28T00:00:00Z',
    },
    {
      id: 'c2',
      custId: '20002',
      name: 'Due User',
      mobile: '01700000002',
      packageName: '50 Mbps',
      netBill: 8000,
      balance: -8000,
      expDate: '2026-11-27',
      status: 'Expired',
      updatedAt: '2026-11-28T00:00:00Z',
    },
    {
      id: 'c3',
      custId: '20003',
      name: 'Prior Month Payer Oct',
      mobile: '01700000003',
      packageName: '50 Mbps',
      netBill: 5000,
      balance: 0,
      expDate: '2026-12-05',
      lastPaymentDate: '2026-10-28',
      status: 'Active',
      updatedAt: '2026-10-28T00:00:00Z',
    },
  ];
  // In November (REF_DATE = 2026-11-28), only Nov-paid c1 counts toward receivedMoney (not Oct-paid c3)
  const dash = calculateDashboardMetrics(customers, [], REF_DATE);
  assert.equal(dash.totalNetBill, 25000);
  assert.equal(dash.myRevenue, 12500);
  assert.equal(dash.receivedGrossMoney, 12000);
  assert.equal(dash.receivedMoney, 6000);
  assert.equal(dash.receivedCustomerCount, 1);
  assert.equal(dash.totalDue, 8000);

  // In December (2026-12-06), Nov-paid c1 should NOT count in December unless they pay in December
  const decBeforePay = calculateDashboardMetrics(customers, [], '2026-12-06');
  assert.equal(decBeforePay.receivedGrossMoney, 0);
  assert.equal(decBeforePay.receivedMoney, 0);
  assert.equal(decBeforePay.receivedCustomerCount, 0);

  // One December receipt for c2 (8000) + one December upload payment on c1 (12000) -> 20000 gross / 10000 My Revenue
  // Matching receipt + lastPaymentDate on c2 must NOT double count
  const decReceipts: PaymentReceipt[] = [
    {
      id: 'r-dec-1',
      invoiceNo: 'SPNET-2612-1001',
      custId: '20002',
      customerName: 'Due User',
      customerMobile: '01700000002',
      packageName: '50 Mbps',
      amount: 8000,
      method: 'bKash',
      paymentDate: '2026-12-06',
      extendDays: 30,
      previousExpDate: '2026-11-27',
      newExpDate: '2027-01-05',
      receivedBy: 'Admin',
      receivedById: 'emp-admin',
      createdAt: '2026-12-06T09:00:00Z',
    },
  ];
  const decUpdatedCustomers: Customer[] = [
    { ...customers[0], lastPaymentDate: '2026-12-04', expDate: '2027-01-04' },
    { ...customers[1], balance: 0, lastPaymentDate: '2026-12-06', expDate: '2027-01-05', status: 'Active' },
    customers[2],
  ];
  const decAfterPay = calculateDashboardMetrics(decUpdatedCustomers, decReceipts, '2026-12-06');
  assert.equal(decAfterPay.receivedGrossMoney, 20000);
  assert.equal(decAfterPay.receivedMoney, 10000);
  assert.equal(decAfterPay.receivedCustomerCount, 2);
});

test('December My Revenue includes active paid customers expiring in January even without explicit lastPaymentDate', () => {
  const customers: Customer[] = [
    {
      id: 'd1',
      custId: '30001',
      name: 'Dec Paid Jan Exp (No PayDate)',
      mobile: '01711000011',
      packageName: '50 Mbps',
      netBill: 2000,
      balance: 0,
      expDate: '2027-01-05',
      status: 'Active',
      updatedAt: '2026-12-05T00:00:00Z',
    },
    {
      id: 'd2',
      custId: '30002',
      name: 'Dec Paid Jan Exp (Stale Nov PayDate)',
      mobile: '01711000012',
      packageName: '50 Mbps',
      netBill: 1755,
      balance: 0,
      expDate: '2027-01-10',
      lastPaymentDate: '2026-11-10',
      status: 'Active',
      updatedAt: '2026-12-06T00:00:00Z',
    },
    {
      id: 'd3',
      custId: '30003',
      name: 'Nov Paid Dec Exp (Excluded from Dec)',
      mobile: '01711000013',
      packageName: '30 Mbps',
      netBill: 525,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      updatedAt: '2026-11-25T00:00:00Z',
    },
    {
      id: 'd4',
      custId: '30004',
      name: 'Nov 2-Month Receipt Jan Exp (Excluded from Dec)',
      mobile: '01711000014',
      packageName: '50 Mbps',
      netBill: 1000,
      balance: 0,
      expDate: '2027-01-14',
      lastPaymentDate: '2026-11-15',
      status: 'Active',
      updatedAt: '2026-11-15T00:00:00Z',
    },
  ];

  const receipts: PaymentReceipt[] = [
    {
      id: 'r-2m',
      invoiceNo: 'SPNET-2611-9001',
      custId: '30004',
      customerName: 'Nov 2-Month Receipt Jan Exp (Excluded from Dec)',
      customerMobile: '01711000014',
      packageName: '50 Mbps',
      amount: 2000,
      method: 'Cash',
      paymentDate: '2026-11-15',
      extendDays: 60,
      previousExpDate: '2026-11-15',
      newExpDate: '2027-01-14',
      receivedBy: 'Admin',
      receivedById: 'emp-admin',
      createdAt: '2026-11-15T10:00:00Z',
    },
  ];

  const dash = calculateDashboardMetrics(customers, receipts, '2026-12-06');
  assert.equal(dash.receivedGrossMoney, 3755);
  assert.equal(dash.receivedMoney, 1878);
  assert.equal(dash.receivedCustomerCount, 2);

  // Explicit verification of inferred payment-ago labels for Google Sheet rows without lastPaymentDate
  assert.equal(
    getCustomerPaymentAgoLabel(
      { custId: '15000', balance: 0, status: 'Active', expDate: '2027-01-04' },
      '2026-12-07'
    )?.bengali,
    'পেমেন্ট করেছে ৩ দিন আগে'
  );
  assert.equal(
    getCustomerPaymentAgoLabel(
      { custId: '15020', balance: 0, status: 'Active', expDate: '2027-01-02' },
      '2026-12-07'
    )?.bengali,
    'পেমেন্ট করেছে ৫ দিন আগে'
  );
});

test('balance 0 shows as Paid until expiry date, while negative balance (-525) shows as Due', () => {
  const paidBeforeExpiry: Customer = {
    id: 'p1',
    custId: '15050',
    name: 'Active Paid',
    mobile: '01700000050',
    packageName: '50 Mbps',
    netBill: 525,
    balance: 0,
    expDate: '2026-12-10',
    status: 'Active',
    updatedAt: '2026-11-28T00:00:00Z',
  };
  const paidOnExpiryDay: Customer = {
    ...paidBeforeExpiry,
    id: 'p2',
    custId: '15051',
    expDate: REF_DATE,
  };
  const expiredZeroBalance: Customer = {
    ...paidBeforeExpiry,
    id: 'p3',
    custId: '15052',
    expDate: '2026-11-27',
  };
  const dueNegativeBalance: Customer = {
    ...paidBeforeExpiry,
    id: 'p4',
    custId: '15053',
    balance: -525,
    expDate: '2026-12-10',
  };

  assert.equal(isCustomerPaid(paidBeforeExpiry, REF_DATE), true);
  assert.equal(getCustomerDueAmount(paidBeforeExpiry), 0);

  assert.equal(isCustomerPaid(paidOnExpiryDay, REF_DATE), true);
  assert.equal(getCustomerDueAmount(paidOnExpiryDay), 0);

  // Once expiry passes, balance 0 is no longer counted as Paid
  assert.equal(isCustomerPaid(expiredZeroBalance, REF_DATE), false);
  assert.equal(getCustomerDueAmount(expiredZeroBalance), 0);

  // Negative balance (-525) is strictly Due, never Paid
  assert.equal(isCustomerPaid(dueNegativeBalance, REF_DATE), false);
  assert.equal(getCustomerDueAmount(dueNegativeBalance), 525);

  const paidMetrics = calculatePaidMetrics(
    [paidBeforeExpiry, paidOnExpiryDay, expiredZeroBalance, dueNegativeBalance],
    [],
    REF_DATE
  );
  assert.equal(paidMetrics.paidCustomersCount, 2);
  assert.equal(paidMetrics.paidBillsTotal, 1050);
});

test('getPaymentAgoLabel formats Bengali payment-age status (e.g. paid 27 Nov, updated 30 Nov => ৩ দিন আগে)', () => {
  const threeDaysAgo = getPaymentAgoLabel('2026-11-27', '2026-11-30');
  assert.ok(threeDaysAgo);
  assert.equal(threeDaysAgo.daysAgo, 3);
  assert.equal(threeDaysAgo.bengali, 'পেমেন্ট করেছে ৩ দিন আগে');
  assert.equal(threeDaysAgo.short, 'Paid 3d ago');
  assert.equal(threeDaysAgo.dateFormatted, '27 November 2026');

  const today = getPaymentAgoLabel('2026-11-30', '2026-11-30');
  assert.ok(today);
  assert.equal(today.daysAgo, 0);
  assert.equal(today.bengali, 'আজ পেমেন্ট করেছে');

  const yesterday = getPaymentAgoLabel('2026-11-29', '2026-11-30');
  assert.ok(yesterday);
  assert.equal(yesterday.daysAgo, 1);
  assert.equal(yesterday.bengali, 'পেমেন্ট করেছে ১ দিন আগে');

  assert.equal(getPaymentAgoLabel(undefined, '2026-11-30'), null);
  assert.equal(subtractCalendarMonths('2026-12-27', 1), '2026-11-27');
  assert.equal(subtractCalendarMonths('2026-03-31', 1), '2026-02-28');
});

test('30-day automatic নিউ কানেকশন tag stays active for 30 days and auto-expires on day 31', () => {
  const createdOn = '2026-12-06';
  const until = addDaysToISO(createdOn, DEFAULT_NEW_CONNECTION_DAYS); // 2027-01-05
  const tagged = { newConnectionUntil: until };

  assert.equal(isNewConnectionCustomer(tagged, createdOn), true);
  assert.equal(getNewConnectionRemainingDays(tagged, createdOn), 30);

  // Day 15
  assert.equal(isNewConnectionCustomer(tagged, '2026-12-21'), true);
  assert.equal(getNewConnectionRemainingDays(tagged, '2026-12-21'), 15);

  // Day 30 (last active day)
  assert.equal(isNewConnectionCustomer(tagged, '2027-01-05'), true);
  assert.equal(getNewConnectionRemainingDays(tagged, '2027-01-05'), 0);

  // Day 31 (auto-expired)
  assert.equal(isNewConnectionCustomer(tagged, '2027-01-06'), false);
  assert.equal(getNewConnectionRemainingDays(tagged, '2027-01-06'), null);

  // Untagged customer
  assert.equal(isNewConnectionCustomer({}, createdOn), false);
});

test('buildNoticeTickerItems includes expired and due non-disabled customers sorted urgently', () => {
  const customers: Customer[] = [
    {
      id: '1',
      custId: '15001',
      name: 'Paid Safe',
      mobile: '01711000001',
      packageName: '50 Mbps',
      netBill: 525,
      balance: 0,
      expDate: '2026-12-25',
      status: 'Active',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: '2',
      custId: '15050',
      name: 'Insan',
      mobile: '01711000002',
      packageName: '30 Mbps',
      netBill: 525,
      balance: -525,
      expDate: '2026-12-06',
      status: 'Active',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: '3',
      custId: '15012',
      name: 'Sakib',
      mobile: '01711000003',
      packageName: '30 Mbps',
      netBill: 525,
      balance: -525,
      expDate: '2026-11-28',
      status: 'Expired',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: '4',
      custId: '15099',
      name: 'Disabled User',
      mobile: '01711000099',
      packageName: '30 Mbps',
      netBill: 525,
      balance: -525,
      expDate: '2026-11-20',
      status: 'Disabled',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  const items = buildNoticeTickerItems(customers, '2026-12-06');
  assert.equal(items.length, 2);
  assert.equal(items[0].name, 'Sakib');
  assert.equal(items[0].isExpired, true);
  assert.equal(items[0].statusText, 'Expired & Due ৳ 525');
  assert.equal(items[1].name, 'Insan');
  assert.equal(items[1].isExpired, false);
  assert.equal(items[1].statusText, 'Due ৳ 525');
});

test('sortCustomersByExpiryAsc orders customers serially from earliest expiry date onward (e.g. 7 Dec -> 8 Dec -> 2 Jan)', () => {
  const unsorted = [
    { custId: '15025', expDate: '2027-01-05' },
    { custId: '15009', expDate: '2026-12-09' },
    { custId: '15008', expDate: '2026-12-08' },
    { custId: '15012', expDate: '2026-11-28' },
    { custId: '15007', expDate: '2026-12-07' },
    { custId: '15002', expDate: '2026-12-08' },
  ];
  const sorted = sortCustomersByExpiryAsc(unsorted);
  assert.deepEqual(
    sorted.map((x) => `${x.expDate}:${x.custId}`),
    [
      '2026-11-28:15012',
      '2026-12-07:15007',
      '2026-12-08:15002',
      '2026-12-08:15008',
      '2026-12-09:15009',
      '2027-01-05:15025',
    ]
  );
});
