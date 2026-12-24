import { Module } from '@nestjs/common';
import { HealthModule } from './modules/health/health.module';

/**
 * Modular monolith root. Domain modules (auth, tenancy, catalog, inventory,
 * sales, ...) are added here phase by phase — see docs/IMPLEMENTATION_PLAN.md §6.
 */
@Module({
  imports: [HealthModule],
})
export class AppModule {}
