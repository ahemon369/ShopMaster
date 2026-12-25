'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { PayslipModal } from '@/components/payslip';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Employee } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'LEAVE'] as const;
const METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD'] as const;

function todayDhaka(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
}

type Tab = 'employees' | 'attendance' | 'payroll' | 'activity';
const TABS: { id: Tab; label: string }[] = [
  { id: 'employees', label: 'Employees' },
  { id: 'attendance', label: 'Attendance' },
  { id: 'payroll', label: 'Payroll & salary' },
  { id: 'activity', label: 'Activity logs' },
];

function SectionError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <p className="text-sm text-destructive">
      {message}{' '}
      <button type="button" className="underline" onClick={retry}>
        Retry
      </button>
    </p>
  );
}

export default function EmployeesPage() {
  const ready = useProtected();
  const queryClient = useQueryClient();
  const today = todayDhaka();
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
  const [salaryTypeEntry, setSalaryTypeEntry] = useState<'SALARY' | 'ADVANCE' | 'BONUS' | 'DEDUCTION'>('SALARY');
  const [salaryAmount, setSalaryAmount] = useState('');
  const [salaryMethod, setSalaryMethod] = useState<string>('CASH');
  const [salaryBankId, setSalaryBankId] = useState('');
  const [salaryNote, setSalaryNote] = useState('');
  const [historyEmployeeId, setHistoryEmployeeId] = useState('');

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
    enabled: ready && tab === 'payroll',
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
    for (const key of [['employees'], ['attendance'], ['attendance-month'], ['payroll'], ['salary-history'], ['accounting'], ['dashboard']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };
  const fail = (err: Error) => setError(err.message);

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
        joinedAt: joinedAt || undefined,
      };
      return editing ? api.updateEmployee(editing.id, input) : api.createEmployee(input);
    },
    onSuccess: (emp) => {
      setError(null);
      setNotice(editing ? `Employee ${emp.name} updated.` : `Employee ${emp.name} added.`);
      resetForm();
      invalidate();
    },
    onError: fail,
  });
  const archiveEmployee = useMutation({
    mutationFn: (id: string) => api.archiveEmployee(id),
    onSuccess: () => {
      setNotice('Employee archived (history kept).');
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
      setNotice(`Attendance saved for ${attDate}.`);
      invalidate();
    },
    onError: fail,
  });
  const checkIn = useMutation({
    mutationFn: () => api.checkIn(),
    onSuccess: () => {
      setNotice('Checked in for today.');
      invalidate();
    },
    onError: fail,
  });
  const checkOut = useMutation({
    mutationFn: () => api.checkOut(),
    onSuccess: () => {
      setNotice('Checked out for today.');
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
        `${entry.type} ${taka(entry.amount)} recorded for ${entry.employee?.name ?? 'employee'} (${entry.periodMonth}).`,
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
      setNotice('Salary entry voided — expense and balance effects reversed.');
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
    setJoinedAt(emp.joinedAt ?? '');
    setAddress(emp.address ?? '');
    setNid('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const employeeOptions = (employees.data?.items ?? []).filter((e) => e.isActive);
  const memberOptions = (members.data ?? []).filter(
    (m) => !(employees.data?.items ?? []).some((e) => e.membershipId === m.membershipId && e.id !== editing?.id),
  );

  return (
    <AppShell>
      <div className="space-y-4">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Briefcase className="h-5 w-5" aria-hidden /> Employees
        </h1>
        {error ? (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">{notice}</p>
        ) : null}

        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Employee sections">
          {TABS.map((t) => (
            <Button key={t.id} type="button" size="sm" variant={tab === t.id ? 'default' : 'outline'} onClick={() => setTab(t.id)}>
              {t.label}
            </Button>
          ))}
          <span className="ml-auto flex gap-2">
            <Button type="button" size="sm" variant="outline" disabled={checkIn.isPending} onClick={() => checkIn.mutate()}>
              My check-in
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={checkOut.isPending} onClick={() => checkOut.mutate()}>
              My check-out
            </Button>
          </span>
        </div>

        {tab === 'employees' ? (
          <div className="space-y-4">
            <form onSubmit={onSave} className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4">
              <div className="min-w-44 flex-1 space-y-1">
                <Label htmlFor="emp-name">Name</Label>
                <Input id="emp-name" value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-phone">Phone</Label>
                <Input id="emp-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="017…" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-designation">Designation</Label>
                <Input id="emp-designation" value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="Salesman" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-department">Department</Label>
                <Input id="emp-department" value={department} onChange={(e) => setDepartment(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-branch">Branch</Label>
                <select id="emp-branch" className={selectClass} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  <option value="">No branch</option>
                  {(branches.data ?? []).map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-member">Login account (optional)</Label>
                <select id="emp-member" className={selectClass} value={membershipId} onChange={(e) => setMembershipId(e.target.value)}>
                  <option value="">Not linked</option>
                  {memberOptions.map((m) => (
                    <option key={m.membershipId} value={m.membershipId}>
                      {m.user.fullName} ({m.roleLabel})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-salary">Salary (৳)</Label>
                <Input id="emp-salary" value={salary} inputMode="decimal" onChange={(e) => setSalary(e.target.value)} className="w-32" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-salary-type">Salary type</Label>
                <select id="emp-salary-type" className={selectClass} value={salaryType} onChange={(e) => setSalaryType(e.target.value as 'MONTHLY' | 'DAILY')}>
                  <option value="MONTHLY">Monthly</option>
                  <option value="DAILY">Daily rate</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-joined">Joined</Label>
                <Input id="emp-joined" type="date" value={joinedAt} onChange={(e) => setJoinedAt(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-email">Email</Label>
                <Input id="emp-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="min-w-44 flex-1 space-y-1">
                <Label htmlFor="emp-address">Address</Label>
                <Input id="emp-address" value={address} onChange={(e) => setAddress(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emp-nid">NID (masked in lists)</Label>
                <Input id="emp-nid" value={nid} onChange={(e) => setNid(e.target.value)} placeholder={editing?.nidMasked ?? ''} />
              </div>
              <Button type="submit" disabled={saveEmployee.isPending || !name.trim()}>
                {editing ? 'Save changes' : 'Add employee'}
              </Button>
              {editing ? (
                <Button type="button" variant="outline" onClick={resetForm}>
                  Cancel edit
                </Button>
              ) : null}
            </form>

            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name / phone / designation…"
              className="max-w-sm"
              aria-label="Search employees"
            />

            <section className="rounded-xl border bg-card p-4">
              {employees.isLoading ? (
                <p className="text-sm text-muted-foreground">Loading employees…</p>
              ) : employees.isError ? (
                <SectionError message="Could not load employees (employee.view permission needed)." retry={() => employees.refetch()} />
              ) : !employees.data || employees.data.items.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">No employees yet. Add one above.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {employees.data.items.map((emp) => (
                    <li key={emp.id} className="flex flex-wrap items-center gap-3 py-3">
                      <span className="min-w-56 flex-1">
                        <span className="block font-medium">
                          {emp.name}
                          {emp.isActive ? '' : ' (archived)'}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {[emp.designation, emp.department, emp.branch?.name, emp.phone]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                          {emp.membership
                            ? ` · login: ${emp.membership.user?.email ?? ''} (${emp.membership.role?.name ?? ''})`
                            : ''}
                          {emp.nidMasked ? ` · NID ${emp.nidMasked}` : ''}
                        </span>
                      </span>
                      <span className="text-muted-foreground">
                        {emp.salary !== null
                          ? `${taka(emp.salary)} / ${emp.salaryType === 'DAILY' ? 'day' : 'month'}`
                          : 'Salary hidden'}
                      </span>
                      <Button type="button" size="sm" variant="outline" onClick={() => startEdit(emp)}>
                        Edit
                      </Button>
                      {emp.isActive ? (
                        <Button type="button" size="sm" variant="outline" disabled={archiveEmployee.isPending} onClick={() => archiveEmployee.mutate(emp.id)}>
                          Archive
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
                  <Label htmlFor="att-date">Date</Label>
                  <Input id="att-date" type="date" value={attDate} onChange={(e) => setAttDate(e.target.value)} />
                </div>
                <Button type="button" disabled={markAll.isPending || Object.keys(marks).length === 0} onClick={() => markAll.mutate()}>
                  Save attendance
                </Button>
                {board.data ? (
                  <span className="text-sm text-muted-foreground">
                    Present {board.data.counts.PRESENT ?? 0} · Late {board.data.counts.LATE ?? 0} · Half day{' '}
                    {board.data.counts.HALF_DAY ?? 0} · Absent {board.data.counts.ABSENT ?? 0} · Leave{' '}
                    {board.data.counts.LEAVE ?? 0} · Unmarked {board.data.counts.UNMARKED ?? 0}
                  </span>
                ) : null}
              </div>
              {board.isLoading ? (
                <p className="text-sm text-muted-foreground">Loading attendance…</p>
              ) : board.isError ? (
                <SectionError message="Could not load attendance." retry={() => board.refetch()} />
              ) : !board.data || board.data.items.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No active employees to mark.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {board.data.items.map((item) => (
                    <li key={item.employeeId} className="flex flex-wrap items-center gap-3 py-2">
                      <span className="min-w-52 flex-1">
                        <span className="block font-medium">{item.employee?.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {item.employee?.designation ?? ''}
                          {item.checkInAt ? ` · in ${new Date(item.checkInAt).toLocaleTimeString()}` : ''}
                          {item.checkOutAt ? ` · out ${new Date(item.checkOutAt).toLocaleTimeString()}` : ''}
                          {item.status === null ? ' · not marked yet' : ''}
                        </span>
                      </span>
                      <select
                        className={`${selectClass} h-9`}
                        aria-label={`Attendance status for ${item.employee?.name ?? 'employee'}`}
                        value={marks[item.employeeId] ?? 'PRESENT'}
                        onChange={(e) => setMarks((prev) => ({ ...prev, [item.employeeId]: e.target.value }))}
                      >
                        {STATUSES.map((s) => (
                          <option key={s} value={s}>{s.replace('_', ' ')}</option>
                        ))}
                      </select>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-xl border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <h2 className="font-semibold">Monthly attendance</h2>
                <div className="space-y-1">
                  <Label htmlFor="att-month-emp">Employee</Label>
                  <select id="att-month-emp" className={selectClass} value={monthEmployeeId} onChange={(e) => setMonthEmployeeId(e.target.value)}>
                    <option value="">Select employee</option>
                    {employeeOptions.map((e) => (
                      <option key={e.id} value={e.id}>{e.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="att-month">Month</Label>
                  <Input id="att-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
                </div>
              </div>
              {!monthEmployeeId ? (
                <p className="text-sm text-muted-foreground">Pick an employee to see the month summary.</p>
              ) : monthAttendance.isLoading ? (
                <p className="text-sm text-muted-foreground">Loading…</p>
              ) : monthAttendance.isError ? (
                <SectionError message="Could not load monthly attendance." retry={() => monthAttendance.refetch()} />
              ) : monthAttendance.data ? (
                <p className="text-sm">
                  {monthAttendance.data.employee.name} · {monthAttendance.data.month}: Present{' '}
                  {monthAttendance.data.counts.PRESENT ?? 0}, Late {monthAttendance.data.counts.LATE ?? 0}, Half day{' '}
                  {monthAttendance.data.counts.HALF_DAY ?? 0}, Absent {monthAttendance.data.counts.ABSENT ?? 0}, Leave{' '}
                  {monthAttendance.data.counts.LEAVE ?? 0} ({monthAttendance.data.recordedDays} days recorded)
                </p>
              ) : null}
            </section>
          </div>
        ) : null}

        {tab === 'payroll' ? (
          <div className="space-y-4">
            <section className="rounded-xl border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <h2 className="font-semibold">Payroll</h2>
                <div className="space-y-1">
                  <Label htmlFor="pay-month">Month</Label>
                  <Input id="pay-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
                </div>
                {payroll.data ? (
                  <span className="text-sm text-muted-foreground">
                    Expected {taka(payroll.data.totals.expectedPayable)} · Paid {taka(payroll.data.totals.cashPaid)} ·
                    Deductions {taka(payroll.data.totals.deductions)} · Remaining{' '}
                    <span className="font-semibold text-foreground">{taka(payroll.data.totals.remaining)}</span>
                  </span>
                ) : null}
              </div>
              {payroll.isLoading ? (
                <p className="text-sm text-muted-foreground">Loading payroll…</p>
              ) : payroll.isError ? (
                <SectionError message="Could not load payroll (salary.manage permission needed)." retry={() => payroll.refetch()} />
              ) : !payroll.data || payroll.data.items.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No active employees.</p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b text-xs text-muted-foreground">
                          <th className="py-2 pr-2 font-medium">Employee</th>
                          <th className="py-2 pr-2 font-medium">Salary</th>
                          <th className="py-2 pr-2 font-medium">Attendance</th>
                          <th className="py-2 pr-2 text-right font-medium">Expected</th>
                          <th className="py-2 pr-2 text-right font-medium">Paid</th>
                          <th className="py-2 pr-2 text-right font-medium">Deduction</th>
                          <th className="py-2 text-right font-medium">Remaining</th>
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
                              <span className="block text-xs text-muted-foreground">{i.designation ?? ''}</span>
                            </td>
                            <td className="py-2 pr-2">{taka(i.salary)}{i.salaryType === 'DAILY' ? '/day' : ''}</td>
                            <td className="py-2 pr-2 text-xs text-muted-foreground">
                              P{i.attendance.PRESENT ?? 0} L{i.attendance.LATE ?? 0} H{i.attendance.HALF_DAY ?? 0} A
                              {i.attendance.ABSENT ?? 0} Lv{i.attendance.LEAVE ?? 0}
                            </td>
                            <td className="py-2 pr-2 text-right">{taka(i.expectedPayable)}</td>
                            <td className="py-2 pr-2 text-right">{taka(i.cashPaid)}</td>
                            <td className="py-2 pr-2 text-right">{taka(i.deductions)}</td>
                            <td className="py-2 text-right font-semibold">{taka(i.remaining)}</td>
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
                <Label htmlFor="sal-emp">Employee</Label>
                <select id="sal-emp" className={selectClass} value={salaryEmployeeId} onChange={(e) => setSalaryEmployeeId(e.target.value)} required>
                  <option value="">Select employee</option>
                  {employeeOptions.map((e) => (
                    <option key={e.id} value={e.id}>{e.name}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sal-type">Type</Label>
                <select id="sal-type" className={selectClass} value={salaryTypeEntry} onChange={(e) => setSalaryTypeEntry(e.target.value as typeof salaryTypeEntry)}>
                  <option value="SALARY">Salary</option>
                  <option value="ADVANCE">Advance</option>
                  <option value="BONUS">Bonus</option>
                  <option value="DEDUCTION">Deduction (non-cash)</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sal-amount">Amount (৳)</Label>
                <Input id="sal-amount" value={salaryAmount} inputMode="decimal" onChange={(e) => setSalaryAmount(e.target.value)} required className="w-32" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="sal-method">Method</Label>
                <select id="sal-method" className={selectClass} value={salaryMethod} onChange={(e) => setSalaryMethod(e.target.value)} disabled={salaryTypeEntry === 'DEDUCTION'}>
                  {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              {salaryMethod === 'BANK' && salaryTypeEntry !== 'DEDUCTION' ? (
                <div className="space-y-1">
                  <Label htmlFor="sal-bank">Bank account</Label>
                  <select id="sal-bank" className={selectClass} value={salaryBankId} onChange={(e) => setSalaryBankId(e.target.value)}>
                    <option value="">Not tracked</option>
                    {(bankAccounts.data?.items ?? []).filter((b) => b.isActive).map((b) => (
                      <option key={b.id} value={b.id}>{b.name} · {b.accountNumberMasked}</option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="min-w-40 flex-1 space-y-1">
                <Label htmlFor="sal-note">Note</Label>
                <Input id="sal-note" value={salaryNote} onChange={(e) => setSalaryNote(e.target.value)} placeholder={`For ${month}`} />
              </div>
              <Button type="submit" disabled={paySalary.isPending || !salaryEmployeeId || !(Number(salaryAmount) > 0)}>
                Record payment
              </Button>
              <p className="w-full text-xs text-muted-foreground">
                Salary/advance/bonus also create a Salary expense + payment (cashbook &amp; P&amp;L update automatically).
                Deduction is non-cash. Month above is the salary period.
              </p>
            </form>

            {historyEmployeeId ? (
              <section className="rounded-xl border bg-card p-4">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h2 className="mr-auto font-semibold">
                    Salary history{salaryHistory.data ? ` — ${salaryHistory.data.employee.name}` : ''}
                  </h2>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!salaryHistory.data}
                    onClick={() => setShowPayslip(true)}
                  >
                    Payslip ({month})
                  </Button>
                </div>
                {salaryHistory.isLoading ? (
                  <p className="text-sm text-muted-foreground">Loading history…</p>
                ) : salaryHistory.isError ? (
                  <SectionError message="Could not load salary history." retry={() => salaryHistory.refetch()} />
                ) : !salaryHistory.data || salaryHistory.data.items.length === 0 ? (
                  <p className="py-4 text-sm text-muted-foreground">No salary entries yet.</p>
                ) : (
                  <ul className="divide-y text-sm">
                    {salaryHistory.data.items.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center gap-3 py-2">
                        <span className="min-w-52 flex-1">
                          <span className={`block font-medium ${s.status === 'VOID' ? 'line-through opacity-60' : ''}`}>
                            {s.type} · {s.periodMonth}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            Paid {s.paidDate} · {s.method}
                            {s.bankAccount ? ` · ${s.bankAccount.name}` : ''}
                            {s.note ? ` · ${s.note}` : ''}
                            {s.status === 'VOID' ? ' · VOID' : ''}
                          </span>
                        </span>
                        <span className="font-semibold">{taka(s.amount)}</span>
                        {s.status === 'POSTED' ? (
                          <Button type="button" size="sm" variant="outline" disabled={voidSalary.isPending} onClick={() => voidSalary.mutate(s.id)}>
                            Void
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
            <h2 className="mb-2 font-semibold">Activity logs</h2>
            {activity.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading activity…</p>
            ) : activity.isError ? (
              <SectionError message="Could not load activity logs (audit.view permission — owner/admin)." retry={() => activity.refetch()} />
            ) : !activity.data || activity.data.items.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No activity recorded yet.</p>
            ) : (
              <ul className="divide-y text-sm">
                {activity.data.items.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 py-2">
                    <span className="min-w-52 flex-1">
                      <span className="block font-medium">{a.action}</span>
                      <span className="block text-xs text-muted-foreground">
                        {a.actor ? `${a.actor.fullName} (${a.actor.email})` : 'System'}
                        {a.entityType ? ` · ${a.entityType}` : ''}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(a.createdAt).toLocaleString()}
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
          onClose={() => setShowPayslip(false)}
        />
      ) : null}
    </AppShell>
  );
}
