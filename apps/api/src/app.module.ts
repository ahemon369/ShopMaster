import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { GlobalThrottleGuard } from './common/throttle.guard';
import { BillingModule } from './modules/billing/billing.module';
import { AccountingModule } from './modules/accounting/accounting.module';
import { AuthModule } from './modules/auth/auth.module';
import { BranchesModule } from './modules/branches/branches.module';
import { BusinessesModule } from './modules/businesses/businesses.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DeliveriesModule } from './modules/deliveries/deliveries.module';
import { EmiModule } from './modules/emi/emi.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { FacebookOrdersModule } from './modules/facebook-orders/facebook-orders.module';
import { GiftCardsModule } from './modules/gift-cards/gift-cards.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { HealthModule } from './modules/health/health.module';
import { MembersModule } from './modules/members/members.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { RentalModule } from './modules/rental/rental.module';
import { ReportsModule } from './modules/reports/reports.module';
import { PrismaModule } from './modules/prisma/prisma.module';
import { PublicCatalogModule } from './modules/public-catalog/public-catalog.module';
import { PurchasesModule } from './modules/purchases/purchases.module';
import { SalesModule } from './modules/sales/sales.module';
import { ServiceJobsModule } from './modules/service-jobs/service-jobs.module';
import { SpecializedModule } from './modules/specialized/specialized.module';
import { UploadsModule } from './modules/uploads/uploads.module';

/**
 * Modular monolith root. Domain modules are added phase by phase —
 * see docs/IMPLEMENTATION_PLAN.md §6. Phase 1: auth, branches, members. Phase 2: catalog, inventory.
 */
@Module({
  imports: [
    PrismaModule,
    HealthModule,
    AuthModule,
    BranchesModule,
    BusinessesModule,
    MembersModule,
    CatalogModule,
    InventoryModule,
    DashboardModule,
    SalesModule,
    ServiceJobsModule,
    DeliveriesModule,
    GiftCardsModule,
    PublicCatalogModule,
    FacebookOrdersModule,
    EmiModule,
    RentalModule,
    PurchasesModule,
    AccountingModule,
    EmployeesModule,
    SpecializedModule,
    BillingModule,
    NotificationsModule,
    ReportsModule,
    UploadsModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: GlobalThrottleGuard }],
})
export class AppModule {}
