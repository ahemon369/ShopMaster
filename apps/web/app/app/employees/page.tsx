'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { PayslipModal } from '@/components/payslip';
import { useBusiness } from '@/lib/use-business';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Employee } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { formatDhakaDateTime, formatDhakaTime } from '../../../lib/datetime';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'LEAVE'] as const;
const METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD'] as const;

type Tab = 'employees' | 'attendance' | 'payroll' | 'commission' | 'activity';
const TABS: { id: Tab; labelKey: string }[] = [
  { id: 'employees', labelKey: 'nav.employees' },
  { id: 'attendance', labelKey: 'employees.attendance' },
  { id: 'payroll', labelKey: 'employees.payrollSalary' },
  { id: 'commission', labelKey: 'employees.commission' },
  { id: 'activity', labelKey: 'employees.activityLogs' },
];

function SectionError({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useLang();
  return (
    <p className="text-sm text-destructive">
      {message}{' '}
      <button type="button" className="underline" onClick={retry}>
        {t('employees.retry')}
      </button>
    </p>
  );
}

export default function EmployeesPage() {
  const { money: taka, timezone, today: businessToday, currencyLabel } = useBusiness();
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const today = businessToday();
  const [tab, setTab] = useState<Tab>('employees');
  const [showPayslip, setShowPayslip] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  // employee form (create + edit selected)
  const [editing, setEditing] = useState<Employee | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [designation, setDesignation] = useState('');
  const [department, setDepartment] = useState('');
  const [branchId, setBranchId] = useState('');
  const [membershipId, setMembershipId] = useState('');
  const [salary, setSalary] = useState('');
  const [salaryType, setSalaryType] = useState<'MONTHLY' | 'DAILY'>('MONTHLY');
  const [commissionRate, setCommissionRate] = useState('');
  const [categoryRates, setCategoryRates] = useState<{ categoryId: string; rate: string }[]>([]);
  const [joinedAt, setJoinedAt] = useState('');
  const [address, setAddress] = useState('');
  const [nid, setNid] = useState('');

  // attendance
  const [attDate, setAttDate] = useState(today);
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [month, setMonth] = useState(today.slice(0, 7));
  const [monthEmployeeId, setMonthEmployeeId] = useState('');

  // salary
  const [salaryEmployeeId, setSalaryEmployeeId] = useState('');
  const [salaryTypeEntry, setSalaryTypeEntry] = useState<
    'SALARY' | 'ADVANCE' | 'BONUS' | 'DEDUCTION'
  >('SALARY');
  const [salaryAmount, setSalaryAmount] = useState('');
  const [salaryMethod, setSalaryMethod] = useState<string>('CASH');
  const [salaryBankId, setSalaryBankId] = useState('');
  const [salaryNote, setSalaryNote] = useState('');
  const [historyEmployeeId, setHistoryEmployeeId] = useState('');

  // commission payout
  const [commEmployeeId, setCommEmployeeId] = useState('');
  const [commAmount, setCommAmount] = useState('');
  const [commMethod, setCommMethod] = useState<string>('CASH');
  const [commBankId, setCommBankId] = useState('');
  const [commNote, setCommNote] = useState('');
  const [commDetailId, setCommDetailId] = useState('');

  const employees = useQuery({
    queryKey: ['employees', search],
    // API DTO takes status=ALL (includeInactive is payroll-only; sending it
    // here 400s on forbidNonWhitelisted — live QA 2026-12-25).
    queryFn: () => api.employees({ search: search || undefined, status: 'ALL' }),
    enabled: ready,
  });
  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => api.branches(),
    enabled: ready,
  });
  const members = useQuery({
    queryKey: ['members'],
    queryFn: () => api.members(),
    enabled: ready && tab === 'employees',
  });
  const board = useQuery({
    queryKey: ['attendance', attDate],
    queryFn: () => api.attendance({ date: attDate }),
    enabled: ready && tab === 'attendance',
  });
  const monthAttendance = useQuery({
    queryKey: ['attendance-month', monthEmployeeId, month],
    queryFn: () => api.employeeAttendance(monthEmployeeId, month),
    enabled: ready && tab === 'attendance' && Boolean(monthEmployeeId),
  });
  const payroll = useQuery({
    queryKey: ['payroll', month],
    queryFn: () => api.payroll(month),
    enabled: ready && tab === 'payroll',
  });
  const salaryHistory = useQuery({
    queryKey: ['salary-history', historyEmployeeId],
    queryFn: () => api.salaryHistory(historyEmployeeId),
    enabled: ready && tab === 'payroll' && Boolean(historyEmployeeId),
  });
  const bankAccounts = useQuery({
    queryKey: ['accounting', 'bank-accounts'],
    queryFn: () => api.bankAccounts(),
    enabled: ready && (tab === 'payroll' || tab === 'commission'),
  });
  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: () => api.categories(),
    enabled: ready && tab === 'employees',
  });
  const commission = useQuery({
    queryKey: ['commission', month],
    queryFn: () => api.commissionReport(month),
    enabled: ready && (tab === 'commission' || tab === 'payroll'),
  });
  const commissionDetail = useQuery({
    queryKey: ['commission-detail', commDetailId || historyEmployeeId, month],
    queryFn: () => api.commissionDetail(commDetailId || historyEmployeeId, month),
    enabled:
      ready &&
      ((tab === 'commission' && Boolean(commDetailId)) ||
        (tab === 'payroll' && Boolean(historyEmployeeId))),
  });
  const activity = useQuery({
    queryKey: ['activity-logs'],
    queryFn: () => api.activityLogs({ pageSize: '50' }),
    enabled: ready && tab === 'activity',
  });

  // Seed the mark selects from the loaded board.
  useEffect(() => {
    if (board.data) {
      const next: Record<string, string> = {};
      for (const item of board.data.items) next[item.employeeId] = item.status ?? 'PRESENT';
      setMarks(next);
    }
  }, [board.data]);

  const invalidate = () => {
    for (const key of [
      ['employees'],
      ['attendance'],
      ['attendance-month'],
      ['payroll'],
      ['commission'],
      ['commission-detail'],
      ['salespeople'],
      ['salary-history'],
      ['accounting'],
      ['dashboard'],
    ]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };
  const fail = (err: Error) => setError(err.message);
  const statusLabel = (s: string) =>
    t(
      `employees.status${s
        .split('_')
        .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
        .join('')}` as never,
    );
  const methodLabel = (m: string) =>
    m === 'CASH'
      ? t('employees.methodCash')
      : m === 'BANK'
        ? t('employees.methodBank')
        : m === 'BKASH'
          ? t('employees.methodBkash')
          : m === 'NAGAD'
            ? t('employees.methodNagad')
            : m;
  const salaryTypeLabel = (type: string) =>
    type === 'SALARY'
      ? t('employees.salary')
      : type === 'ADVANCE'
        ? t('employees.advance')
        : type === 'BONUS'
          ? t('employees.bonus')
          : type === 'DEDUCTION'
            ? t('employees.deduction')
            : type;

  const resetForm = () => {
    setEditing(null);
    setName('');
    setPhone('');
    setEmail('');
    setDesignation('');
    setDepartment('');
    setBranchId('');
    setMembershipId('');
    setSalary('');
    setSalaryType('MONTHLY');
    setCommissionRate('');
    setCategoryRates([]);
    setJoinedAt('');
    setAddress('');
    setNid('');
  };

  const saveEmployee = useMutation({
    mutationFn: () => {
      const input = {
        name: name.trim(),
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        designation: designation.trim() || undefined,
        department: department.trim() || undefined,
        branchId: branchId || undefined,
        membershipId: membershipId || undefined,
        address: address.trim() || undefined,
        nid: nid.trim() || undefined,
        salary: salary ? Number(salary) : undefined,
        salaryType,
        commissionRatePercent: commissionRate ? Number(commissionRate) : 0,
        commissionCategoryRates: Object.fromEntries(
          categoryRates
            .filter((r) => r.categoryId && r.rate !== '')
            .map((r) => [r.categoryId, Number(r.rate)]),
        ),
        joinedAt: joinedAt || undefined,
      };
      return editing ? api.updateEmployee(editing.id, input) : api.createEmployee(input);
    },
    onSuccess: (emp) => {
      setError(null);
      setNotice(
        editing
          ? `${t('employees.employee')} ${emp.name} ${t('employees.updatedSuffix')}`
          : `${t('employees.employee')} ${emp.name} ${t('employees.addedSuffix')}`,
      );
      resetForm();
      invalidate();
    },
    onError: fail,
  });
  const archiveEmployee = useMutation({
    mutationFn: (id: string) => api.archiveEmployee(id),
    onSuccess: () => {
      setNotice(t('employees.archivedNotice'));
      invalidate();
    },
    onError: fail,
  });
  const markAll = useMutation({
    mutationFn: () =>
      api.markAttendance({
        date: attDate,
        entries: Object.entries(marks).map(([employeeId, status]) => ({ employeeId, status })),
      }),
    onSuccess: () => {
      setError(null);
      setNotice(`${t('employees.attendanceSavedFor')} ${attDate}.`);
      invalidate();
    },
    onError: fail,
  });
  const checkIn = useMutation({
    mutationFn: () => api.checkIn(),
    onSuccess: () => {
      setNotice(t('employees.checkedIn'));
      invalidate();
    },
    onError: fail,
  });
  const checkOut = useMutation({
    mutationFn: () => api.checkOut(),
    onSuccess: () => {
      setNotice(t('employees.checkedOut'));
      invalidate();
    },
    onError: fail,
  });
  const paySalary = useMutation({
    mutationFn: () =>
      api.paySalary(salaryEmployeeId, {
        periodMonth: month,
        type: salaryTypeEntry,
        amount: Number(salaryAmount),
        method: salaryMethod,
        bankAccountId: salaryMethod === 'BANK' && salaryBankId ? salaryBankId : undefined,
        note: salaryNote.trim() || undefined,
      }),
    onSuccess: (entry) => {
      setError(null);
      setNotice(
        `${salaryTypeLabel(entry.type)} ${taka(entry.amount)} ${t('employees.recordedFor')} ${entry.employee?.name ?? t('employees.employeeLower')} (${entry.periodMonth}).`,
      );
      setSalaryAmount('');
      setSalaryNote('');
      setHistoryEmployeeId(salaryEmployeeId);
      invalidate();
    },
    onError: fail,
  });
  const voidSalary = useMutation({
    mutationFn: (id: string) => api.voidSalary(id, 'Voided from employees page'),
    onSuccess: () => {
      setNotice(t('employees.voidedNotice'));
      invalidate();
    },
    onError: fail,
  });

  const payCommission = useMutation({
    mutationFn: () =>
      api.payCommission(commEmployeeId, {
        periodMonth: month,
        amount: commAmount ? Number(commAmount) : undefined,
        method: commMethod,
        bankAccountId: commMethod === 'BANK' && commBankId ? commBankId : undefined,
        note: commNote.trim() || undefined,
      }),
    onSuccess: (entry) => {
      setError(null);
      setNotice(
        `${t('employees.commissionPaidNotice')}: ${taka(entry.amount)} — ${entry.employee?.name ?? ''} (${entry.periodMonth}).`,
      );
      setCommAmount('');
      setCommNote('');
      setCommDetailId(commEmployeeId);
      invalidate();
    },
    onError: fail,
  });
  const voidCommission = useMutation({
    mutationFn: (id: string) => api.voidCommissionPayout(id, 'Voided from employees page'),
    onSuccess: () => {
      setNotice(t('employees.commissionVoidedNotice'));
      invalidate();
    },
    onError: fail,
  });

  function onSave(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) saveEmployee.mutate();
  }
  function startEdit(emp: Employee) {
    setEditing(emp);
    setName(emp.name);
    setPhone(emp.phone ?? '');
    setEmail(emp.email ?? '');
    setDesignation(emp.designation ?? '');
    setDepartment(emp.department ?? '');
    setBranchId(emp.branchId ?? '');
    setMembershipId(emp.membershipId ?? '');
    setSalary(emp.salary ?? '');
    setSalaryType(emp.salaryType);
    setCommissionRate(
      emp.commissionRatePercent ? String(emp.commissionRatePercent) : '',
    );
    setCategoryRates(
      Object.entries(emp.commissionCategoryRates ?? {}).map(([categoryId, rate]) => ({
        categoryId,
        rate: String(rate),
      })),
    );
    setJoinedAt(emp.joinedAt ?? '');
    setAddress(emp.address ?? '');
    setNid('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const employeeOptions = (employees.data?.items ?? []).filter((e) => e.isActive);
  const memberOptions = (members.data ?? []).filter(
    (m) =>
      !(employees.data?.items ?? []).some(
        (e) => e.membershipId === m.membershipId && e.id !== editing?.id,
      ),
  );

  return (
    <AppShell>
      <div className="space-y-4">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Briefcase className="h-5 w-5" aria-hidden /> {t('nav.employees')}
        </h1>
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">
            {notice}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-1" role="tablist" aria-label={t('employees.sections')}>
          {TABS.map((tabItem) => (
            <Button
              key={tabItem.id}
              type="button"
              size="sm"
              variant={tab === tabItem.id ? 'default' : 'outline'}
              onClick={() => setTab(tabItem.id)}
            >
              {t(tabItem.labelKey as never)}
            </Button>
          ))}
          <span className="ml-auto flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={checkIn.isPending}
              onClick={() => checkIn.mutate()}
            >
              {t('employees.myCheckIn')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={checkOut.isPending}
              onClick={() => checkOut.mutate()}
            >
              {t('employees.myCheckOut')}
            </Button>
          </span>
        </div>

        {tab === 'employees' ? (
          <div className="space-y-4">
            <form
              onSubmit={onSave}
              className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4"
            >
              <div className="min-w-44 flex-1 space-y-1">
                <Label htmlFor="emp-name">{t('common.name')}</Label>
                <Input
                  id="emp-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-phone">{t('common.phone')}</Label>
                <Input
                  id="emp-phone"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="017…"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-designation">{t('employees.designation')}</Label>
                <Input
                  id="emp-designation"
                  value={designation}
                  onChange={(e) => setDesignation(e.target.value)}
                  placeholder={t('employees.designationPh')}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-department">{t('employees.department')}</Label>
                <Input
                  id="emp-department"
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-branch">{t('employees.branch')}</Label>
                <select
                  id="emp-branch"
                  className={selectClass}
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                >
                  <option value="">{t('employees.noBranch')}</option>
                  {(branches.data ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-member">{t('employees.loginAccount')}</Label>
                <select
                  id="emp-member"
                  className={selectClass}
                  value={membershipId}
                  onChange={(e) => setMembershipId(e.target.value)}
                >
                  <option value="">{t('employees.notLinked')}</option>
                  {memberOptions.map((m) => (
                    <option key={m.membershipId} value={m.membershipId}>
                      {m.user.fullName} ({m.roleLabel})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-salary">{currencyLabel(t('employees.salaryTaka'))}</Label>
                <Input
                  id="emp-salary"
                  value={salary}
                  inputMode="decimal"
                  onChange={(e) => setSalary(e.target.value)}
                  className="w-32"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-salary-type">{t('employees.salaryType')}</Label>
                <select
                  id="emp-salary-type"
                  className={selectClass}
                  value={salaryType}
                  onChange={(e) => setSalaryType(e.target.value as 'MONTHLY' | 'DAILY')}
                >
                  <option value="MONTHLY">{t('employees.monthly')}</option>
                  <option value="DAILY">{t('employees.dailyRate')}</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-commission-rate">{t('employees.commissionRate')}</Label>
                <Input
                  id="emp-commission-rate"
                  value={commissionRate}
                  inputMode="decimal"
                  placeholder="0"
                  title={t('employees.commissionRateHelp')}
                  onChange={(e) => setCommissionRate(e.target.value)}
                  className="w-32"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-joined">{t('employees.joined')}</Label>
                <Input
                  id="emp-joined"
                  type="date"
                  value={joinedAt}
                  onChange={(e) => setJoinedAt(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-email">{t('employees.email')}</Label>
                <Input
                  id="emp-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="min-w-44 flex-1 space-y-1">
                <Label htmlFor="emp-address">{t('common.address')}</Label>
                <Input
                  id="emp-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-nid">{t('employees.nidMasked')}</Label>
                <Input
                  id="emp-nid"
                  value={nid}
                  onChange={(e) => setNid(e.target.value)}
                  placeholder={editing?.nidMasked ?? ''}
                />
              </div>
              <div className="w-full space-y-2">
                <Label>{t('employees.commissionCategoryRates')}</Label>
                {categoryRates.map((row, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <select
                      className={selectClass}
                      aria-label={t('employees.commissionCategory')}
                      value={row.categoryId}
                      onChange={(e) =>
                        setCategoryRates((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, categoryId: e.target.value } : r,
                          ),
                        )
                      }
                    >
                      <option value="">{t('employees.commissionCategory')}</option>
                      {(categories.data ?? [])
                        .filter((c) => c.isActive)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                    </select>
                    <Input
                      value={row.rate}
                      inputMode="decimal"
                      placeholder="%"
                      aria-label={t('employees.commissionRate')}
                      onChange={(e) =>
                        setCategoryRates((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, rate: e.target.value } : r)),
                        )
                      }
                      className="w-24"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setCategoryRates((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      {t('employees.commissionRemoveOverride')}
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setCategoryRates((prev) => [...prev, { categoryId: '', rate: '' }])
                  }
                >
                  {t('employees.commissionAddOverride')}
                </Button>
              </div>
              <Button type="submit" disabled={saveEmployee.isPending || !name.trim()}>
                {editing ? t('employees.saveChanges') : t('employees.addEmployee')}
              </Button>
              {editing ? (
                <Button type="button" variant="outline" onClick={resetForm}>
                  {t('employees.cancelEdit')}
                </Button>
              ) : null}
            </form>

            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('employees.searchPh')}
              className="max-w-sm"
              aria-label={t('employees.searchAria')}
            />

            <section className="rounded-xl border bg-card p-4">
              {employees.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('employees.loadingEmployees')}</p>
              ) : employees.isError ? (
                <SectionError
                  message={t('employees.couldNotLoadEmployees')}
                  retry={() => employees.refetch()}
                />
              ) : !employees.data || employees.data.items.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  {t('employees.noEmployees')}
                </p>
              ) : (
                <ul className="divide-y text-sm">
                  {employees.data.items.map((emp) => (
                    <li key={emp.id} className="flex flex-wrap items-center gap-3 py-3">
                      <span className="min-w-56 flex-1">
                        <span className="block font-medium">
                          {emp.name}
                          {emp.isActive ? '' : ` ${t('employees.archivedSuffix')}`}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {[emp.designation, emp.department, emp.branch?.name, emp.phone]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                          {emp.membership
                            ? ` · ${t('employees.loginPrefix')} ${emp.membership.user?.email ?? ''} (${emp.membership.role?.name ?? ''})`
                            : ''}
                          {emp.nidMasked ? ` · NID ${emp.nidMasked}` : ''}
                        </span>
                      </span>
                      <span className="text-muted-foreground">
                        {emp.commissionRatePercent
                          ? `${emp.commissionRatePercent}% ${t('employees.commissionRateBadge')} · `
                          : ''}
                        {emp.salary !== null
                          ? `${taka(emp.salary)} / ${emp.salaryType === 'DAILY' ? t('employees.perDay') : t('employees.perMonth')}`
                          : t('employees.salaryHidden')}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => startEdit(emp)}
                      >
                        {t('employees.edit')}
                      </Button>
                      {emp.isActive ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={archiveEmployee.isPending}
                          onClick={() => archiveEmployee.mutate(emp.id)}
                        >
                          {t('employees.archive')}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : null}

        {tab === 'attendance' ? (
          <div className="space-y-4">
            <section className="rounded-xl border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <Label htmlFor="att-date">{t('common.date')}</Label>
                  <Input
                    id="att-date"
                    type="date"
                    value={attDate}
                    onChange={(e) => setAttDate(e.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  disabled={markAll.isPending || Object.keys(marks).length === 0}
                  onClick={() => markAll.mutate()}
                >
                  {t('employees.saveAttendance')}
                </Button>
                {board.data ? (
                  <span className="text-sm text-muted-foreground">
                    {t('employees.present')} {board.data.counts.PRESENT ?? 0} ·{' '}
                    {t('employees.late')} {board.data.counts.LATE ?? 0} · {t('employees.halfDay')}{' '}
                    {board.data.counts.HALF_DAY ?? 0} · {t('employees.absent')}{' '}
                    {board.data.counts.ABSENT ?? 0} · {t('employees.leave')}{' '}
                    {board.data.counts.LEAVE ?? 0} · {t('employees.unmarked')}{' '}
                    {board.data.counts.UNMARKED ?? 0}
                  </span>
                ) : null}
              </div>
              {board.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('employees.loadingAttendance')}</p>
              ) : board.isError ? (
                <SectionError
                  message={t('employees.couldNotLoadAttendance')}
                  retry={() => board.refetch()}
                />
              ) : !board.data || board.data.items.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t('employees.noActiveToMark')}
                </p>
              ) : (
                <ul className="divide-y text-sm">
                  {board.data.items.map((item) => (
                    <li key={item.employeeId} className="flex flex-wrap items-center gap-3 py-2">
                      <span className="min-w-52 flex-1">
                        <span className="block font-medium">{item.employee?.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {item.employee?.designation ?? ''}
                          {item.checkInAt
                            ? ` · ${t('employees.inPrefix')} ${formatDhakaTime(item.checkInAt, timezone)}`
                            : ''}
                          {item.checkOutAt
                            ? ` · ${t('employees.outPrefix')} ${formatDhakaTime(item.checkOutAt, timezone)}`
                            : ''}
                          {item.status === null ? ` · ${t('employees.notMarkedYet')}` : ''}
                        </span>
                      </span>
                      <select
                        className={`${selectClass} h-9`}
                        aria-label={`${t('employees.attendanceStatusFor')} ${item.employee?.name ?? t('employees.employeeLower')}`}
                        value={marks[item.employeeId] ?? 'PRESENT'}
                        onChange={(e) =>
                          setMarks((prev) => ({ ...prev, [item.employeeId]: e.target.value }))
                        }
                      >
                        {STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {statusLabel(s)}
                          </option>
                        ))}
                      </select>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-xl border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <h2 className="font-semibold">{t('employees.monthlyAttendance')}</h2>
                <div className="space-y-1">
                  <Label htmlFor="att-month-emp">{t('employees.employee')}</Label>
                  <select
                    id="att-month-emp"
                    className={selectClass}
                    value={monthEmployeeId}
                    onChange={(e) => setMonthEmployeeId(e.target.value)}
                  >
                    <option value="">{t('employees.selectEmployee')}</option>
                    {employeeOptions.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="att-month">{t('employees.month')}</Label>
                  <Input
                    id="att-month"
                    type="month"
                    value={month}
                    onChange={(e) => setMonth(e.target.value)}
                  />
                </div>
              </div>
              {!monthEmployeeId ? (
                <p className="text-sm text-muted-foreground">{t('employees.pickEmployee')}</p>
              ) : monthAttendance.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('employees.loading')}</p>
              ) : monthAttendance.isError ? (
                <SectionError
                  message={t('employees.couldNotLoadMonthly')}
                  retry={() => monthAttendance.refetch()}
                />
              ) : monthAttendance.data ? (
                <p className="text-sm">
                  {monthAttendance.data.employee.name} · {monthAttendance.data.month}:{' '}
                  {t('employees.present')} {monthAttendance.data.counts.PRESENT ?? 0},{' '}
                  {t('employees.late')} {monthAttendance.data.counts.LATE ?? 0},{' '}
                  {t('employees.halfDay')} {monthAttendance.data.counts.HALF_DAY ?? 0},{' '}
                  {t('employees.absent')} {monthAttendance.data.counts.ABSENT ?? 0},{' '}
                  {t('employees.leave')} {monthAttendance.data.counts.LEAVE ?? 0} (
                  {monthAttendance.data.recordedDays} {t('employees.daysRecorded')})
                </p>
              ) : null}
            </section>
          </div>
        ) : null}

        {tab === 'payroll' ? (
          <div className="space-y-4">
            <section className="rounded-xl border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <h2 className="font-semibold">{t('employees.payroll')}</h2>
                <div className="space-y-1">
                  <Label htmlFor="pay-month">{t('employees.month')}</Label>
                  <Input
                    id="pay-month"
                    type="month"
                    value={month}
                    onChange={(e) => setMonth(e.target.value)}
                  />
                </div>
                {payroll.data ? (
                  <span className="text-sm text-muted-foreground">
                    {t('employees.expected')} {taka(payroll.data.totals.expectedPayable)} ·{' '}
                    {t('sales.paid')} {taka(payroll.data.totals.cashPaid)} ·{' '}
                    {t('employees.deductions')} {taka(payroll.data.totals.deductions)} ·{' '}
                    {t('employees.remaining')}{' '}
                    <span className="font-semibold text-foreground">
                      {taka(payroll.data.totals.remaining)}
                    </span>{' '}
                    · {t('employees.commissionUnpaid')}{' '}
                    {taka(payroll.data.totals.commissionUnpaid)}
                  </span>
                ) : null}
              </div>
              {payroll.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('employees.loadingPayroll')}</p>
              ) : payroll.isError ? (
                <SectionError
                  message={t('employees.couldNotLoadPayroll')}
                  retry={() => payroll.refetch()}
                />
              ) : !payroll.data || payroll.data.items.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t('employees.noActiveEmployees')}
                </p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b text-xs text-muted-foreground">
                          <th className="py-2 pr-2 font-medium">{t('employees.employee')}</th>
                          <th className="py-2 pr-2 font-medium">{t('employees.salary')}</th>
                          <th className="py-2 pr-2 font-medium">{t('employees.attendance')}</th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.expected')}
                          </th>
                          <th className="py-2 pr-2 text-right font-medium">{t('sales.paid')}</th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.deduction')}
                          </th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.remaining')}
                          </th>
                          <th className="py-2 text-right font-medium">
                            {t('employees.commissionUnpaid')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {payroll.data.items.map((i) => (
                          <tr key={i.employeeId}>
                            <td className="py-2 pr-2">
                              <button
                                type="button"
                                className="font-medium underline-offset-2 hover:underline"
                                onClick={() => {
                                  setHistoryEmployeeId(i.employeeId);
                                  setSalaryEmployeeId(i.employeeId);
                                }}
                              >
                                {i.name}
                              </button>
                              <span className="block text-xs text-muted-foreground">
                                {i.designation ?? ''}
                              </span>
                            </td>
                            <td className="py-2 pr-2">
                              {taka(i.salary)}
                              {i.salaryType === 'DAILY' ? `/${t('employees.perDay')}` : ''}
                            </td>
                            <td className="py-2 pr-2 text-xs text-muted-foreground">
                              P{i.attendance.PRESENT ?? 0} L{i.attendance.LATE ?? 0} H
                              {i.attendance.HALF_DAY ?? 0} A{i.attendance.ABSENT ?? 0} Lv
                              {i.attendance.LEAVE ?? 0}
                            </td>
                            <td className="py-2 pr-2 text-right">{taka(i.expectedPayable)}</td>
                            <td className="py-2 pr-2 text-right">{taka(i.cashPaid)}</td>
                            <td className="py-2 pr-2 text-right">{taka(i.deductions)}</td>
                            <td className="py-2 pr-2 text-right font-semibold">
                              {taka(i.remaining)}
                            </td>
                            <td className="py-2 text-right">{taka(i.commissionUnpaid)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">{payroll.data.formula}</p>
                </>
              )}
            </section>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (salaryEmployeeId && Number(salaryAmount) > 0) paySalary.mutate();
              }}
              className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4"
            >
              <div className="space-y-1">
                <Label htmlFor="sal-emp">{t('employees.employee')}</Label>
                <select
                  id="sal-emp"
                  className={selectClass}
                  value={salaryEmployeeId}
                  onChange={(e) => setSalaryEmployeeId(e.target.value)}
                  required
                >
                  <option value="">{t('employees.selectEmployee')}</option>
                  {employeeOptions.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sal-type">{t('employees.type')}</Label>
                <select
                  id="sal-type"
                  className={selectClass}
                  value={salaryTypeEntry}
                  onChange={(e) => setSalaryTypeEntry(e.target.value as typeof salaryTypeEntry)}
                >
                  <option value="SALARY">{t('employees.salary')}</option>
                  <option value="ADVANCE">{t('employees.advance')}</option>
                  <option value="BONUS">{t('employees.bonus')}</option>
                  <option value="DEDUCTION">{t('employees.deductionNonCash')}</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sal-amount">{currencyLabel(t('employees.amountTaka'))}</Label>
                <Input
                  id="sal-amount"
                  value={salaryAmount}
                  inputMode="decimal"
                  onChange={(e) => setSalaryAmount(e.target.value)}
                  required
                  className="w-32"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="sal-method">{t('employees.method')}</Label>
                <select
                  id="sal-method"
                  className={selectClass}
                  value={salaryMethod}
                  onChange={(e) => setSalaryMethod(e.target.value)}
                  disabled={salaryTypeEntry === 'DEDUCTION'}
                >
                  {METHODS.map((m) => (
                    <option key={m} value={m}>
                      {methodLabel(m)}
                    </option>
                  ))}
                </select>
              </div>
              {salaryMethod === 'BANK' && salaryTypeEntry !== 'DEDUCTION' ? (
                <div className="space-y-1">
                  <Label htmlFor="sal-bank">{t('employees.bankAccount')}</Label>
                  <select
                    id="sal-bank"
                    className={selectClass}
                    value={salaryBankId}
                    onChange={(e) => setSalaryBankId(e.target.value)}
                  >
                    <option value="">{t('employees.notTracked')}</option>
                    {(bankAccounts.data?.items ?? [])
                      .filter((b) => b.isActive)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} · {b.accountNumberMasked}
                        </option>
                      ))}
                  </select>
                </div>
              ) : null}
              <div className="min-w-40 flex-1 space-y-1">
                <Label htmlFor="sal-note">{t('employees.note')}</Label>
                <Input
                  id="sal-note"
                  value={salaryNote}
                  onChange={(e) => setSalaryNote(e.target.value)}
                  placeholder={`${t('employees.forMonth')} ${month}`}
                />
              </div>
              <Button
                type="submit"
                disabled={paySalary.isPending || !salaryEmployeeId || !(Number(salaryAmount) > 0)}
              >
                {t('employees.recordPayment')}
              </Button>
              <p className="w-full text-xs text-muted-foreground">{t('employees.payrollHelp')}</p>
            </form>

            {historyEmployeeId ? (
              <section className="rounded-xl border bg-card p-4">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h2 className="mr-auto font-semibold">
                    {t('employees.salaryHistory')}
                    {salaryHistory.data ? ` — ${salaryHistory.data.employee.name}` : ''}
                  </h2>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!salaryHistory.data}
                    onClick={() => setShowPayslip(true)}
                  >
                    {t('employees.payslip')} ({month})
                  </Button>
                </div>
                {salaryHistory.isLoading ? (
                  <p className="text-sm text-muted-foreground">{t('employees.loadingHistory')}</p>
                ) : salaryHistory.isError ? (
                  <SectionError
                    message={t('employees.couldNotLoadHistory')}
                    retry={() => salaryHistory.refetch()}
                  />
                ) : !salaryHistory.data || salaryHistory.data.items.length === 0 ? (
                  <p className="py-4 text-sm text-muted-foreground">
                    {t('employees.noSalaryEntries')}
                  </p>
                ) : (
                  <ul className="divide-y text-sm">
                    {salaryHistory.data.items.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center gap-3 py-2">
                        <span className="min-w-52 flex-1">
                          <span
                            className={`block font-medium ${s.status === 'VOID' ? 'line-through opacity-60' : ''}`}
                          >
                            {salaryTypeLabel(s.type)} · {s.periodMonth}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {t('sales.paid')} {s.paidDate} · {methodLabel(s.method)}
                            {s.bankAccount ? ` · ${s.bankAccount.name}` : ''}
                            {s.note ? ` · ${s.note}` : ''}
                            {s.status === 'VOID' ? ` · ${t('employees.voidStatus')}` : ''}
                          </span>
                        </span>
                        <span className="font-semibold">{taka(s.amount)}</span>
                        {s.status === 'POSTED' ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={voidSalary.isPending}
                            onClick={() => voidSalary.mutate(s.id)}
                          >
                            {t('employees.void')}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}
          </div>
        ) : null}

        {tab === 'commission' ? (
          <div className="space-y-4">
            <section className="rounded-xl border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <h2 className="font-semibold">{t('employees.commissionReport')}</h2>
                <div className="space-y-1">
                  <Label htmlFor="comm-month">{t('employees.month')}</Label>
                  <Input
                    id="comm-month"
                    type="month"
                    value={month}
                    onChange={(e) => setMonth(e.target.value)}
                  />
                </div>
                {commission.data ? (
                  <span className="text-sm text-muted-foreground">
                    {t('employees.commissionNetSales')}{' '}
                    {taka(commission.data.totals.netSalesTotal)} ·{' '}
                    {t('employees.commissionEarned')}{' '}
                    {taka(commission.data.totals.commissionEarned)} ·{' '}
                    {t('employees.commissionPaid')}{' '}
                    {taka(commission.data.totals.commissionPaid)} ·{' '}
                    {t('employees.commissionUnpaid')}{' '}
                    <span className="font-semibold text-foreground">
                      {taka(commission.data.totals.commissionUnpaid)}
                    </span>
                  </span>
                ) : null}
              </div>
              {commission.isLoading ? (
                <p className="text-sm text-muted-foreground">
                  {t('employees.commissionLoading')}
                </p>
              ) : commission.isError ? (
                <SectionError
                  message={t('employees.commissionCouldNotLoad')}
                  retry={() => commission.refetch()}
                />
              ) : !commission.data || commission.data.items.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t('employees.commissionEmpty')}
                </p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b text-xs text-muted-foreground">
                          <th className="py-2 pr-2 font-medium">{t('employees.employee')}</th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.commissionRate')}
                          </th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.commissionSales')}
                          </th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.commissionNetSales')}
                          </th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.commissionEarned')}
                          </th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.commissionPaid')}
                          </th>
                          <th className="py-2 pr-2 text-right font-medium">
                            {t('employees.commissionUnpaid')}
                          </th>
                          <th className="py-2 font-medium" />
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {commission.data.items.map((r) => (
                          <tr key={r.employeeId}>
                            <td className="py-2 pr-2">
                              <button
                                type="button"
                                className="font-medium underline-offset-2 hover:underline"
                                onClick={() => {
                                  setCommDetailId(r.employeeId);
                                  setCommEmployeeId(r.employeeId);
                                }}
                              >
                                {r.name}
                              </button>
                              <span className="block text-xs text-muted-foreground">
                                {[r.designation, r.branch?.name].filter(Boolean).join(' · ')}
                                {r.isActive ? '' : ` ${t('employees.archivedSuffix')}`}
                              </span>
                            </td>
                            <td className="py-2 pr-2 text-right">{r.commissionRatePercent}%</td>
                            <td className="py-2 pr-2 text-right">{r.salesCount}</td>
                            <td className="py-2 pr-2 text-right">{taka(r.netSalesTotal)}</td>
                            <td className="py-2 pr-2 text-right">{taka(r.commissionEarned)}</td>
                            <td className="py-2 pr-2 text-right">{taka(r.commissionPaid)}</td>
                            <td className="py-2 pr-2 text-right font-semibold">
                              {taka(r.commissionUnpaid)}
                            </td>
                            <td className="py-2">
                              {Number(r.commissionUnpaid) > 0 ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setCommEmployeeId(r.employeeId);
                                    setCommAmount('');
                                    setCommDetailId(r.employeeId);
                                  }}
                                >
                                  {t('employees.commissionPay')}
                                </Button>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">{commission.data.formula}</p>
                </>
              )}
            </section>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (commEmployeeId) payCommission.mutate();
              }}
              className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4"
            >
              <div className="space-y-1">
                <Label htmlFor="comm-emp">{t('employees.employee')}</Label>
                <select
                  id="comm-emp"
                  className={selectClass}
                  value={commEmployeeId}
                  onChange={(e) => setCommEmployeeId(e.target.value)}
                  required
                >
                  <option value="">{t('employees.selectEmployee')}</option>
                  {(commission.data?.items ?? []).map((r) => (
                    <option key={r.employeeId} value={r.employeeId}>
                      {r.name} · {t('employees.commissionUnpaid')} {taka(r.commissionUnpaid)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="comm-amount">{currencyLabel(t('employees.amountTaka'))}</Label>
                <Input
                  id="comm-amount"
                  value={commAmount}
                  inputMode="decimal"
                  placeholder={t('employees.commissionPayFull')}
                  onChange={(e) => setCommAmount(e.target.value)}
                  className="w-44"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="comm-method">{t('employees.method')}</Label>
                <select
                  id="comm-method"
                  className={selectClass}
                  value={commMethod}
                  onChange={(e) => setCommMethod(e.target.value)}
                >
                  {METHODS.map((m) => (
                    <option key={m} value={m}>
                      {methodLabel(m)}
                    </option>
                  ))}
                </select>
              </div>
              {commMethod === 'BANK' ? (
                <div className="space-y-1">
                  <Label htmlFor="comm-bank">{t('employees.bankAccount')}</Label>
                  <select
                    id="comm-bank"
                    className={selectClass}
                    value={commBankId}
                    onChange={(e) => setCommBankId(e.target.value)}
                  >
                    <option value="">{t('employees.notTracked')}</option>
                    {(bankAccounts.data?.items ?? [])
                      .filter((b) => b.isActive)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} · {b.accountNumberMasked}
                        </option>
                      ))}
                  </select>
                </div>
              ) : null}
              <div className="min-w-40 flex-1 space-y-1">
                <Label htmlFor="comm-note">{t('employees.note')}</Label>
                <Input
                  id="comm-note"
                  value={commNote}
                  onChange={(e) => setCommNote(e.target.value)}
                  placeholder={`${t('employees.forMonth')} ${month}`}
                />
              </div>
              <Button type="submit" disabled={payCommission.isPending || !commEmployeeId}>
                {t('employees.commissionPay')}
              </Button>
              <p className="w-full text-xs text-muted-foreground">
                {t('employees.commissionAmountHelp')}
              </p>
            </form>

            {commDetailId ? (
              <section className="rounded-xl border bg-card p-4">
                <h2 className="mb-2 font-semibold">
                  {t('employees.commissionHistory')}
                  {commissionDetail.data ? ` — ${commissionDetail.data.employee.name}` : ''}
                </h2>
                {commissionDetail.isLoading ? (
                  <p className="text-sm text-muted-foreground">{t('employees.loadingHistory')}</p>
                ) : commissionDetail.isError ? (
                  <SectionError
                    message={t('employees.commissionCouldNotLoad')}
                    retry={() => commissionDetail.refetch()}
                  />
                ) : !commissionDetail.data || commissionDetail.data.payouts.length === 0 ? (
                  <p className="py-4 text-sm text-muted-foreground">
                    {t('employees.commissionNoPayouts')}
                  </p>
                ) : (
                  <ul className="divide-y text-sm">
                    {commissionDetail.data.payouts.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center gap-3 py-2">
                        <span className="min-w-52 flex-1">
                          <span
                            className={`block font-medium ${p.status === 'VOID' ? 'line-through opacity-60' : ''}`}
                          >
                            {t('employees.commission')} · {p.periodMonth}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {t('sales.paid')} {p.paidDate} · {methodLabel(p.method)}
                            {p.bankAccount ? ` · ${p.bankAccount.name}` : ''}
                            {p.note ? ` · ${p.note}` : ''}
                            {p.status === 'VOID' ? ` · ${t('employees.voidStatus')}` : ''}
                          </span>
                        </span>
                        <span className="font-semibold">{taka(p.amount)}</span>
                        {p.status === 'POSTED' ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={voidCommission.isPending}
                            onClick={() => voidCommission.mutate(p.id)}
                          >
                            {t('employees.void')}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}
          </div>
        ) : null}

        {tab === 'activity' ? (
          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-2 font-semibold">{t('employees.activityLogs')}</h2>
            {activity.isLoading ? (
              <p className="text-sm text-muted-foreground">{t('employees.loadingActivity')}</p>
            ) : activity.isError ? (
              <SectionError
                message={t('employees.couldNotLoadActivity')}
                retry={() => activity.refetch()}
              />
            ) : !activity.data || activity.data.items.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {t('employees.noActivity')}
              </p>
            ) : (
              <ul className="divide-y text-sm">
                {activity.data.items.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 py-2">
                    <span className="min-w-52 flex-1">
                      <span className="block font-medium">{a.action}</span>
                      <span className="block text-xs text-muted-foreground">
                        {a.actor ? `${a.actor.fullName} (${a.actor.email})` : t('employees.system')}
                        {a.entityType ? ` · ${a.entityType}` : ''}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatDhakaDateTime(a.createdAt, timezone)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}
      </div>
      {showPayslip && salaryHistory.data ? (
        <PayslipModal
          employeeName={salaryHistory.data.employee.name}
          designation={
            employees.data?.items.find((e) => e.id === historyEmployeeId)?.designation ?? null
          }
          month={month}
          entries={salaryHistory.data.items}
          commission={
            commissionDetail.data?.summary
              ? {
                  earned: commissionDetail.data.summary.commissionEarned,
                  paid: commissionDetail.data.summary.commissionPaid,
                  unpaid: commissionDetail.data.summary.commissionUnpaid,
                  salesCount: commissionDetail.data.summary.salesCount,
                  payouts: commissionDetail.data.payouts,
                }
              : null
          }
          onClose={() => setShowPayslip(false)}
        />
      ) : null}
    </AppShell>
  );
}
