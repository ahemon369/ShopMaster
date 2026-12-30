'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  ExternalLink,
  FileText,
  MessageCircle,
  Pencil,
  Printer,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useState } from 'react';
import {
  formatContractDate,
  formatContractPeriod,
  formatMoneyAmount,
  moneyInWords,
  normalizeCurrency,
} from '@shopmaster/shared';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  api,
  type RentalDepositTransactionType,
  type RentalDocumentType,
  type RentalLease,
  type RentalLeaseContract,
  type RentalPortalLinkStatus,
  type RentInvoice,
} from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';
import { buildRentReceiptHtml, type RentReceiptFormat } from '@/lib/rent-receipt';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const cardClass = 'rounded-xl border p-3';

type Tab = 'overview' | 'properties' | 'tenants' | 'rent' | 'cheques' | 'profit' | 'reminders';

function statusClass(status: string): string {
  switch (status) {
    case 'PAID':
    case 'CLEARED':
    case 'VACANT':
    case 'ACTIVE':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'PARTIAL':
    case 'PENDING':
    case 'DEPOSITED':
    case 'OCCUPIED':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200';
    case 'VOID':
    case 'CANCELLED':
    case 'ENDED':
      return 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
    default:
      return 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200';
  }
}

function dhakaPeriod(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .slice(0, 7);
}
function dhakaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
}
function dhakaMonthRange(monthOffset = 0): { from: string; to: string } {
  const [y, m] = dhakaPeriod().split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1 + monthOffset, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}
