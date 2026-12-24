-- Phase 10: the new ExpenseCategory TABLE cannot share a name with the
-- legacy expense-category enum type in PostgreSQL; rename the type
-- first (Expense.category column follows the renamed type).
ALTER TYPE "ExpenseCategory" RENAME TO "LegacyExpenseCategory";

-- CreateEnum
CREATE TYPE "FinancialEntryStatus" AS ENUM ('POSTED', 'VOID');

-- CreateEnum
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'LEAVE');

-- CreateEnum
CREATE TYPE "SalaryEntryType" AS ENUM ('SALARY', 'ADVANCE', 'BONUS', 'DEDUCTION');

-- CreateEnum
CREATE TYPE "SalaryType" AS ENUM ('MONTHLY', 'DAILY');

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "area" TEXT,
ADD COLUMN     "birthday" TIMESTAMP(3),
ADD COLUMN     "city" TEXT,
ADD COLUMN     "groupId" TEXT,
ADD COLUMN     "note" TEXT;

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "address" TEXT,
ADD COLUMN     "department" TEXT,
ADD COLUMN     "membershipId" TEXT,
ADD COLUMN     "nid" TEXT,
ADD COLUMN     "salaryType" "SalaryType" NOT NULL DEFAULT 'MONTHLY';

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "attachmentUrl" TEXT,
ADD COLUMN     "bankAccountId" TEXT,
ADD COLUMN     "categoryId" TEXT,
ADD COLUMN     "paymentMethod" "PaymentMethod" NOT NULL DEFAULT 'CASH',
ADD COLUMN     "status" "FinancialEntryStatus" NOT NULL DEFAULT 'POSTED',
ADD COLUMN     "voidReason" TEXT,
ADD COLUMN     "voidedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "bankAccountId" TEXT;

