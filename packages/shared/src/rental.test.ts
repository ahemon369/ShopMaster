import { describe, expect, it } from 'vitest';
import {
  formatContractDate,
  formatContractPeriod,
  leaseExpiryBucket,
  leaseRenewalPeriod,
  daysBetweenDates,
  addDaysToDate,
  leaseCoversMonth,
  applyRentIncrease,
  addYearsToDate,
  defaultNextIncreaseDate,
  parseRentPeriod,
  rentDueDate,
  rentInvoiceTotals,
  lateFeePoisha,
  isLateFeeDue,
} from './rental';

describe('rentInvoiceTotals', () => {
  it('rent + utilities, partial payment leaves exact due', () => {
    const totals = rentInvoiceTotals({
      rentPoisha: 1_500_000, // ৳15,000
      chargePoishaList: [50_000, 120_050], // gas ৳500 + electricity ৳1,200.50
      paidPoisha: 1_000_000,
    });
    expect(totals.totalPoisha).toBe(1_670_050);
    expect(totals.duePoisha).toBe(670_050);
    expect(totals.status).toBe('PARTIAL');
  });

  it('unpaid and fully paid statuses, overpay clamped', () => {
    expect(
      rentInvoiceTotals({ rentPoisha: 100_000, chargePoishaList: [], paidPoisha: 0 }).status,
    ).toBe('UNPAID');
    const paid = rentInvoiceTotals({
      rentPoisha: 100_000,
      chargePoishaList: [],
      paidPoisha: 150_000,
    });
    expect(paid.status).toBe('PAID');
    expect(paid.paidPoisha).toBe(100_000);
    expect(paid.duePoisha).toBe(0);
  });
});

describe('rent periods', () => {
  it('clamps due day to month end (Feb)', () => {
    expect(rentDueDate(2027, 2, 31)).toBe('2027-02-28');
    expect(rentDueDate(2026, 12, 5)).toBe('2026-12-05');
  });

  it('parses periods and rejects invalid', () => {
    expect(parseRentPeriod('2026-12')).toEqual({ year: 2026, month: 12 });
    expect(parseRentPeriod('2026-13')).toBeNull();
    expect(parseRentPeriod('Dec 2026')).toBeNull();
  });

  it('lease coverage overlaps month boundaries', () => {
    expect(leaseCoversMonth('2026-12-15', null, 2026, 12)).toBe(true);
    expect(leaseCoversMonth('2027-01-01', null, 2026, 12)).toBe(false);
    expect(leaseCoversMonth('2026-01-01', '2026-11-30', 2026, 12)).toBe(false);
    expect(leaseCoversMonth('2026-01-01', '2026-12-01', 2026, 12)).toBe(true);
  });
});

describe('contract dates (Qatar paper style)', () => {
  it('formats ordinal uppercase dates and periods', () => {
    expect(formatContractDate('2026-12-01')).toBe('01st DECEMBER 2026');
    expect(formatContractDate('2027-11-30')).toBe('30th NOVEMBER 2027');
    expect(formatContractDate('2027-01-02')).toBe('02nd JANUARY 2027');
    expect(formatContractDate('2027-01-03')).toBe('03rd JANUARY 2027');
    expect(formatContractDate('2027-01-11')).toBe('11th JANUARY 2027');
    expect(formatContractDate('2027-01-21')).toBe('21st JANUARY 2027');
    expect(formatContractDate(null)).toBe('');
    expect(formatContractDate('01/12/2026')).toBe('');
    expect(formatContractPeriod('2026-12-01', '2027-11-30')).toBe(
      '01st DECEMBER 2026 to 30th NOVEMBER 2027',
    );
    expect(formatContractPeriod('2026-12-01', null)).toBe('from 01st DECEMBER 2026');
  });
});

