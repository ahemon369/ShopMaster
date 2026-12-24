import { Module } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import { BranchesModule } from './modules/branches/branches.module';
import { HealthModule } from './modules/health/health.module';
import { MembersModule } from './modules/members/members.module';
import { PrismaModule } from './modules/prisma/prisma.module';

/**
 * Modular monolith root. Domain modules are added phase by phase —
 * see docs/IMPLEMENTATION_PLAN.md §6. Phase 1: auth, branches, members.
 */
@Module({
  imports: [PrismaModule, HealthModule, AuthModule, BranchesModule, MembersModule],
})
export class AppModule {}