-- CreateTable
CREATE TABLE "ExpenseCategory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncomeEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT,
    "createdByMembershipId" TEXT,
    "source" TEXT NOT NULL,
    "title" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "bankAccountId" TEXT,
    "note" TEXT,
    "incomeDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "FinancialEntryStatus" NOT NULL DEFAULT 'POSTED',
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IncomeEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "accountNumber" TEXT NOT NULL,
    "branchName" TEXT,
    "openingBalance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "currentBalance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerGroup" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "discountPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "note" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attendance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "status" "AttendanceStatus" NOT NULL DEFAULT 'PRESENT',
    "checkInAt" TIMESTAMP(3),
    "checkOutAt" TIMESTAMP(3),
    "note" TEXT,
    "markedByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalaryPayment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "periodMonth" TEXT NOT NULL,
    "type" "SalaryEntryType" NOT NULL DEFAULT 'SALARY',
    "amount" DECIMAL(14,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "bankAccountId" TEXT,
    "expenseId" TEXT,
    "paymentId" TEXT,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "status" "FinancialEntryStatus" NOT NULL DEFAULT 'POSTED',
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalaryPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExpenseCategory_tenantId_isActive_sortOrder_idx" ON "ExpenseCategory"("tenantId", "isActive", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseCategory_tenantId_name_key" ON "ExpenseCategory"("tenantId", "name");

-- CreateIndex
CREATE INDEX "IncomeEntry_tenantId_status_incomeDate_idx" ON "IncomeEntry"("tenantId", "status", "incomeDate");

-- CreateIndex
CREATE INDEX "IncomeEntry_tenantId_branchId_incomeDate_idx" ON "IncomeEntry"("tenantId", "branchId", "incomeDate");

-- CreateIndex
CREATE INDEX "IncomeEntry_tenantId_bankAccountId_incomeDate_idx" ON "IncomeEntry"("tenantId", "bankAccountId", "incomeDate");

-- CreateIndex
CREATE INDEX "BankAccount_tenantId_isActive_name_idx" ON "BankAccount"("tenantId", "isActive", "name");

-- CreateIndex
CREATE INDEX "BankAccount_tenantId_deletedAt_idx" ON "BankAccount"("tenantId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "BankAccount_tenantId_bankName_accountNumber_key" ON "BankAccount"("tenantId", "bankName", "accountNumber");

-- CreateIndex
CREATE INDEX "CustomerGroup_tenantId_isActive_name_idx" ON "CustomerGroup"("tenantId", "isActive", "name");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerGroup_tenantId_name_key" ON "CustomerGroup"("tenantId", "name");

-- CreateIndex
CREATE INDEX "Attendance_tenantId_date_status_idx" ON "Attendance"("tenantId", "date", "status");

-- CreateIndex
CREATE INDEX "Attendance_tenantId_employeeId_date_idx" ON "Attendance"("tenantId", "employeeId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "Attendance_tenantId_employeeId_date_key" ON "Attendance"("tenantId", "employeeId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "SalaryPayment_expenseId_key" ON "SalaryPayment"("expenseId");

-- CreateIndex
CREATE UNIQUE INDEX "SalaryPayment_paymentId_key" ON "SalaryPayment"("paymentId");

-- CreateIndex
CREATE INDEX "SalaryPayment_tenantId_employeeId_periodMonth_idx" ON "SalaryPayment"("tenantId", "employeeId", "periodMonth");

-- CreateIndex
CREATE INDEX "SalaryPayment_tenantId_periodMonth_status_idx" ON "SalaryPayment"("tenantId", "periodMonth", "status");

-- CreateIndex
CREATE INDEX "SalaryPayment_tenantId_bankAccountId_paidAt_idx" ON "SalaryPayment"("tenantId", "bankAccountId", "paidAt");

-- CreateIndex
CREATE INDEX "Customer_tenantId_groupId_idx" ON "Customer"("tenantId", "groupId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_membershipId_key" ON "Employee"("membershipId");

-- CreateIndex
CREATE INDEX "Expense_tenantId_categoryId_expenseDate_idx" ON "Expense"("tenantId", "categoryId", "expenseDate");

-- CreateIndex
CREATE INDEX "Expense_tenantId_status_expenseDate_idx" ON "Expense"("tenantId", "status", "expenseDate");

-- CreateIndex
CREATE INDEX "Expense_tenantId_bankAccountId_expenseDate_idx" ON "Expense"("tenantId", "bankAccountId", "expenseDate");

-- CreateIndex
CREATE INDEX "Payment_tenantId_bankAccountId_paidAt_idx" ON "Payment"("tenantId", "bankAccountId", "paidAt");

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CustomerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ExpenseCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseCategory" ADD CONSTRAINT "ExpenseCategory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomeEntry" ADD CONSTRAINT "IncomeEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomeEntry" ADD CONSTRAINT "IncomeEntry_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomeEntry" ADD CONSTRAINT "IncomeEntry_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomeEntry" ADD CONSTRAINT "IncomeEntry_createdByMembershipId_fkey" FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerGroup" ADD CONSTRAINT "CustomerGroup_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_markedByMembershipId_fkey" FOREIGN KEY ("markedByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryPayment" ADD CONSTRAINT "SalaryPayment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryPayment" ADD CONSTRAINT "SalaryPayment_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryPayment" ADD CONSTRAINT "SalaryPayment_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryPayment" ADD CONSTRAINT "SalaryPayment_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryPayment" ADD CONSTRAINT "SalaryPayment_createdByMembershipId_fkey" FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Phase 10 permission catalog + grants for EXISTING tenants (new tenants
-- get these from DEFAULT_ROLE_PERMISSIONS at provisioning). Idempotent.
INSERT INTO "Permission" ("id", "key", "description") VALUES
  (gen_random_uuid()::text, 'customer.group.manage', 'Manage customer groups (CRM)'),
  (gen_random_uuid()::text, 'expense.manage', 'Create/edit/void expenses and expense categories'),
  (gen_random_uuid()::text, 'income.manage', 'Create/edit/void other-income entries'),
  (gen_random_uuid()::text, 'accounting.view', 'View cashbook, bank book, AR/AP, P&L, financial summary'),
  (gen_random_uuid()::text, 'bank.manage', 'Manage bank accounts'),
  (gen_random_uuid()::text, 'employee.view', 'View employee profiles and attendance'),
  (gen_random_uuid()::text, 'employee.manage', 'Create/edit employee profiles and role links'),
  (gen_random_uuid()::text, 'attendance.manage', 'Mark and edit attendance'),
  (gen_random_uuid()::text, 'salary.manage', 'Pay salary/advance/bonus and view payroll')
ON CONFLICT ("key") DO NOTHING;

-- OWNER / ADMIN: full new catalog.
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE r."isSystem" = true AND r."slug" IN ('owner', 'admin')
  AND p."key" IN ('customer.group.manage','expense.manage','income.manage','accounting.view','bank.manage','employee.view','employee.manage','attendance.manage','salary.manage')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- MANAGER: day-to-day expense/income, CRM groups, employee view, attendance.
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE r."isSystem" = true AND r."slug" = 'manager'
  AND p."key" IN ('customer.group.manage','expense.manage','income.manage','employee.view','attendance.manage')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- ACCOUNTANT: full accounting incl. bank + salary, employee view (no manage).
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE r."isSystem" = true AND r."slug" = 'accountant'
  AND p."key" IN ('customer.group.manage','expense.manage','income.manage','accounting.view','bank.manage','employee.view','salary.manage')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