describe('lease expiry + renewal (Step 2)', () => {
  it('buckets 30/60/90 and expired', () => {
    expect(leaseExpiryBucket(-1)).toBe(0);
    expect(leaseExpiryBucket(0)).toBe(30);
    expect(leaseExpiryBucket(30)).toBe(30);
    expect(leaseExpiryBucket(31)).toBe(60);
    expect(leaseExpiryBucket(60)).toBe(60);
    expect(leaseExpiryBucket(61)).toBe(90);
    expect(leaseExpiryBucket(90)).toBe(90);
    expect(leaseExpiryBucket(91)).toBeNull();
  });
  it('renewal starts day after end, same length', () => {
    expect(leaseRenewalPeriod('2026-12-01', '2027-11-30')).toEqual({
      startDate: '2027-12-01',
      endDate: '2028-11-29',
    });
    expect(leaseRenewalPeriod('2026-01-01', null)).toBeNull();
    expect(daysBetweenDates('2026-12-30', '2027-01-29')).toBe(30);
    expect(addDaysToDate('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('rent increase schedule (Step 5)', () => {
  it('applies once on the date, compounds catch-up, pushes +1yr', () => {
    expect(addYearsToDate('2024-02-29', 1)).toBe('2025-02-28');
    expect(defaultNextIncreaseDate('2026-12-01')).toBe('2027-12-01');
    // Not yet due
    expect(
      applyRentIncrease({
        rentPoisha: 350_000,
        annualIncreasePercent: 5,
        nextIncreaseDate: '2027-12-01',
        today: '2026-12-30',
      }),
    ).toEqual({ applied: 0, rentPoisha: 350_000, nextIncreaseDate: '2027-12-01' });
    // Due today: 3500 -> 3675
    expect(
      applyRentIncrease({
        rentPoisha: 350_000,
        annualIncreasePercent: 5,
        nextIncreaseDate: '2026-12-30',
        today: '2026-12-30',
      }),
    ).toEqual({ applied: 1, rentPoisha: 367_500, nextIncreaseDate: '2027-12-30' });
    // Two missed years compound: 10000 -> 11000 -> 12100
    expect(
      applyRentIncrease({
        rentPoisha: 1_000_000,
        annualIncreasePercent: 10,
        nextIncreaseDate: '2024-06-01',
        today: '2026-12-30',
      }),
    ).toEqual({ applied: 3, rentPoisha: 1_331_000, nextIncreaseDate: '2027-06-01' });
    // No schedule
    expect(
      applyRentIncrease({
        rentPoisha: 100,
        annualIncreasePercent: 0,
        nextIncreaseDate: '2020-01-01',
        today: '2026-12-30',
      }).applied,
    ).toBe(0);
  });
});

describe('rentalProfitTotals (Step 6 owner profit)', () => {
  it('net = collected - maintenance, collection rate 1dp', async () => {
    const { rentalProfitTotals } = await import('./rental');
    const row = rentalProfitTotals({
      billedPoisha: 700_000, // 7,000
      collectedPoisha: 350_000,
      duePoisha: 350_000,
      maintenancePoisha: 50_000,
    });
    expect(row.netPoisha).toBe(300_000);
    expect(row.collectionRatePercent).toBe(50);
  });

  it('old-dues collection can exceed 100%; zero billed is safe; negatives clamp', async () => {
    const { rentalProfitTotals } = await import('./rental');
    expect(
      rentalProfitTotals({
        billedPoisha: 100_000,
        collectedPoisha: 150_000,
        duePoisha: 0,
        maintenancePoisha: 0,
      }).collectionRatePercent,
    ).toBe(150);
    const zero = rentalProfitTotals({
      billedPoisha: 0,
      collectedPoisha: -5,
      duePoisha: -1,
      maintenancePoisha: 20_000,
    });
    expect(zero.collectionRatePercent).toBe(0);
    expect(zero.collectedPoisha).toBe(0);
    expect(zero.netPoisha).toBe(-20_000);
  });
});

describe('late fee (Step 8)', () => {
  it('flat wins over percent; percent of rent; zero = off', () => {
    expect(lateFeePoisha({ rentPoisha: 350_000, percent: 5, flatPoisha: 10_000 })).toBe(10_000);
    expect(lateFeePoisha({ rentPoisha: 350_000, percent: 5, flatPoisha: 0 })).toBe(17_500);
    expect(lateFeePoisha({ rentPoisha: 350_000, percent: 0, flatPoisha: 0 })).toBe(0);
  });
  it('grace days: due on the last grace day is not late yet', () => {
    expect(isLateFeeDue('2026-12-01', '2026-12-06', 5)).toBe(false);
    expect(isLateFeeDue('2026-12-01', '2026-12-07', 5)).toBe(true);
    expect(isLateFeeDue('2026-12-01', '2026-12-02', 0)).toBe(true);
    expect(isLateFeeDue('2026-12-01', '2026-12-01', 0)).toBe(false);
  });
});

describe('bulk WhatsApp reminder message (Step 10)', () => {
  it('single month with company, unit, invoice and due date', async () => {
    const { rentReminderMessage, rentPeriodLabel } = await import('./rental');
    expect(rentPeriodLabel(2026, 12)).toBe('December 2026');
    const msg = rentReminderMessage({
      tenantName: 'Shopon Mama',
      companyName: 'FUTURE VISION CLEANING AND HOSPITALITY W.L.L',
      unitLabel: 'Villa 75',
      dueAmountText: 'QAR 3,500.00',
      periods: ['December 2026'],
      invoiceNumbers: ['RENT-000002'],
      oldestDueDate: '2026-12-30',
    });
    expect(msg).toContain('Shopon Mama');
    expect(msg).toContain('QAR 3,500.00 for December 2026 (Villa 75)');
    expect(msg).toContain('RENT-000002');
    expect(msg).toContain('2026-12-30');
    expect(msg).toContain('FUTURE VISION');
  });

  it('multiple months joined; optional parts omitted cleanly', async () => {
    const { rentReminderMessage } = await import('./rental');
    const msg = rentReminderMessage({
      tenantName: 'Karim',
      companyName: '',
      dueAmountText: '৳15,000.00',
      periods: ['November 2026', 'December 2026', 'January 2027'],
    });
    expect(msg).toContain('November 2026, December 2026 and January 2027');
    expect(msg).not.toContain('Invoice:');
    expect(msg.endsWith('Thank you.')).toBe(true);
  });
});