function dhakaYearRange(): { from: string; to: string } {
  const year = dhakaToday().slice(0, 4);
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}
function esc(value: string | null | undefined): string {
  return (value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export default function RentalPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('overview');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState(dhakaPeriod());
  const [profitRange, setProfitRange] = useState(() => dhakaMonthRange());
  const [profitPropertyId, setProfitPropertyId] = useState('');
  const [reminderFilter, setReminderFilter] = useState('');
  const [reminderSelected, setReminderSelected] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState('');
  const [dueOnly, setDueOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<RentInvoice | null>(null);
  const [editingLease, setEditingLease] = useState<RentalLease | null>(null);
  const [renewingLease, setRenewingLease] = useState<RentalLease | null>(null);
  const [renewRent, setRenewRent] = useState('');
  const [depositLease, setDepositLease] = useState<RentalLease | null>(null);
  const [portalLease, setPortalLease] = useState<RentalLease | null>(null);
  const [portalStatus, setPortalStatus] = useState<RentalPortalLinkStatus | null>(null);
  const [portalUrl, setPortalUrl] = useState('');
  const [depositForm, setDepositForm] = useState({
    type: 'REFUND' as Exclude<RentalDepositTransactionType, 'TRANSFER'>,
    amount: '',
    method: 'CASH' as 'CASH' | 'BANK',
    rentInvoiceId: '',
    reference: '',
    note: '',
  });
  const [editLeaseForm, setEditLeaseForm] = useState({
    startDate: '',
    endDate: '',
    monthlyRent: '',
    dueDay: '',
    advanceAmount: '',
    securityDepositAmount: '',
    kahramaaIncluded: false,
    annualIncreasePercent: '',
    nextIncreaseDate: '',
  });

  const summary = useQuery({
    queryKey: ['rental-summary', period],
    queryFn: () => api.rentalSummary(period),
    enabled: ready,
  });
  const properties = useQuery({
    queryKey: ['rental-properties'],
    queryFn: api.rentalProperties,
    enabled: ready,
  });
  const units = useQuery({
    queryKey: ['rental-units'],
    queryFn: () => api.rentalUnits(),
    enabled: ready,
  });
  const tenants = useQuery({
    queryKey: ['rental-tenants'],
    queryFn: api.rentalTenants,
    enabled: ready,
  });
  const leases = useQuery({
    queryKey: ['rental-leases'],
    queryFn: () => api.rentalLeases(),
    enabled: ready,
  });
  const invoices = useQuery({
    queryKey: ['rent-invoices', statusFilter, dueOnly, search],
    queryFn: () =>
      api.rentInvoices({
        ...(statusFilter ? { status: statusFilter } : {}),
        dueOnly,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    enabled: ready,
  });
  const documents = useQuery({
    queryKey: ['rental-documents'],
    queryFn: () => api.rentalDocuments(),
    enabled: ready,
  });
  const cheques = useQuery({
    queryKey: ['rent-cheques'],
    queryFn: () => api.rentCheques(),
    enabled: ready,
  });
  const maintenance = useQuery({
    queryKey: ['rental-maintenance'],
    queryFn: () => api.rentalMaintenance(),
    enabled: ready,
  });
  const profit = useQuery({
    queryKey: ['rental-profit', profitRange.from, profitRange.to, profitPropertyId],
    queryFn: () =>
      api.rentalProfitReport({
        from: profitRange.from,
        to: profitRange.to,
        ...(profitPropertyId ? { propertyId: profitPropertyId } : {}),
      }),
    enabled: ready && tab === 'profit',
  });
  const reminders = useQuery({
    queryKey: ['rental-reminders', reminderFilter],
    queryFn: () => api.rentalReminders(reminderFilter || undefined),
    enabled: ready && tab === 'reminders',
  });

  // Business currency (Settings): BDT default, QAR for Qatar re-rent.
  // Display only — amounts are stored as-is, never converted.
  const currency = normalizeCurrency(summary.data?.currency ?? invoices.data?.currency);
  const money = (value: string | number) => formatMoneyAmount(value, currency);
  const idLabel = currency === 'QAR' ? t('rental.qatarId') : t('rental.nid');
  const idShort = currency === 'QAR' ? 'Qatar ID' : 'NID';
  const chargeTypeLabel = (type: string) =>
    type === 'GAS'
      ? t('rental.chargeGas')
      : type === 'WATER'
        ? t('rental.chargeWater')
        : type === 'ELECTRICITY'
          ? t('rental.chargeElectricity')
          : type === 'KAHRAMAA'
            ? t('rental.chargeKahramaa')
            : type === 'LATE_FEE'
              ? t('rental.chargeLateFee')
              : t('rental.chargeOther');

  const depositTypeLabel = (type: string) =>
    type === 'REFUND'
      ? t('rental.depositRefund')
      : type === 'ADJUSTMENT'
        ? t('rental.depositAdjust')
        : type === 'DEDUCTION'
          ? t('rental.depositDeduction')
          : t('rental.depositTransfer');

  const invalidate = () => {
    for (const key of [
      'rental-summary',
      'rental-properties',
      'rental-units',
      'rental-tenants',
      'rental-leases',
      'rental-documents',
      'rent-invoices',
      'rent-cheques',
      'rental-maintenance',
      'rental-profit',
      'rental-reminders',
    ]) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  const done = (message: string) => () => {
    setNotice(message);
    setError(null);
    invalidate();
  };
  const fail = (e: Error) => setError(e.message);
  const mutation = <T,>(fn: (input: T) => Promise<unknown>, message?: string) =>
    useMutation({
      mutationFn: fn,
      onSuccess: done(message ?? t('rental.saved')),
      onError: fail,
    });

  // Forms (simple controlled state per form)
  const [propertyForm, setPropertyForm] = useState({
    name: '',
    address: '',
    buildingNo: '',
    zone: '',
    street: '',
    eleNo: '',
    area: '',
  });
  const [unitForm, setUnitForm] = useState({
    propertyId: '',
    name: '',
    floor: '',
    propertyType: '',
    monthlyRent: '',
  });
  const [tenantForm, setTenantForm] = useState({ name: '', phone: '', nid: '', address: '' });
  const [leaseForm, setLeaseForm] = useState({
    unitId: '',
    rentalTenantId: '',
    startDate: dhakaToday(),
    endDate: '',
    monthlyRent: '',
    dueDay: '5',
    advanceAmount: '',
    securityDepositAmount: '',
    kahramaaIncluded: false,
    annualIncreasePercent: '',
    nextIncreaseDate: '',
  });
  const [collectForm, setCollectForm] = useState({ amount: '', method: 'CASH' });
  const [chargeForm, setChargeForm] = useState({
    type: 'ELECTRICITY' as 'GAS' | 'WATER' | 'ELECTRICITY' | 'KAHRAMAA' | 'OTHER',
    amount: '',
    label: '',
  });
  const [documentForm, setDocumentForm] = useState({
    rentalTenantId: '',
    leaseId: '',
    propertyId: '',
    type: 'QATAR_ID' as RentalDocumentType,
    name: '',
  });
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [chequeForm, setChequeForm] = useState({
    leaseId: '',
    rentInvoiceId: '',
    bankName: '',
    chequeNo: '',
    amount: '',
    dueDate: dhakaToday(),
  });
  const [maintenanceForm, setMaintenanceForm] = useState({
    propertyId: '',
    unitId: '',
    title: '',
    amount: '',
  });

  const createProperty = mutation(() =>
    api.createRentalProperty({
      name: propertyForm.name,
      ...(propertyForm.address.trim() ? { address: propertyForm.address.trim() } : {}),
      ...(propertyForm.buildingNo.trim() ? { buildingNo: propertyForm.buildingNo.trim() } : {}),
      ...(propertyForm.zone.trim() ? { zone: propertyForm.zone.trim() } : {}),
      ...(propertyForm.street.trim() ? { street: propertyForm.street.trim() } : {}),
      ...(propertyForm.eleNo.trim() ? { eleNo: propertyForm.eleNo.trim() } : {}),
      ...(propertyForm.area.trim() ? { area: propertyForm.area.trim() } : {}),
    }),
  );
  const createUnit = mutation(() =>
    api.createRentalUnit({
      propertyId: unitForm.propertyId || properties.data?.items[0]?.id || '',
      name: unitForm.name,
      ...(unitForm.floor.trim() ? { floor: unitForm.floor.trim() } : {}),
      ...(unitForm.propertyType.trim() ? { propertyType: unitForm.propertyType.trim() } : {}),
      monthlyRent: Number(unitForm.monthlyRent) || 0,
    }),
  );
  const createTenant = mutation(() =>
    api.createRentalTenant({
      name: tenantForm.name,
      phone: tenantForm.phone,
      ...(tenantForm.nid.trim() ? { nid: tenantForm.nid.trim() } : {}),
      ...(tenantForm.address.trim() ? { address: tenantForm.address.trim() } : {}),
    }),
  );
  const createLease = mutation(() =>
    api.createRentalLease({
      unitId: leaseForm.unitId,
      rentalTenantId: leaseForm.rentalTenantId,
      startDate: leaseForm.startDate,
      ...(leaseForm.endDate ? { endDate: leaseForm.endDate } : {}),
      ...(leaseForm.monthlyRent ? { monthlyRent: Number(leaseForm.monthlyRent) } : {}),
      dueDay: Number(leaseForm.dueDay) || 5,
      ...(leaseForm.advanceAmount ? { advanceAmount: Number(leaseForm.advanceAmount) } : {}),
      ...(leaseForm.securityDepositAmount
        ? { securityDepositAmount: Number(leaseForm.securityDepositAmount) }
        : {}),
      kahramaaIncluded: leaseForm.kahramaaIncluded,
      ...(leaseForm.annualIncreasePercent
        ? { annualIncreasePercent: Number(leaseForm.annualIncreasePercent) }
        : {}),
      ...(leaseForm.nextIncreaseDate ? { nextIncreaseDate: leaseForm.nextIncreaseDate } : {}),
    }),
  );
  const endLease = mutation((id: string) => api.endRentalLease(id));
  const updateLease = useMutation({
    mutationFn: () =>
      api.updateRentalLease(editingLease!.id, {
        startDate: editLeaseForm.startDate,
        ...(editLeaseForm.endDate ? { endDate: editLeaseForm.endDate } : {}),
        monthlyRent: Number(editLeaseForm.monthlyRent),
        dueDay: Number(editLeaseForm.dueDay),
        advanceAmount: Number(editLeaseForm.advanceAmount) || 0,
        securityDepositAmount: Number(editLeaseForm.securityDepositAmount) || 0,
        kahramaaIncluded: editLeaseForm.kahramaaIncluded,
        annualIncreasePercent: Number(editLeaseForm.annualIncreasePercent) || 0,
        ...(editLeaseForm.nextIncreaseDate
          ? { nextIncreaseDate: editLeaseForm.nextIncreaseDate }
          : {}),
      }),
    onSuccess: () => {
      setEditingLease(null);
      done(t('rental.saved'))();
    },
    onError: fail,
  });
  const openEditLease = (lease: RentalLease) => {
    setEditingLease(lease);
    setEditLeaseForm({
      startDate: lease.startDate ?? '',
      endDate: lease.endDate ?? '',
      monthlyRent: lease.monthlyRent,
      dueDay: String(lease.dueDay),
      advanceAmount: lease.advanceAmount,
      securityDepositAmount: lease.securityDepositAmount,
      kahramaaIncluded: lease.kahramaaIncluded,
      annualIncreasePercent: String(lease.annualIncreasePercent ?? 0),
      nextIncreaseDate: lease.nextIncreaseDate ?? '',
    });
  };
  const renewLease = useMutation({
    mutationFn: () =>
      api.renewRentalLease(renewingLease!.id, {
        ...(renewRent ? { monthlyRent: Number(renewRent) } : {}),
      }),
    onSuccess: () => {
      setRenewingLease(null);
      done(t('rental.saved'))();
    },
    onError: fail,
  });
  const openRenewLease = (lease: RentalLease) => {
    setRenewingLease(lease);
    setRenewRent(lease.monthlyRent);
  };
  const openDeposit = (lease: RentalLease) => {
    setDepositLease(lease);
    const firstDue = (invoices.data?.items ?? []).find(
      (invoice) => invoice.leaseId === lease.id && Number(invoice.dueAmount) > 0,
    );
    setDepositForm({
      type: 'REFUND',
      amount: lease.depositBalance ?? lease.securityDepositAmount,
      method: 'CASH',
      rentInvoiceId: firstDue?.id ?? '',
      reference: '',
      note: '',
    });
  };
  const settleDeposit = useMutation({
    mutationFn: () =>
      api.createRentalDepositTransaction(depositLease!.id, {
        type: depositForm.type,
        amount: Number(depositForm.amount),
        method: depositForm.method,
        ...(depositForm.type === 'ADJUSTMENT' ? { rentInvoiceId: depositForm.rentInvoiceId } : {}),
        ...(depositForm.reference.trim() ? { reference: depositForm.reference.trim() } : {}),
        ...(depositForm.note.trim() ? { note: depositForm.note.trim() } : {}),
      }),
    onSuccess: (result) => {
      setDepositLease((lease) =>
        lease
          ? {
              ...lease,
              depositBalance: result.depositBalance,
              depositSettledAmount: result.settledAmount,
              depositTransactions: result.transactions,
            }
          : lease,
      );
      setDepositForm((form) => ({
        ...form,
        amount: result.depositBalance,
        reference: '',
        note: '',
      }));
      done(t('rental.depositSaved'))();
    },
    onError: fail,
  });
  const openPortal = async (lease: RentalLease) => {
    setPortalLease(lease);
    setPortalUrl('');
    setPortalStatus(null);
    try {
      setPortalStatus(await api.rentalPortalLinkStatus(lease.id));
    } catch (e) {
      fail(e as Error);
    }
  };
  const generatePortal = useMutation({
    mutationFn: () => api.generateRentalPortalLink(portalLease!.id),
    onSuccess: (result) => {
      setPortalStatus(result);
      setPortalUrl(`${window.location.origin}${result.path}`);
      setNotice(t('rental.portalActive'));
      setError(null);
    },
    onError: fail,
  });
  const revokePortal = useMutation({
    mutationFn: () => api.revokeRentalPortalLink(portalLease!.id),
    onSuccess: (result) => {
      setPortalStatus(result);
      setPortalUrl('');
      setNotice(t('rental.portalInactive'));
      setError(null);
    },
    onError: fail,
  });
  const copyPortal = async () => {
    try {
      await navigator.clipboard.writeText(portalUrl);
      setNotice(t('rental.portalCopied'));
    } catch {
      setError(portalUrl);
    }
  };
  const markReminders = useMutation({
    mutationFn: (leaseIds: string[]) => api.markRentalReminders(leaseIds),
    onSuccess: (result) => {
      setReminderSelected(new Set());
      done(`${t('rental.reminderMarked')}: ${result.markedCount}`)();
    },
    onError: fail,
  });
  const copyReminderText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(t('rental.reminderCopied'));
      setError(null);
    } catch {
      setError(text);
    }
  };
  const toggleReminder = (leaseId: string, checked: boolean) => {
    setReminderSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(leaseId);
      else next.delete(leaseId);
      return next;
    });
  };
  const generate = useMutation({
    mutationFn: () => api.generateRentInvoices(period),
    onSuccess: (result) => {
      setNotice(`${t('rental.generated')}: ${result.created} (${result.period})`);
      setError(null);
      invalidate();
    },
    onError: fail,
  });
  const collect = useMutation({
    mutationFn: () =>
      api.collectRent(selected!.id, {
        amount: Number(collectForm.amount),
        method: collectForm.method,
      }),
    onSuccess: (invoice) => {
      setSelected(invoice);
      setCollectForm({ amount: '', method: 'CASH' });
      done(t('rental.saved'))();
    },
    onError: fail,
  });
  const addCharge = useMutation({
    mutationFn: () =>
      api.addRentCharge(selected!.id, {
        type: chargeForm.type,
        amount: Number(chargeForm.amount),
        ...(chargeForm.label.trim() ? { label: chargeForm.label.trim() } : {}),
      }),
    onSuccess: (invoice) => {
      setSelected(invoice);
      setChargeForm({ type: 'ELECTRICITY', amount: '', label: '' });
      done(t('rental.saved'))();
    },
    onError: fail,
  });
  const voidInvoice = mutation((id: string) => api.voidRentInvoice(id));
  const waiveLateFee = useMutation({
    mutationFn: () => api.waiveRentLateFee(selected!.id),
    onSuccess: (invoice) => {
      setSelected(invoice);
      setCollectForm({ amount: invoice.dueAmount, method: 'CASH' });
      done(t('rental.saved'))();
    },
    onError: fail,
  });
  const createMaintenance = mutation(() =>
    api.createRentalMaintenance({
      propertyId: maintenanceForm.propertyId || properties.data?.items[0]?.id || '',
      ...(maintenanceForm.unitId ? { unitId: maintenanceForm.unitId } : {}),
      title: maintenanceForm.title,
      amount: Number(maintenanceForm.amount),
    }),
  );
  const uploadDocument = useMutation({
    mutationFn: () =>
      api.uploadRentalDocument({
        file: documentFile!,
        rentalTenantId: documentForm.rentalTenantId,
        ...(documentForm.leaseId ? { leaseId: documentForm.leaseId } : {}),
        ...(documentForm.propertyId ? { propertyId: documentForm.propertyId } : {}),
        type: documentForm.type,
        ...(documentForm.name.trim() ? { name: documentForm.name.trim() } : {}),
      }),
    onSuccess: () => {
      setDocumentFile(null);
      setDocumentForm({ ...documentForm, name: '' });
      done(t('rental.documentSaved'))();
    },
    onError: fail,
  });
  const removeDocument = mutation((id: string) => api.deleteRentalDocument(id));
  const createCheque = useMutation({
    mutationFn: () =>
      api.createRentCheque({
        ...(chequeForm.rentInvoiceId
          ? { rentInvoiceId: chequeForm.rentInvoiceId }
          : chequeForm.leaseId
            ? { leaseId: chequeForm.leaseId }
            : {}),
        bankName: chequeForm.bankName,
        chequeNo: chequeForm.chequeNo,
        amount: Number(chequeForm.amount),
        dueDate: chequeForm.dueDate,
      }),
    onSuccess: () => {
      setChequeForm({ ...chequeForm, chequeNo: '', amount: '' });
      done(t('rental.saved'))();
    },
    onError: fail,
  });
  const chequeStatus = mutation(
    (input: { id: string; status: 'DEPOSITED' | 'CLEARED' | 'BOUNCED' | 'CANCELLED' }) =>
      api.setRentChequeStatus(input.id, input.status),
  );
  const removeCheque = mutation((id: string) => api.deleteRentCheque(id));
  const chequeStatusLabel = (status: string) =>
    status === 'PENDING'
      ? t('rental.chequePending')
      : status === 'DEPOSITED'
        ? t('rental.chequeDeposited')
        : status === 'CLEARED'
          ? t('rental.chequeCleared')
          : status === 'BOUNCED'
            ? t('rental.chequeBounced')
            : t('rental.chequeCancelled');
  const documentTypeLabel = (type: string) =>
    type === 'QATAR_ID'
      ? t('rental.docQatarId')
      : type === 'CONTRACT'
        ? t('rental.docContract')
        : type === 'CHEQUE'
          ? t('rental.docCheque')
          : t('rental.docOther');
  const remove = mutation((input: { kind: string; id: string }) =>
    input.kind === 'property'
      ? api.deleteRentalProperty(input.id)
      : input.kind === 'unit'
        ? api.deleteRentalUnit(input.id)
        : api.deleteRentalTenant(input.id),
  );

  const unitStatusLabel = (status: string) =>
    status === 'VACANT'
      ? t('rental.statusVacant')
      : status === 'OCCUPIED'
        ? t('rental.statusOccupied')
        : t('rental.statusMaintenance');
  const invoiceStatusLabel = (status: string) =>
    t(`rental.status${status.charAt(0)}${status.slice(1).toLowerCase()}` as I18nKey);

  const openInvoice = async (invoice: RentInvoice) => {
    setSelected(invoice);
    setCollectForm({ amount: invoice.dueAmount, method: 'CASH' });
    try {
      setSelected(await api.rentInvoice(invoice.id));
    } catch {
      // List row already has the figures.
    }
  };

  const printReceipt = (invoice: RentInvoice, format: RentReceiptFormat = 'A4') => {
    const html = buildRentReceiptHtml({
      invoice,
      company: invoice.company ?? summary.data?.company,
      currency,
      format,
      labels: {
        rentReceipt: t('receipt.rentReceipt'),
        invoice: t('rental.invoice'),
        period: t('rental.period'),
        dueDate: t('rental.dueDate'),
        receivedFrom: t('receipt.receivedFrom'),
        phone: t('rental.phone'),
        propertyUnit: t('receipt.propertyUnit'),
        description: t('receipt.description'),
        amount: t('receipt.amount'),
        rent: t('rental.rent'),
        total: t('rental.total'),
        paid: t('rental.paid'),
        due: t('rental.due'),
        status: invoiceStatusLabel(invoice.status),
        payments: t('rental.payments'),
        amountInWords: t('receipt.amountInWords'),
        receivedBy: t('receipt.receivedBy'),
        tenantSignature: t('receipt.tenantSignature'),
        thankYou: t('receipt.thankYou'),
        poweredBy: t('receipt.poweredBy'),
      },
      chargeLabel: (type, label) => label || chargeTypeLabel(type),
    });
    const win = window.open(
      '',
      '_blank',
      format === '80mm' ? 'width=420,height=700' : 'width=900,height=1100',
    );
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  };

  /** A4 tenancy contract (Qatar paper style) in a print window.
   * Full Qatar ID/NID prints here only; lists stay masked. */
  const printContract = async (leaseId: string) => {
    let contract: RentalLeaseContract;
    try {
      contract = await api.rentalLeaseContract(leaseId);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    const cur = normalizeCurrency(contract.currency);
    const fmt = (value: string | number) => formatMoneyAmount(value, cur);
    const words = (value: string) => moneyInWords(Math.round(Number(value) * 100), cur);
    const kahramaaSuffix =
      cur === 'QAR' ? (contract.kahramaaIncluded ? ' (Including Kahramaa)' : ' + Kahramaa') : '';
    const deposit = Number(contract.securityDepositAmount);
    const address = [
      contract.property.area,
      contract.unit.name,
      contract.property.buildingNo ? `Building ${contract.property.buildingNo}` : '',
      contract.property.zone ? `Zone ${contract.property.zone}` : '',
      contract.property.street ? `Street ${contract.property.street}` : '',
      contract.property.eleNo ? `ELE NO: ${contract.property.eleNo}` : '',
      contract.property.address && cur === 'BDT' ? contract.property.address : '',
    ]
      .filter(Boolean)
      .join(', ');
    const row = (label: string, value: string) =>
      `<tr><td class="label">${esc(label)}</td><td>${esc(value)}</td></tr>`;
    const footer = [
      contract.company.crNo ? `CR NO: ${contract.company.crNo}` : '',
      contract.company.phone ?? '',
      contract.company.email ?? '',
    ]
      .filter(Boolean)
      .join(' · ');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(t('rental.contract'))}</title>
<style>
  @page { size: A4; margin: 18mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 0; }
  .logo { display: block; max-height: 84px; max-width: 240px; margin: 0 auto 8px; object-fit: contain; }
  h1 { text-align: center; font-size: 22px; margin: 0 0 4px; text-transform: uppercase; }
  h2 { text-align: center; font-size: 16px; margin: 0 0 2px; }
  h3 { text-align: center; font-size: 18px; letter-spacing: 2px; margin: 14px 0 18px; text-decoration: underline; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  td { padding: 7px 8px; border-bottom: 1px solid #ccc; vertical-align: top; }
  td.label { width: 34%; font-weight: bold; }
  .sign { display: flex; justify-content: space-between; margin-top: 64px; font-size: 14px; }
  .sign div { width: 40%; border-top: 1px solid #111; padding-top: 6px; text-align: center; }
  footer { margin-top: 36px; text-align: center; font-size: 12px; color: #444; }
  @media print { body { margin: 0; } }
</style></head><body>
${contract.company.logoUrl ? `<img class="logo" src="${esc(contract.company.logoUrl)}" alt="">` : ''}
<h1>${esc(contract.company.name)}</h1>
<h2>${esc(contract.property.name)}${contract.unit.name ? ` — ${esc(contract.unit.name)}` : ''}</h2>
<h3>TENANCY CONTRACT</h3>
<table>
${row('DATE', formatContractDate(contract.contractDate))}
${row('TYPE OF PROPERTY', contract.unit.propertyType ?? '')}
${row('ADDRESS', address)}
${row('RE-RENT OWNER', contract.company.name + (contract.company.crNo ? ` (CR NO: ${contract.company.crNo})` : ''))}
${row('TENANT', contract.rentalTenant.name)}
${row(cur === 'QAR' ? 'QATAR ID' : 'NID', contract.rentalTenant.nid ?? '')}
${row('Mobile', contract.rentalTenant.phone)}
${row('PERIOD OF TENANCY', formatContractPeriod(contract.startDate, contract.endDate))}
${row('RENT', `${fmt(contract.monthlyRent)}${kahramaaSuffix}`)}
${row('RENT IN WORDS', `${words(contract.monthlyRent)}${cur === 'QAR' && !contract.kahramaaIncluded ? ' + Kahramaa' : ''}`)}
${row('DEPOSIT', deposit > 0 ? `${fmt(contract.securityDepositAmount)} (${words(contract.securityDepositAmount)})` : 'NO DEPOSIT')}
${Number(contract.advanceAmount) > 0 ? row('ADVANCE', fmt(contract.advanceAmount)) : ''}
</table>
<div class="sign"><div>RE-RENT OWNER</div><div>TENANT</div></div>
${footer ? `<footer>${esc(footer)}</footer>` : ''}
</body></html>`;
    const win = window.open('', '_blank', 'width=820,height=1000');
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  };

  const tabs: { id: Tab; labelKey: I18nKey }[] = [
    { id: 'overview', labelKey: 'rental.tabOverview' },
    { id: 'properties', labelKey: 'rental.tabProperties' },
    { id: 'tenants', labelKey: 'rental.tabTenants' },
    { id: 'rent', labelKey: 'rental.tabRent' },
    { id: 'cheques', labelKey: 'rental.tabCheques' },
    { id: 'profit', labelKey: 'rental.tabProfit' },
    { id: 'reminders', labelKey: 'rental.tabReminders' },
  ];
  const vacantUnits = (units.data?.items ?? []).filter((u) => u.status === 'VACANT');

  return (
    <AppShell>
      <div className="mx-auto w-full max-w-6xl space-y-4 p-4">
        <div>
          <h1 className="text-lg font-semibold">{t('rental.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('rental.subtitle')}</p>
        </div>
        {notice ? (
          <p className="rounded-md bg-emerald-100 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900 dark:bg-red-950 dark:text-red-100">
            {error}
          </p>
        ) : null}

        <div className="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map((item) => (
            <Button
              key={item.id}
              size="sm"
              className="shrink-0 whitespace-nowrap"
              variant={tab === item.id ? 'default' : 'outline'}
              onClick={() => setTab(item.id)}
            >
              {t(item.labelKey)}
            </Button>
          ))}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Label htmlFor="rental-period">{t('rental.period')}</Label>
            <Input
              id="rental-period"
              type="month"
              className="w-40"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
            />
          </div>
        </div>

        {tab === 'overview' && (
          <div className="space-y-4">
            {(summary.data?.expiringLeases ?? []).length > 0 ? (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/40">
                <h2 className="font-semibold">⚠ {t('rental.expiringTitle')}</h2>
                <ul className="mt-1 space-y-1">
                  {(summary.data?.expiringLeases ?? []).map((lease) => (
                    <li key={lease.leaseId} className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">
                        {lease.propertyName} · {lease.unitName}
                      </span>
                      <span>{lease.tenantName}</span>
                      <span className="text-muted-foreground">
                        {lease.endDate} ·{' '}
                        {lease.daysLeft < 0
                          ? `${t('rental.expiredAgo')} ${Math.abs(lease.daysLeft)} ${t('rental.days')}`
                          : `${t('rental.expiringIn')} ${lease.daysLeft} ${t('rental.days')}`}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="ml-auto"
                        onClick={() => {
                          const full = (leases.data?.items ?? []).find(
                            (l) => l.id === lease.leaseId,
                          );
                          if (full) openRenewLease(full);
                        }}
                      >
                        {t('rental.renew')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                [t('rental.collectedMonth'), money(summary.data?.collectedThisMonth ?? 0)],
                [t('rental.totalDue'), money(summary.data?.totalDue ?? 0)],
                [t('rental.monthBilled'), money(summary.data?.monthBilled ?? 0)],
                [t('rental.maintenanceMonth'), money(summary.data?.maintenanceThisMonth ?? 0)],
                [t('rental.vacant'), String(summary.data?.vacantUnits ?? 0)],
                [t('rental.occupied'), String(summary.data?.occupiedUnits ?? 0)],
                [t('rental.occupancy'), `${summary.data?.occupancyPercent ?? 0}%`],
                [t('rental.activeLeases'), String(summary.data?.activeLeases ?? 0)],
              ].map(([label, value]) => (
                <div key={label} className={cardClass}>
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="text-lg font-semibold">{value}</p>
                </div>
              ))}
            </div>
            <div className={cardClass}>
              <h2 className="mb-2 text-sm font-semibold">{t('rental.maintenance')}</h2>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <select
                  className={selectClass}
                  value={maintenanceForm.propertyId}
                  onChange={(e) =>
                    setMaintenanceForm({ ...maintenanceForm, propertyId: e.target.value })
                  }
                >
                  <option value="">{t('rental.properties')}</option>
                  {(properties.data?.items ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <Input
                  placeholder={t('rental.maintenanceTitle')}
                  value={maintenanceForm.title}
                  onChange={(e) =>
                    setMaintenanceForm({ ...maintenanceForm, title: e.target.value })
                  }
                />
                <Input
                  type="number"
                  min="0"
                  placeholder={`${t('rental.amount')} (${currency})`}
                  value={maintenanceForm.amount}
                  onChange={(e) =>
                    setMaintenanceForm({ ...maintenanceForm, amount: e.target.value })
                  }
                />
                <Button
                  onClick={() => createMaintenance.mutate(undefined)}
                  disabled={!maintenanceForm.title || !maintenanceForm.amount}
                >
                  {t('rental.addMaintenance')}
                </Button>
              </div>
              <ul className="mt-3 space-y-1 text-sm">
                {(maintenance.data?.items ?? []).slice(0, 10).map((m) => (
                  <li key={m.id} className="flex justify-between gap-2">
                    <span>
                      {m.property?.name} · {m.title}
                    </span>
                    <span>{money(m.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {tab === 'properties' && (
          <div className="space-y-4">
            <div className="grid gap-3 lg:grid-cols-2">
              <div className={cardClass}>
                <h2 className="mb-2 text-sm font-semibold">{t('rental.addProperty')}</h2>
                <div className="space-y-2">
                  <Input
                    placeholder={t('rental.propertyName')}
                    value={propertyForm.name}
                    onChange={(e) => setPropertyForm({ ...propertyForm, name: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.address')}
                    value={propertyForm.address}
                    onChange={(e) => setPropertyForm({ ...propertyForm, address: e.target.value })}
                  />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      placeholder={t('rental.area')}
                      value={propertyForm.area}
                      onChange={(e) => setPropertyForm({ ...propertyForm, area: e.target.value })}
                    />
                    <Input
                      placeholder={t('rental.buildingNo')}
                      value={propertyForm.buildingNo}
                      onChange={(e) =>
                        setPropertyForm({ ...propertyForm, buildingNo: e.target.value })
                      }
                    />
                    <Input
                      placeholder={t('rental.zone')}
                      value={propertyForm.zone}
                      onChange={(e) => setPropertyForm({ ...propertyForm, zone: e.target.value })}
                    />
                    <Input
                      placeholder={t('rental.street')}
                      value={propertyForm.street}
                      onChange={(e) => setPropertyForm({ ...propertyForm, street: e.target.value })}
                    />
                    <Input
                      placeholder={t('rental.eleNo')}
                      value={propertyForm.eleNo}
                      onChange={(e) => setPropertyForm({ ...propertyForm, eleNo: e.target.value })}
                    />
                  </div>
                  <Button
                    onClick={() => createProperty.mutate(undefined)}
                    disabled={!propertyForm.name.trim()}
                  >
                    {t('rental.addProperty')}
                  </Button>
                </div>
              </div>
              <div className={cardClass}>
                <h2 className="mb-2 text-sm font-semibold">{t('rental.addUnit')}</h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  <select
                    className={selectClass}
                    value={unitForm.propertyId}
                    onChange={(e) => setUnitForm({ ...unitForm, propertyId: e.target.value })}
                  >
                    <option value="">{t('rental.properties')}</option>
                    {(properties.data?.items ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <Input
                    placeholder={t('rental.unitName')}
                    value={unitForm.name}
                    onChange={(e) => setUnitForm({ ...unitForm, name: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.floor')}
                    value={unitForm.floor}
                    onChange={(e) => setUnitForm({ ...unitForm, floor: e.target.value })}
                  />
                  <Input
                    className="sm:col-span-2"
                    placeholder={t('rental.propertyType')}
                    value={unitForm.propertyType}
                    onChange={(e) => setUnitForm({ ...unitForm, propertyType: e.target.value })}
                  />
                  <Input
                    type="number"
                    min="0"
                    placeholder={`${t('rental.monthlyRent')} (${currency})`}
                    value={unitForm.monthlyRent}
                    onChange={(e) => setUnitForm({ ...unitForm, monthlyRent: e.target.value })}
                  />
                </div>
                <Button
                  className="mt-2"
                  onClick={() => createUnit.mutate(undefined)}
                  disabled={!unitForm.name.trim() || !properties.data?.items.length}
                >
                  {t('rental.addUnit')}
                </Button>
              </div>
            </div>
            {(properties.data?.items ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('rental.noProperties')}</p>
            ) : (
              (properties.data?.items ?? []).map((property) => (
                <div key={property.id} className={cardClass}>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold">{property.name}</p>
                      {property.address ||
                      property.area ||
                      property.zone ||
                      property.street ||
                      property.eleNo ? (
                        <p className="text-xs text-muted-foreground">
                          {[
                            property.area,
                            property.address,
                            property.buildingNo
                              ? `${t('rental.buildingNo')} ${property.buildingNo}`
                              : '',
                            property.zone ? `${t('rental.zone')} ${property.zone}` : '',
                            property.street ? `${t('rental.street')} ${property.street}` : '',
                            property.eleNo ? `ELE ${property.eleNo}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => remove.mutate({ kind: 'property', id: property.id })}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>
                  <ul className="mt-2 divide-y text-sm">
                    {(property.units ?? []).map((unit) => (
                      <li key={unit.id} className="flex flex-wrap items-center gap-2 py-2">
                        <span className="font-medium">{unit.name}</span>
                        {unit.floor ? (
                          <span className="text-muted-foreground">{unit.floor}</span>
                        ) : null}
                        {unit.propertyType ? (
                          <span className="text-muted-foreground">{unit.propertyType}</span>
                        ) : null}
                        <span>{money(unit.monthlyRent)}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs ${statusClass(unit.status)}`}
                        >
                          {unitStatusLabel(unit.status)}
                        </span>
                        {unit.activeLease ? (
                          <span className="text-muted-foreground">
                            {unit.activeLease.rentalTenant.name} ·{' '}
                            {unit.activeLease.rentalTenant.phone}
                          </span>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          className="ml-auto"
                          onClick={() => remove.mutate({ kind: 'unit', id: unit.id })}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden />
                        </Button>
                      </li>
                    ))}
                    {(property.units ?? []).length === 0 ? (
                      <li className="py-2 text-muted-foreground">{t('rental.noUnits')}</li>
                    ) : null}
                  </ul>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'tenants' && (
          <div className="space-y-4">
            <div className="grid gap-3 lg:grid-cols-2">
              <div className={cardClass}>
                <h2 className="mb-2 text-sm font-semibold">{t('rental.addTenant')}</h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    placeholder={t('rental.tenantName')}
                    value={tenantForm.name}
                    onChange={(e) => setTenantForm({ ...tenantForm, name: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.phone')}
                    value={tenantForm.phone}
                    onChange={(e) => setTenantForm({ ...tenantForm, phone: e.target.value })}
                  />
                  <Input
                    placeholder={idLabel}
                    value={tenantForm.nid}
                    onChange={(e) => setTenantForm({ ...tenantForm, nid: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.address')}
                    value={tenantForm.address}
                    onChange={(e) => setTenantForm({ ...tenantForm, address: e.target.value })}
                  />
                </div>
                <Button
                  className="mt-2"
                  onClick={() => createTenant.mutate(undefined)}
                  disabled={!tenantForm.name.trim() || !tenantForm.phone.trim()}
                >
                  {t('rental.addTenant')}
                </Button>
                <ul className="mt-3 divide-y text-sm">
                  {(tenants.data?.items ?? []).map((tenant) => (
                    <li key={tenant.id} className="flex flex-wrap items-center gap-2 py-2">
                      <span className="font-medium">{tenant.name}</span>
                      <span className="text-muted-foreground">{tenant.phone}</span>
                      {tenant.nidMasked ? (
                        <span className="text-muted-foreground">
                          {idShort} {tenant.nidMasked}
                        </span>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        className="ml-auto"
                        onClick={() => remove.mutate({ kind: 'tenant', id: tenant.id })}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </li>
                  ))}
                  {(tenants.data?.items ?? []).length === 0 ? (
                    <li className="py-2 text-muted-foreground">{t('rental.noTenants')}</li>
                  ) : null}
                </ul>
              </div>
              <div className={cardClass}>
                <h2 className="mb-2 text-sm font-semibold">{t('rental.startLease')}</h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  <select
                    className={selectClass}
                    value={leaseForm.unitId}
                    onChange={(e) => setLeaseForm({ ...leaseForm, unitId: e.target.value })}
                  >
                    <option value="">{t('rental.selectUnit')}</option>
                    {vacantUnits.map((unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.property?.name} · {unit.name} · {money(unit.monthlyRent)}
                      </option>
                    ))}
                  </select>
                  <select
                    className={selectClass}
                    value={leaseForm.rentalTenantId}
                    onChange={(e) => setLeaseForm({ ...leaseForm, rentalTenantId: e.target.value })}
                  >
                    <option value="">{t('rental.selectTenant')}</option>
                    {(tenants.data?.items ?? []).map((tenant) => (
                      <option key={tenant.id} value={tenant.id}>
                        {tenant.name} · {tenant.phone}
                      </option>
                    ))}
                  </select>
                  <div>
                    <Label>{t('rental.startDate')}</Label>
                    <Input
                      type="date"
                      value={leaseForm.startDate}
                      onChange={(e) => setLeaseForm({ ...leaseForm, startDate: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label>{t('rental.endDate')}</Label>
                    <Input
                      type="date"
                      value={leaseForm.endDate}
                      onChange={(e) => setLeaseForm({ ...leaseForm, endDate: e.target.value })}
                    />
                  </div>
                  <Input
                    type="number"
                    min="0"
                    placeholder={`${t('rental.monthlyRent')} (${currency})`}
                    value={leaseForm.monthlyRent}
                    onChange={(e) => setLeaseForm({ ...leaseForm, monthlyRent: e.target.value })}
                  />
                  <Input
                    type="number"
                    min="1"
                    max="31"
                    placeholder={t('rental.dueDay')}
                    value={leaseForm.dueDay}
                    onChange={(e) => setLeaseForm({ ...leaseForm, dueDay: e.target.value })}
                  />
                  <Input
                    type="number"
                    min="0"
                    placeholder={`${t('rental.advance')} (${currency})`}
                    value={leaseForm.advanceAmount}
                    onChange={(e) => setLeaseForm({ ...leaseForm, advanceAmount: e.target.value })}
                  />
                  <Input
                    type="number"
                    min="0"
                    placeholder={`${t('rental.deposit')} (${currency})`}
                    value={leaseForm.securityDepositAmount}
                    onChange={(e) =>
                      setLeaseForm({
                        ...leaseForm,
                        securityDepositAmount: e.target.value,
                      })
                    }
                  />
                  <div>
                    <Label>{t('rental.annualIncrease')}</Label>
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="0.5"
                      placeholder="5"
                      value={leaseForm.annualIncreasePercent}
                      onChange={(e) =>
                        setLeaseForm({ ...leaseForm, annualIncreasePercent: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <Label>{t('rental.nextIncrease')}</Label>
                    <Input
                      type="date"
                      value={leaseForm.nextIncreaseDate}
                      onChange={(e) =>
                        setLeaseForm({ ...leaseForm, nextIncreaseDate: e.target.value })
                      }
                    />
                  </div>
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <input
                      type="checkbox"
                      checked={leaseForm.kahramaaIncluded}
                      onChange={(e) =>
                        setLeaseForm({ ...leaseForm, kahramaaIncluded: e.target.checked })
                      }
                    />
                    {leaseForm.kahramaaIncluded
                      ? t('rental.kahramaaIncluded')
                      : t('rental.kahramaaExcluded')}
                  </label>
                </div>
                <Button
                  className="mt-2"
                  onClick={() => createLease.mutate(undefined)}
                  disabled={!leaseForm.unitId || !leaseForm.rentalTenantId}
                >
                  {t('rental.startLease')}
                </Button>
              </div>
            </div>
            <div className={cardClass}>
              <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold">
                <FileText className="h-4 w-4" aria-hidden />
                {t('rental.documents')}
              </h2>
              <p className="mb-2 text-xs text-muted-foreground">{t('rental.documentsHint')}</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <select
                  className={selectClass}
                  value={documentForm.rentalTenantId}
                  onChange={(e) =>
                    setDocumentForm({
                      ...documentForm,
                      rentalTenantId: e.target.value,
                      leaseId: '',
                    })
                  }
                >
                  <option value="">{t('rental.selectTenant')}</option>
                  {(tenants.data?.items ?? []).map((tenant) => (
                    <option key={tenant.id} value={tenant.id}>
                      {tenant.name} · {tenant.phone}
                    </option>
                  ))}
                </select>
                <select
                  className={selectClass}
                  value={documentForm.type}
                  onChange={(e) =>
                    setDocumentForm({ ...documentForm, type: e.target.value as RentalDocumentType })
                  }
                  aria-label={t('rental.docType')}
                >
                  <option value="QATAR_ID">{t('rental.docQatarId')}</option>
                  <option value="CONTRACT">{t('rental.docContract')}</option>
                  <option value="CHEQUE">{t('rental.docCheque')}</option>
                  <option value="OTHER">{t('rental.docOther')}</option>
                </select>
                <Input
                  placeholder={t('rental.docName')}
                  value={documentForm.name}
                  onChange={(e) => setDocumentForm({ ...documentForm, name: e.target.value })}
                />
                <select
                  className={selectClass}
                  value={documentForm.leaseId}
                  onChange={(e) => setDocumentForm({ ...documentForm, leaseId: e.target.value })}
                >
                  <option value="">{t('rental.docLeaseOptional')}</option>
                  {(leases.data?.items ?? [])
                    .filter(
                      (lease) =>
                        !documentForm.rentalTenantId ||
                        lease.rentalTenantId === documentForm.rentalTenantId,
                    )
                    .map((lease) => (
                      <option key={lease.id} value={lease.id}>
                        {lease.unit?.property?.name} · {lease.unit?.name} ·{' '}
                        {lease.rentalTenant?.name} · {lease.startDate} → {lease.endDate ?? '…'}
                      </option>
                    ))}
                </select>
                <select
                  className={selectClass}
                  value={documentForm.propertyId}
                  onChange={(e) => setDocumentForm({ ...documentForm, propertyId: e.target.value })}
                >
                  <option value="">{t('rental.docPropertyOptional')}</option>
                  {(properties.data?.items ?? []).map((property) => (
                    <option key={property.id} value={property.id}>
                      {property.name}
                    </option>
                  ))}
                </select>
                <Input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => setDocumentFile(e.target.files?.[0] ?? null)}
                />
              </div>
              <Button
                className="mt-2"
                onClick={() => uploadDocument.mutate()}
                disabled={!documentForm.rentalTenantId || !documentFile || uploadDocument.isPending}
              >
                <Upload className="mr-1 h-4 w-4" aria-hidden />
                {uploadDocument.isPending ? t('rental.uploading') : t('rental.uploadDocument')}
              </Button>
              <ul className="mt-3 divide-y text-sm">
                {(documents.data?.items ?? []).map((doc) => (
                  <li key={doc.id} className="flex flex-wrap items-center gap-2 py-2">
                    <FileText className="h-4 w-4 text-muted-foreground" aria-hidden />
                    <span className="font-medium">{doc.name}</span>
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800">
                      {documentTypeLabel(doc.type)}
                    </span>
                    <span className="text-muted-foreground">
                      {doc.rentalTenant?.name ?? ''}
                      {doc.property ? ` · ${doc.property.name}` : ''}
                      {doc.lease?.unit ? ` · ${doc.lease.unit.name}` : ''}
                    </span>
                    <span className="ml-auto flex gap-1">
                      <Button size="sm" variant="outline" asChild>
                        <a href={doc.fileUrl} target="_blank" rel="noreferrer">
                          <ExternalLink className="mr-1 h-4 w-4" aria-hidden />
                          {t('rental.viewDocument')}
                        </a>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => removeDocument.mutate(doc.id)}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </span>
                  </li>
                ))}
                {(documents.data?.items ?? []).length === 0 ? (
                  <li className="py-2 text-muted-foreground">{t('rental.noDocuments')}</li>
                ) : null}
              </ul>
            </div>
            <div className={cardClass}>
              <ul className="divide-y text-sm">
                {(leases.data?.items ?? []).map((lease) => (
                  <li key={lease.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="font-medium">
                      {lease.unit?.property?.name} · {lease.unit?.name}
                    </span>
                    <span>
                      {lease.rentalTenant?.name} · {lease.rentalTenant?.phone}
                    </span>
                    <span>{money(lease.monthlyRent)}</span>
                    <span className="text-muted-foreground">
                      {lease.startDate} → {lease.endDate ?? '…'}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs ${statusClass(lease.status)}`}
                    >
                      {lease.status === 'ACTIVE' ? t('rental.leaseActive') : t('rental.leaseEnded')}
                    </span>
                    {(lease.annualIncreasePercent ?? 0) > 0 && lease.nextIncreaseDate ? (
                      <span className="text-muted-foreground">
                        {t('rental.increaseOn')
                          .replace('{percent}', String(lease.annualIncreasePercent))
                          .replace('{date}', lease.nextIncreaseDate)}
                      </span>
                    ) : null}
                    {currency === 'QAR' ? (
                      <span className="text-muted-foreground">
                        {lease.kahramaaIncluded
                          ? t('rental.kahramaaIncluded')
                          : t('rental.kahramaaExcluded')}
                      </span>
                    ) : null}
                    {Number(lease.securityDepositAmount) > 0 ? (
                      <span className="text-muted-foreground">
                        {t('rental.depositBalance')}:{' '}
                        {money(lease.depositBalance ?? lease.securityDepositAmount)}
                      </span>
                    ) : null}
                    <span className="ml-auto flex flex-wrap gap-1">
                      {lease.status === 'ACTIVE' ? (
                        <Button size="sm" variant="outline" onClick={() => openEditLease(lease)}>
                          <Pencil className="mr-1 h-4 w-4" aria-hidden />
                          {t('rental.editLease')}
                        </Button>
                      ) : null}
                      {Number(lease.securityDepositAmount) > 0 ? (
                        <Button size="sm" variant="outline" onClick={() => openDeposit(lease)}>
                          {t('rental.depositSettle')}
                        </Button>
                      ) : null}
                      {lease.status === 'ACTIVE' ? (
                        <Button size="sm" variant="outline" onClick={() => openPortal(lease)}>
                          {t('rental.portalLink')}
                        </Button>
                      ) : null}
                      <Button size="sm" variant="outline" onClick={() => printContract(lease.id)}>
                        <Printer className="mr-1 h-4 w-4" aria-hidden />
                        {t('rental.printContract')}
                      </Button>
                      {lease.status === 'ACTIVE' ? (
                        <Button size="sm" variant="outline" onClick={() => openRenewLease(lease)}>
                          {t('rental.renew')}
                        </Button>
                      ) : null}
                      {lease.status === 'ACTIVE' ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => endLease.mutate(lease.id)}
                        >
                          {t('rental.endLease')}
                        </Button>
                      ) : null}
                    </span>
                  </li>
                ))}
                {(leases.data?.items ?? []).length === 0 ? (
                  <li className="py-2 text-muted-foreground">{t('rental.noLeases')}</li>
                ) : null}
              </ul>
            </div>
          </div>
        )}

        {tab === 'rent' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => generate.mutate()} disabled={generate.isPending}>
                {t('rental.generate')} ({period})
              </Button>
              <select
                className={`${selectClass} w-44`}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="">{t('rental.allStatuses')}</option>
                {['UNPAID', 'PARTIAL', 'PAID', 'VOID'].map((status) => (
                  <option key={status} value={status}>
                    {invoiceStatusLabel(status)}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={dueOnly}
                  onChange={(e) => setDueOnly(e.target.checked)}
                />
                {t('rental.dueOnly')}
              </label>
              <Input
                className="w-56"
                placeholder={t('rental.search')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="max-w-full overflow-x-auto rounded-xl border">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="p-2">{t('rental.invoice')}</th>
                    <th className="p-2">{t('rental.tenant')}</th>
                    <th className="p-2">{t('rental.unit')}</th>
                    <th className="p-2">{t('rental.total')}</th>
                    <th className="p-2">{t('rental.paid')}</th>
                    <th className="p-2">{t('rental.due')}</th>
                    <th className="p-2">{t('rental.dueDate')}</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody>
                  {(invoices.data?.items ?? []).map((invoice) => {
                    const wa = whatsAppLink(
                      invoice.lease?.rentalTenant?.phone,
                      `${invoice.lease?.rentalTenant?.name ?? ''}, ${invoice.period} rent due ${money(invoice.dueAmount)} (${invoice.number}). Please pay by ${invoice.dueDate}.`,
                    );
                    return (
                      <tr key={invoice.id} className={`border-b last:border-0 ${invoice.status === 'VOID' ? 'text-muted-foreground line-through opacity-70' : ''}`}>
                        <td className="p-2 font-medium">
                          {invoice.number}
                          <span className="block text-xs text-muted-foreground">
                            {invoice.period}
                          </span>
                        </td>
                        <td className="p-2">
                          {invoice.lease?.rentalTenant?.name}
                          <span className="block text-xs text-muted-foreground">
                            {invoice.lease?.rentalTenant?.phone}
                          </span>
                        </td>
                        <td className="p-2">
                          {invoice.lease?.unit?.property?.name} · {invoice.lease?.unit?.name}
                        </td>
                        <td className="p-2">
                          {money(invoice.totalAmount)}
                          {Number(invoice.lateFeeAmount ?? 0) > 0 ? (
                            <span className="block text-xs text-amber-600">
                              {t('rental.chargeLateFee')} {money(invoice.lateFeeAmount ?? '0')}
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2">{money(invoice.paidAmount)}</td>
                        <td className="p-2 font-medium">{invoice.status === 'VOID' ? '—' : money(invoice.dueAmount)}</td>
                        <td className="p-2">{invoice.dueDate}</td>
                        <td className="p-2">
                          <div className="flex items-center gap-1">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs ${statusClass(invoice.status)}`}
                            >
                              {invoiceStatusLabel(invoice.status)}
                            </span>
                            {(invoice.status === 'UNPAID' || invoice.status === 'PARTIAL') && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openInvoice(invoice)}
                              >
                                {t('rental.collect')}
                              </Button>
                            )}
                            {invoice.status === 'PAID' && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => openInvoice(invoice)}
                              >
                                {t('rental.receipt')}
                              </Button>
                            )}
                            {wa && invoice.status !== 'VOID' && Number(invoice.dueAmount) > 0 ? (
                              <Button size="sm" variant="outline" asChild>
                                <a href={wa} target="_blank" rel="noreferrer">
                                  <MessageCircle className="h-4 w-4" aria-hidden />
                                </a>
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {(invoices.data?.items ?? []).length === 0 ? (
                <p className="p-3 text-sm text-muted-foreground">{t('rental.noInvoices')}</p>
              ) : null}
            </div>
          </div>
        )}

        {tab === 'cheques' && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-4">
              <div className={cardClass}>
                <p className="text-xs text-muted-foreground">{t('rental.chequePending')}</p>
                <p className="text-lg font-semibold">
                  {money(cheques.data?.summary.pendingAmount ?? '0')}{' '}
                  <span className="text-sm text-muted-foreground">
                    ({cheques.data?.summary.pendingCount ?? 0})
                  </span>
                </p>
              </div>
              <div className={cardClass}>
                <p className="text-xs text-muted-foreground">{t('rental.chequeDueSoon')}</p>
                <p className={`text-lg font-semibold ${Number(cheques.data?.summary.dueSoonAmount ?? 0) > 0 ? 'text-amber-600' : 'text-foreground'}`}>
                  {money(cheques.data?.summary.dueSoonAmount ?? '0')}{' '}
                  <span className="text-sm">({cheques.data?.summary.dueSoonCount ?? 0})</span>
                </p>
              </div>
              <div className={cardClass}>
                <p className="text-xs text-muted-foreground">{t('rental.chequeDeposited')}</p>
                <p className="text-lg font-semibold">
                  {money(cheques.data?.summary.depositedAmount ?? '0')}
                </p>
              </div>
              <div className={cardClass}>
                <p className="text-xs text-muted-foreground">{t('rental.chequeBounced')}</p>
                <p className={`text-lg font-semibold ${Number(cheques.data?.summary.bouncedAmount ?? 0) > 0 ? 'text-red-600' : 'text-foreground'}`}>
                  {money(cheques.data?.summary.bouncedAmount ?? '0')}{' '}
                  <span className="text-sm">({cheques.data?.summary.bouncedCount ?? 0})</span>
                </p>
              </div>
            </div>
            <div className={cardClass}>
              <h2 className="font-semibold">{t('rental.cheques')}</h2>
              <p className="mb-2 text-xs text-muted-foreground">{t('rental.chequesHint')}</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div>
                  <Label>{t('rental.docLeaseOptional')}</Label>
                  <select
                    className={selectClass}
                    value={chequeForm.leaseId}
                    onChange={(e) =>
                      setChequeForm({ ...chequeForm, leaseId: e.target.value, rentInvoiceId: '' })
                    }
                  >
                    <option value="">—</option>
                    {(leases.data?.items ?? [])
                      .filter((lease) => lease.status === 'ACTIVE')
                      .map((lease) => (
                        <option key={lease.id} value={lease.id}>
                          {lease.unit?.name} · {lease.rentalTenant?.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <Label>{t('rental.chequeInvoiceOptional')}</Label>
                  <select
                    className={selectClass}
                    value={chequeForm.rentInvoiceId}
                    onChange={(e) =>
                      setChequeForm({ ...chequeForm, rentInvoiceId: e.target.value })
                    }
                  >
                    <option value="">—</option>
                    {(invoices.data?.items ?? [])
                      .filter(
                        (invoice) =>
                          (invoice.status === 'UNPAID' || invoice.status === 'PARTIAL') &&
                          (!chequeForm.leaseId || invoice.leaseId === chequeForm.leaseId),
                      )
                      .map((invoice) => (
                        <option key={invoice.id} value={invoice.id}>
                          {invoice.number} · {invoice.lease?.rentalTenant?.name} ·{' '}
                          {money(invoice.dueAmount)}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <Label>{t('rental.bankName')}</Label>
                  <Input
                    value={chequeForm.bankName}
                    onChange={(e) => setChequeForm({ ...chequeForm, bankName: e.target.value })}
                  />
                </div>
                <div>
                  <Label>{t('rental.chequeNo')}</Label>
                  <Input
                    value={chequeForm.chequeNo}
                    onChange={(e) => setChequeForm({ ...chequeForm, chequeNo: e.target.value })}
                  />
                </div>
                <div>
                  <Label>{t('rental.amount')}</Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={chequeForm.amount}
                    onChange={(e) => setChequeForm({ ...chequeForm, amount: e.target.value })}
                  />
                </div>
                <div>
                  <Label>{t('rental.chequeDate')}</Label>
                  <Input
                    type="date"
                    value={chequeForm.dueDate}
                    onChange={(e) => setChequeForm({ ...chequeForm, dueDate: e.target.value })}
                  />
                </div>
              </div>
              <Button
                className="mt-2"
                onClick={() => createCheque.mutate()}
                disabled={
                  createCheque.isPending ||
                  !chequeForm.bankName.trim() ||
                  !chequeForm.chequeNo.trim() ||
                  !chequeForm.amount ||
                  !chequeForm.dueDate
                }
              >
                {t('rental.addCheque')}
              </Button>
            </div>
            <div className="max-w-full overflow-x-auto rounded-xl border">
              <table className="w-full min-w-[820px] text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="p-2">{t('rental.chequeNo')}</th>
                    <th className="p-2">{t('rental.tenant')}</th>
                    <th className="p-2">{t('rental.amount')}</th>
                    <th className="p-2">{t('rental.chequeDate')}</th>
                    <th className="p-2">{t('rental.invoice')}</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody>
                  {(cheques.data?.items ?? []).map((cheque) => {
                    const today = dhakaToday();
                    const soonDate = new Date(`${today}T00:00:00Z`);
                    soonDate.setUTCDate(soonDate.getUTCDate() + 7);
                    const open = cheque.status === 'PENDING' || cheque.status === 'DEPOSITED';
                    const overdue = open && (cheque.dueDate ?? '') < today;
                    const dueSoon =
                      open &&
                      !overdue &&
                      (cheque.dueDate ?? '') <= soonDate.toISOString().slice(0, 10);
                    return (
                      <tr
                        key={cheque.id}
                        className={`border-b last:border-0 ${
                          overdue
                            ? 'bg-red-50 dark:bg-red-950/40'
                            : dueSoon
                              ? 'bg-amber-50 dark:bg-amber-950/40'
                              : ''
                        }`}
                      >
                        <td className="p-2 font-medium">
                          {cheque.chequeNo}
                          <span className="block text-xs text-muted-foreground">
                            {cheque.bankName}
                          </span>
                        </td>
                        <td className="p-2">
                          {cheque.rentalTenant?.name ?? '—'}
                          <span className="block text-xs text-muted-foreground">
                            {cheque.lease?.unit?.name ?? ''}
                          </span>
                        </td>
                        <td className="p-2 font-medium">{money(cheque.amount)}</td>
                        <td className="p-2">
                          {cheque.dueDate}
                          {overdue ? (
                            <span className="block text-xs font-medium text-red-600">
                              {t('rental.chequeOverdue')}
                            </span>
                          ) : dueSoon ? (
                            <span className="block text-xs font-medium text-amber-600">
                              {t('rental.chequeDueSoon')}
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2">{cheque.rentInvoice?.number ?? '—'}</td>
                        <td className="p-2">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs ${statusClass(cheque.status)}`}
                            >
                              {chequeStatusLabel(cheque.status)}
                            </span>
                            {(cheque.status === 'PENDING' || cheque.status === 'BOUNCED') && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  chequeStatus.mutate({ id: cheque.id, status: 'DEPOSITED' })
                                }
                              >
                                {t('rental.depositCheque')}
                              </Button>
                            )}
                            {cheque.status === 'DEPOSITED' && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    chequeStatus.mutate({ id: cheque.id, status: 'CLEARED' })
                                  }
                                >
                                  {t('rental.clearCheque')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    chequeStatus.mutate({ id: cheque.id, status: 'BOUNCED' })
                                  }
                                >
                                  {t('rental.bounceCheque')}
                                </Button>
                              </>
                            )}
                            {cheque.status !== 'CLEARED' && cheque.status !== 'CANCELLED' && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  chequeStatus.mutate({ id: cheque.id, status: 'CANCELLED' })
                                }
                              >
                                {t('rental.cancelCheque')}
                              </Button>
                            )}
                            {cheque.status !== 'CLEARED' && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => removeCheque.mutate(cheque.id)}
                              >
                                <Trash2 className="h-4 w-4" aria-hidden />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {(cheques.data?.items ?? []).length === 0 ? (
                <p className="p-3 text-sm text-muted-foreground">{t('rental.noCheques')}</p>
              ) : null}
            </div>
          </div>
        )}

        {tab === 'profit' && (
          <div className="space-y-4">
            <div className={cardClass}>
              <h2 className="text-sm font-semibold">{t('rental.profitTitle')}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{t('rental.profitHint')}</p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <Label htmlFor="profit-from">{t('rental.profitFrom')}</Label>
                  <Input
                    id="profit-from"
                    type="date"
                    value={profitRange.from}
                    onChange={(e) => setProfitRange({ ...profitRange, from: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="profit-to">{t('rental.profitTo')}</Label>
                  <Input
                    id="profit-to"
                    type="date"
                    value={profitRange.to}
                    onChange={(e) => setProfitRange({ ...profitRange, to: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="profit-property">{t('rental.properties')}</Label>
                  <select
                    id="profit-property"
                    className={selectClass}
                    value={profitPropertyId}
                    onChange={(e) => setProfitPropertyId(e.target.value)}
                  >
                    <option value="">{t('rental.profitAllProperties')}</option>
                    {(properties.data?.items ?? []).map((property) => (
                      <option key={property.id} value={property.id}>
                        {property.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap items-end gap-2 lg:col-span-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setProfitRange(dhakaMonthRange())}
                  >
                    {t('rental.profitThisMonth')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setProfitRange(dhakaMonthRange(-1))}
                  >
                    {t('rental.profitLastMonth')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setProfitRange(dhakaYearRange())}
                  >
                    {t('rental.profitThisYear')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() =>
                      api
                        .exportRentalProfitCsv({
                          from: profitRange.from,
                          to: profitRange.to,
                          ...(profitPropertyId ? { propertyId: profitPropertyId } : {}),
                        })
                        .catch(fail)
                    }
                  >
                    <Download className="mr-1 h-4 w-4" aria-hidden />
                    {t('rental.profitExportCsv')}
                  </Button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {[
                [t('rental.profitBilled'), money(profit.data?.totals.billed ?? 0)],
                [t('rental.profitCollected'), money(profit.data?.totals.collected ?? 0)],
                [t('rental.profitDue'), money(profit.data?.totals.due ?? 0)],
                [t('rental.profitMaintenance'), money(profit.data?.totals.maintenance ?? 0)],
                [t('rental.profitNet'), money(profit.data?.totals.net ?? 0)],
              ].map(([label, value]) => (
                <div key={label} className={cardClass}>
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="text-lg font-semibold">{value}</p>
                </div>
              ))}
            </div>

            <div className="max-w-full overflow-x-auto rounded-xl border">
              <table className="w-full min-w-[760px] text-sm">
                <thead>
                  <tr className="border-b bg-muted/50 text-left">
                    <th className="p-2">
                      {t('rental.properties')} / {t('rental.unit')}
                    </th>
                    <th className="p-2 text-right">{t('rental.profitBilled')}</th>
                    <th className="p-2 text-right">{t('rental.profitCollected')}</th>
                    <th className="p-2 text-right">{t('rental.profitDue')}</th>
                    <th className="p-2 text-right">{t('rental.profitMaintenance')}</th>
                    <th className="p-2 text-right">{t('rental.profitNet')}</th>
                    <th className="p-2 text-right">{t('rental.profitCollectionRate')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(profit.data?.properties ?? []).flatMap((property) => [
                    ...property.units.map((unit) => (
                      <tr key={unit.unitId} className="border-b">
                        <td className="p-2">
                          {property.propertyName} · {unit.unitName}
                          <span className="ml-2 text-xs text-muted-foreground">
                            {t(
                              `rental.status${unit.status.charAt(0)}${unit.status.slice(1).toLowerCase()}` as I18nKey,
                            )}
                          </span>
                        </td>
                        <td className="p-2 text-right">{money(unit.billed)}</td>
                        <td className="p-2 text-right">{money(unit.collected)}</td>
                        <td className="p-2 text-right">{money(unit.due)}</td>
                        <td className="p-2 text-right">{money(unit.maintenance)}</td>
                        <td className="p-2 text-right font-medium">{money(unit.net)}</td>
                        <td className="p-2 text-right">{unit.collectionRatePercent}%</td>
                      </tr>
                    )),
                    <tr
                      key={`${property.propertyId}-total`}
                      className="border-b bg-muted/30 font-semibold"
                    >
                      <td className="p-2">
                        {property.propertyName} · {t('rental.profitPropertyTotal')}
                      </td>
                      <td className="p-2 text-right">{money(property.billed)}</td>
                      <td className="p-2 text-right">{money(property.collected)}</td>
                      <td className="p-2 text-right">{money(property.due)}</td>
                      <td className="p-2 text-right">{money(property.maintenance)}</td>
                      <td className="p-2 text-right">{money(property.net)}</td>
                      <td className="p-2 text-right">{property.collectionRatePercent}%</td>
                    </tr>,
                  ])}
                  <tr className="bg-muted/60 font-bold">
                    <td className="p-2">{t('rental.profitGrandTotal')}</td>
                    <td className="p-2 text-right">{money(profit.data?.totals.billed ?? 0)}</td>
                    <td className="p-2 text-right">{money(profit.data?.totals.collected ?? 0)}</td>
                    <td className="p-2 text-right">{money(profit.data?.totals.due ?? 0)}</td>
                    <td className="p-2 text-right">
                      {money(profit.data?.totals.maintenance ?? 0)}
                    </td>
                    <td className="p-2 text-right">{money(profit.data?.totals.net ?? 0)}</td>
                    <td className="p-2 text-right">
                      {profit.data?.totals.collectionRatePercent ?? 0}%
                    </td>
                  </tr>
                </tbody>
              </table>
              {profit.data && profit.data.properties.length === 0 ? (
                <p className="p-3 text-sm text-muted-foreground">{t('rental.profitNoData')}</p>
              ) : null}
            </div>
          </div>
        )}

        {tab === 'reminders' && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t('rental.reminderHint')}</p>
            <div className="flex flex-wrap items-center gap-2">
              {[
                { id: '', labelKey: 'rental.reminderAllDue' as I18nKey },
                { id: 'overdue', labelKey: 'rental.reminderOverdue' as I18nKey },
                { id: '7', labelKey: 'rental.reminder7' as I18nKey },
                { id: '30', labelKey: 'rental.reminder30' as I18nKey },
              ].map((f) => (
                <Button
                  key={f.id || 'all'}
                  size="sm"
                  variant={reminderFilter === f.id ? 'default' : 'outline'}
                  onClick={() => {
                    setReminderFilter(f.id);
                    setReminderSelected(new Set());
                  }}
                >
                  {t(f.labelKey)}
                </Button>
              ))}
              <span className="text-sm text-muted-foreground">
                {t('rental.reminderTotalDue')}:{' '}
                <span className="font-semibold text-foreground">
                  {money(reminders.data?.summary.totalDue ?? '0')}
                </span>{' '}
                · {reminders.data?.summary.leasesWithDue ?? 0} {t('rental.reminderLeases')}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={
                    (reminders.data?.items ?? []).length > 0 &&
                    reminderSelected.size === (reminders.data?.items ?? []).length
                  }
                  onChange={(e) =>
                    setReminderSelected(
                      e.target.checked
                        ? new Set((reminders.data?.items ?? []).map((i) => i.leaseId))
                        : new Set(),
                    )
                  }
                />
                {t('rental.reminderSelectAll')} ({reminderSelected.size}{' '}
                {t('rental.reminderSelected')})
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={(reminders.data?.items ?? []).length === 0}
                onClick={() => {
                  const items = (reminders.data?.items ?? []).filter(
                    (i) => reminderSelected.size === 0 || reminderSelected.has(i.leaseId),
                  );
                  void copyReminderText(
                    items
                      .map((i) => `${i.tenantName} (${i.phone ?? ''}): ${i.message}`)
                      .join('\n\n'),
                  );
                }}
              >
                {t('rental.reminderCopyAll')}
              </Button>
              <Button
                size="sm"
                disabled={reminderSelected.size === 0 || markReminders.isPending}
                onClick={() => markReminders.mutate([...reminderSelected])}
              >
                {t('rental.reminderMarkSelected')} ({reminderSelected.size})
              </Button>
            </div>
            <div className="max-w-full overflow-x-auto rounded-xl border">
              <table className="w-full min-w-[820px] text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="p-2" />
                    <th className="p-2">{t('rental.tenant')}</th>
                    <th className="p-2">{t('rental.unit')}</th>
                    <th className="p-2">{t('rental.due')}</th>
                    <th className="p-2">{t('rental.dueDate')}</th>
                    <th className="p-2">{t('rental.reminderLast')}</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody>
                  {(reminders.data?.items ?? []).map((item) => {
                    const wa = whatsAppLink(item.phone, item.message);
                    return (
                      <tr key={item.leaseId} className="border-b align-top last:border-0">
                        <td className="p-2">
                          <input
                            type="checkbox"
                            checked={reminderSelected.has(item.leaseId)}
                            onChange={(e) => toggleReminder(item.leaseId, e.target.checked)}
                          />
                        </td>
                        <td className="p-2 font-medium">
                          {item.tenantName}
                          <span className="block text-xs font-normal text-muted-foreground">
                            {item.phone ?? ''}
                          </span>
                        </td>
                        <td className="p-2">{item.unitLabel ?? item.unitName ?? ''}</td>
                        <td className="p-2">
                          <span className="font-semibold">{money(item.dueAmount)}</span>
                          <span className="block text-xs text-muted-foreground">
                            {item.periods.join(', ')} ·{' '}
                            {item.invoices.map((i) => i.number).join(', ')}
                          </span>
                        </td>
                        <td className="p-2">
                          {item.oldestDueDate}
                          {item.ageDays > 0 ? (
                            <span className="block text-xs text-red-600">
                              {item.ageDays} {t('rental.reminderDays')}
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2">
                          {item.lastRemindedAt
                            ? item.lastRemindedAt.slice(0, 10)
                            : t('rental.reminderNever')}
                          {item.reminderCount > 0 ? (
                            <span className="block text-xs text-muted-foreground">
                              ×{item.reminderCount}
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2">
                          <div className="flex flex-wrap items-center gap-1">
                            {wa ? (
                              <Button size="sm" variant="outline" asChild>
                                <a href={wa} target="_blank" rel="noreferrer">
                                  <MessageCircle className="h-4 w-4" aria-hidden />
                                  {t('rental.reminderSend')}
                                </a>
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {t('rental.reminderNoPhone')}
                              </span>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void copyReminderText(item.message)}
                            >
                              {t('rental.reminderCopyOne')}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={markReminders.isPending}
                              onClick={() => markReminders.mutate([item.leaseId])}
                            >
                              {t('rental.reminderMarkOne')}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {reminders.data && reminders.data.items.length === 0 ? (
                <p className="p-3 text-sm text-muted-foreground">{t('rental.reminderNone')}</p>
              ) : null}
            </div>
          </div>
        )}

        {editingLease && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-2 sm:items-center">
            <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-xl bg-background p-4 shadow-xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{t('rental.editLease')}</h2>
                  <p className="text-sm text-muted-foreground">
                    {editingLease.unit?.property?.name} · {editingLease.unit?.name} ·{' '}
                    {editingLease.rentalTenant?.name}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setEditingLease(null)}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <div>
                  <Label>{t('rental.startDate')}</Label>
                  <Input
                    type="date"
                    value={editLeaseForm.startDate}
                    onChange={(e) =>
                      setEditLeaseForm({ ...editLeaseForm, startDate: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>{t('rental.endDate')}</Label>
                  <Input
                    type="date"
                    value={editLeaseForm.endDate}
                    onChange={(e) =>
                      setEditLeaseForm({ ...editLeaseForm, endDate: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>
                    {t('rental.monthlyRent')} ({currency})
                  </Label>
                  <Input
                    type="number"
                    min="0"
                    value={editLeaseForm.monthlyRent}
                    onChange={(e) =>
                      setEditLeaseForm({ ...editLeaseForm, monthlyRent: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>{t('rental.dueDay')}</Label>
                  <Input
                    type="number"
                    min="1"
                    max="31"
                    value={editLeaseForm.dueDay}
                    onChange={(e) => setEditLeaseForm({ ...editLeaseForm, dueDay: e.target.value })}
                  />
                </div>
                <div>
                  <Label>
                    {t('rental.advance')} ({currency})
                  </Label>
                  <Input
                    type="number"
                    min="0"
                    value={editLeaseForm.advanceAmount}
                    onChange={(e) =>
                      setEditLeaseForm({ ...editLeaseForm, advanceAmount: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>
                    {t('rental.deposit')} ({currency})
                  </Label>
                  <Input
                    type="number"
                    min="0"
                    value={editLeaseForm.securityDepositAmount}
                    onChange={(e) =>
                      setEditLeaseForm({
                        ...editLeaseForm,
                        securityDepositAmount: e.target.value,
                      })
                    }
                  />
                </div>
                <div>
                  <Label>{t('rental.annualIncrease')}</Label>
                  <Input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    value={editLeaseForm.annualIncreasePercent}
                    onChange={(e) =>
                      setEditLeaseForm({ ...editLeaseForm, annualIncreasePercent: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>{t('rental.nextIncrease')}</Label>
                  <Input
                    type="date"
                    value={editLeaseForm.nextIncreaseDate}
                    onChange={(e) =>
                      setEditLeaseForm({ ...editLeaseForm, nextIncreaseDate: e.target.value })
                    }
                  />
                </div>
                <label className="flex items-center gap-2 text-sm sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={editLeaseForm.kahramaaIncluded}
                    onChange={(e) =>
                      setEditLeaseForm({ ...editLeaseForm, kahramaaIncluded: e.target.checked })
                    }
                  />
                  {editLeaseForm.kahramaaIncluded
                    ? t('rental.kahramaaIncluded')
                    : t('rental.kahramaaExcluded')}
                </label>
              </div>
              <div className="mt-4 flex gap-2">
                <Button
                  onClick={() => updateLease.mutate()}
                  disabled={
                    updateLease.isPending ||
                    !editLeaseForm.startDate ||
                    !Number(editLeaseForm.monthlyRent) ||
                    !Number(editLeaseForm.dueDay)
                  }
                >
                  {t('rental.saveLease')}
                </Button>
                <Button variant="outline" onClick={() => setEditingLease(null)}>
                  {t('rental.close')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {portalLease && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-2 sm:items-center">
            <div className="w-full max-w-md rounded-xl bg-background p-4 shadow-xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{t('rental.portalLink')}</h2>
                  <p className="text-sm text-muted-foreground">
                    {portalLease.unit?.property?.name} · {portalLease.unit?.name} ·{' '}
                    {portalLease.rentalTenant?.name}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setPortalLease(null)}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <p className="mt-2 text-sm text-muted-foreground">{t('rental.portalHint')}</p>
              <p className="mt-2 text-sm font-medium">
                {portalStatus?.active ? t('rental.portalActive') : t('rental.portalInactive')}
                {portalStatus?.lastUsedAt
                  ? ` · ${t('rental.portalLastUsed')}: ${new Date(portalStatus.lastUsedAt).toLocaleString()}`
                  : ''}
              </p>
              {portalUrl ? (
                <div className="mt-3 space-y-2">
                  <Input readOnly value={portalUrl} onFocus={(e) => e.target.select()} />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={copyPortal}>
                      {t('rental.portalCopy')}
                    </Button>
                    {whatsAppLink(portalLease.rentalTenant?.phone, portalUrl) ? (
                      <Button size="sm" variant="outline" asChild>
                        <a
                          href={whatsAppLink(portalLease.rentalTenant?.phone, portalUrl)!}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <MessageCircle className="mr-1 h-4 w-4" aria-hidden />
                          {t('rental.portalWhatsApp')}
                        </a>
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button onClick={() => generatePortal.mutate()} disabled={generatePortal.isPending}>
                  {portalStatus?.active ? t('rental.portalRegenerate') : t('rental.portalGenerate')}
                </Button>
                {portalStatus?.active ? (
                  <Button
                    variant="outline"
                    onClick={() => revokePortal.mutate()}
                    disabled={revokePortal.isPending}
                  >
                    {t('rental.portalRevoke')}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => setPortalLease(null)}>
                  {t('rental.close')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {renewingLease && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-2 sm:items-center">
            <div className="w-full max-w-md rounded-xl bg-background p-4 shadow-xl">
              <h2 className="font-semibold">{t('rental.renewLease')}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {renewingLease.unit?.property?.name} · {renewingLease.unit?.name} ·{' '}
                {renewingLease.rentalTenant?.name} · {renewingLease.startDate} →{' '}
                {renewingLease.endDate ?? '…'}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">{t('rental.renewHint')}</p>
              <div className="mt-3">
                <Label>
                  {t('rental.newRent')} ({currency})
                </Label>
                <Input
                  type="number"
                  min="0"
                  value={renewRent}
                  onChange={(e) => setRenewRent(e.target.value)}
                />
              </div>
              <div className="mt-4 flex gap-2">
                <Button
                  onClick={() => renewLease.mutate()}
                  disabled={renewLease.isPending || !Number(renewRent)}
                >
                  {t('rental.renew')}
                </Button>
                <Button variant="outline" onClick={() => setRenewingLease(null)}>
                  {t('rental.close')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {depositLease && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-2 sm:items-center">
            <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-xl bg-background p-4 shadow-xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{t('rental.depositSettle')}</h2>
                  <p className="text-sm text-muted-foreground">
                    {depositLease.unit?.property?.name} · {depositLease.unit?.name} ·{' '}
                    {depositLease.rentalTenant?.name}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setDepositLease(null)}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between">
                  <dt>{t('rental.depositTotal')}</dt>
                  <dd>{money(depositLease.securityDepositAmount)}</dd>
                </div>
                <div className="flex justify-between font-semibold">
                  <dt>{t('rental.depositBalance')}</dt>
                  <dd>
                    {money(depositLease.depositBalance ?? depositLease.securityDepositAmount)}
                  </dd>
                </div>
              </dl>
              {Number(depositLease.depositBalance ?? depositLease.securityDepositAmount) > 0 ? (
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <div>
                    <Label>{t('rental.chargeType')}</Label>
                    <select
                      className={selectClass}
                      value={depositForm.type}
                      onChange={(e) =>
                        setDepositForm({
                          ...depositForm,
                          type: e.target.value as typeof depositForm.type,
                        })
                      }
                    >
                      <option value="REFUND">{t('rental.depositRefund')}</option>
                      <option value="ADJUSTMENT">{t('rental.depositAdjust')}</option>
                      <option value="DEDUCTION">{t('rental.depositDeduction')}</option>
                    </select>
                  </div>
                  <div>
                    <Label>
                      {t('rental.amount')} ({currency})
                    </Label>
                    <Input
                      type="number"
                      min="0"
                      value={depositForm.amount}
                      onChange={(e) => setDepositForm({ ...depositForm, amount: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label>{t('rental.method')}</Label>
                    <select
                      className={selectClass}
                      value={depositForm.method}
                      onChange={(e) =>
                        setDepositForm({
                          ...depositForm,
                          method: e.target.value as 'CASH' | 'BANK',
                        })
                      }
                    >
                      <option value="CASH">{t('rental.depositMethodCash')}</option>
                      <option value="BANK">{t('rental.depositMethodBank')}</option>
                    </select>
                  </div>
                  {depositForm.type === 'ADJUSTMENT' ? (
                    <div>
                      <Label>{t('rental.depositInvoice')}</Label>
                      <select
                        className={selectClass}
                        value={depositForm.rentInvoiceId}
                        onChange={(e) =>
                          setDepositForm({ ...depositForm, rentInvoiceId: e.target.value })
                        }
                      >
                        <option value="">{t('rental.depositInvoice')}</option>
                        {(invoices.data?.items ?? [])
                          .filter(
                            (invoice) =>
                              invoice.leaseId === depositLease.id && Number(invoice.dueAmount) > 0,
                          )
                          .map((invoice) => (
                            <option key={invoice.id} value={invoice.id}>
                              {invoice.number} · {invoice.period} · {t('rental.due')}{' '}
                              {money(invoice.dueAmount)}
                            </option>
                          ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <Label>{t('rental.depositReference')}</Label>
                      <Input
                        value={depositForm.reference}
                        onChange={(e) =>
                          setDepositForm({ ...depositForm, reference: e.target.value })
                        }
                      />
                    </div>
                  )}
                  <div className="sm:col-span-2">
                    <Label>{t('rental.depositNote')}</Label>
                    <Input
                      value={depositForm.note}
                      onChange={(e) => setDepositForm({ ...depositForm, note: e.target.value })}
                    />
                  </div>
                </div>
              ) : null}
              <h3 className="mt-4 text-sm font-semibold">{t('rental.depositHistory')}</h3>
              <ul className="mt-1 divide-y text-sm">
                {(depositLease.depositTransactions ?? []).map((tx) => (
                  <li key={tx.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="font-medium">{depositTypeLabel(tx.type)}</span>
                    <span>{money(tx.amount)}</span>
                    <span className="text-muted-foreground">
                      {tx.method}
                      {tx.rentInvoice ? ` · ${tx.rentInvoice.number}` : ''}
                      {tx.note ? ` · ${tx.note}` : ''}
                    </span>
                    <span className="ml-auto text-muted-foreground">
                      {String(tx.createdAt).slice(0, 10)}
                    </span>
                  </li>
                ))}
                {(depositLease.depositTransactions ?? []).length === 0 ? (
                  <li className="py-2 text-muted-foreground">{t('rental.depositNoHistory')}</li>
                ) : null}
              </ul>
              <div className="mt-4 flex gap-2">
                {Number(depositLease.depositBalance ?? depositLease.securityDepositAmount) > 0 ? (
                  <Button
                    onClick={() => settleDeposit.mutate()}
                    disabled={
                      settleDeposit.isPending ||
                      !Number(depositForm.amount) ||
                      Number(depositForm.amount) >
                        Number(depositLease.depositBalance ?? depositLease.securityDepositAmount) ||
                      (depositForm.type === 'ADJUSTMENT' && !depositForm.rentInvoiceId) ||
                      (depositForm.type === 'DEDUCTION' && !depositForm.note.trim())
                    }
                  >
                    {t('rental.depositSettle')}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => setDepositLease(null)}>
                  {t('rental.close')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {selected && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-2 sm:items-center">
            <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-xl bg-background p-4 shadow-xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">
                    {selected.number} · {selected.period}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {selected.lease?.rentalTenant?.name} · {selected.lease?.unit?.property?.name} ·{' '}
                    {selected.lease?.unit?.name}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setSelected(null)}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between">
                  <dt>{t('rental.rent')}</dt>
                  <dd>{money(selected.rentAmount)}</dd>
                </div>
                {(selected.charges ?? []).map((charge) => (
                  <div
                    key={charge.id}
                    className={`flex justify-between ${charge.waivedAt ? 'text-muted-foreground line-through' : ''}`}
                  >
                    <dt>
                      {chargeTypeLabel(charge.type)}
                      {charge.waivedAt ? ` (${t('rental.lateFeeWaived')})` : ''}
                    </dt>
                    <dd>{money(charge.amount)}</dd>
                  </div>
                ))}
                <div className="flex justify-between font-semibold">
                  <dt>{t('rental.total')}</dt>
                  <dd>{money(selected.totalAmount)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt>{t('rental.paid')}</dt>
                  <dd>{money(selected.paidAmount)}</dd>
                </div>
                <div className="flex justify-between font-semibold">
                  <dt>{t('rental.due')}</dt>
                  <dd>{money(selected.dueAmount)}</dd>
                </div>
              </dl>
              {(selected.payments ?? []).length > 0 ? (
                <div className="mt-3">
                  <h3 className="text-sm font-semibold">{t('rental.payments')}</h3>
                  <ul className="text-sm">
                    {(selected.payments ?? []).map((payment) => (
                      <li key={payment.id} className="flex justify-between">
                        <span>
                          {payment.method} ·{' '}
                          {new Date(payment.paidAt).toLocaleDateString('en-GB', {
                            timeZone: 'Asia/Dhaka',
                          })}
                        </span>
                        <span>{money(payment.amount)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {Number(selected.lateFeeAmount ?? 0) > 0 &&
              (selected.status === 'UNPAID' || selected.status === 'PARTIAL') ? (
                <div className="mt-3">
                  <Button
                    variant="outline"
                    onClick={() => waiveLateFee.mutate()}
                    disabled={waiveLateFee.isPending}
                  >
                    {t('rental.waiveLateFee')} ({money(selected.lateFeeAmount ?? '0')})
                  </Button>
                </div>
              ) : null}

              {(selected.status === 'UNPAID' || selected.status === 'PARTIAL') && (
                <>
                  <div className="mt-4 grid gap-2 sm:grid-cols-3">
                    <Input
                      type="number"
                      min="0"
                      placeholder={`${t('rental.amount')} (${currency})`}
                      value={collectForm.amount}
                      onChange={(e) => setCollectForm({ ...collectForm, amount: e.target.value })}
                    />
                    <select
                      className={selectClass}
                      value={collectForm.method}
                      onChange={(e) => setCollectForm({ ...collectForm, method: e.target.value })}
                    >
                      {['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'].map((method) => (
                        <option key={method} value={method}>
                          {method}
                        </option>
                      ))}
                    </select>
                    <Button
                      onClick={() => collect.mutate()}
                      disabled={!collectForm.amount || Number(selected.dueAmount) <= 0}
                    >
                      {t('rental.collect')}
                    </Button>
                  </div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    <select
                      className={selectClass}
                      value={chargeForm.type}
                      onChange={(e) =>
                        setChargeForm({
                          ...chargeForm,
                          type: e.target.value as typeof chargeForm.type,
                        })
                      }
                    >
                      <option value="GAS">{t('rental.chargeGas')}</option>
                      <option value="WATER">{t('rental.chargeWater')}</option>
                      <option value="ELECTRICITY">{t('rental.chargeElectricity')}</option>
                      <option value="KAHRAMAA">{t('rental.chargeKahramaa')}</option>
                      <option value="OTHER">{t('rental.chargeOther')}</option>
                    </select>
                    <Input
                      type="number"
                      min="0"
                      placeholder={`${t('rental.amount')} (${currency})`}
                      value={chargeForm.amount}
                      onChange={(e) => setChargeForm({ ...chargeForm, amount: e.target.value })}
                    />
                    <Button
                      variant="outline"
                      onClick={() => addCharge.mutate()}
                      disabled={!chargeForm.amount}
                    >
                      {t('rental.addCharge')}
                    </Button>
                  </div>
                </>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => printReceipt(selected, 'A4')}>
                  <Printer className="mr-1 h-4 w-4" aria-hidden />
                  {t('receipt.printA4')}
                </Button>
                <Button variant="outline" onClick={() => printReceipt(selected, '80mm')}>
                  <Printer className="mr-1 h-4 w-4" aria-hidden />
                  {t('receipt.print80')}
                </Button>
                {selected.status !== 'VOID' && Number(selected.paidAmount) === 0 ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      voidInvoice.mutate(selected.id);
                      setSelected(null);
                    }}
                  >
                    {t('rental.void')}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => setSelected(null)}>
                  {t('rental.close')}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
