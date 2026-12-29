import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import {
  CreateServiceJobDto,
  ListServiceJobsQueryDto,
  ServiceJobPaymentDto,
  UpdateServiceJobDto,
  UpdateServiceJobStatusDto,
} from './service-jobs.dto';
import { ServiceJobsService } from './service-jobs.service';

@ApiTags('service-jobs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'service-jobs', version: '1' })
export class ServiceJobsController {
  constructor(private readonly jobs: ServiceJobsService) {}

  @Get()
  @RequirePermissions('service.view')
  @ApiOperation({ summary: 'Repair/service job cards (status/branch filter, search, paging)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListServiceJobsQueryDto) {
    return this.jobs.list(user, query);
  }

  @Get('summary')
  @RequirePermissions('service.view')
  @ApiQuery({ name: 'branchId', required: false })
  @ApiOperation({ summary: 'Dashboard widget: ready / overdue / in-progress / balance due' })
  summary(@CurrentUser() user: AuthenticatedUser, @Query('branchId') branchId?: string) {
    return this.jobs.summary(user, branchId || undefined);
  }

  @Post()
  @RequirePermissions('service.manage')
  @ApiOperation({
    summary: 'Create job card JC-000001; advanceAmount is recorded as a payment (cash/bkash/…)',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateServiceJobDto) {
    return this.jobs.create(user, dto);
  }

  @Get(':id')
  @RequirePermissions('service.view')
  @ApiOperation({ summary: 'Job card detail + payments + business block for printing' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.jobs.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('service.manage')
  @ApiOperation({ summary: 'Edit job card (not after delivery/cancel)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateServiceJobDto,
  ) {
    return this.jobs.update(user, id, dto);
  }

  @Patch(':id/status')
  @RequirePermissions('service.manage')
  @ApiOperation({
    summary:
      'Move RECEIVED→DIAGNOSING→REPAIRING→READY→DELIVERED (or CANCELLED = advance refunded); optional finalCost + same-step payment',
  })
  setStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateServiceJobStatusDto,
  ) {
    return this.jobs.setStatus(user, id, dto);
  }

  @Post(':id/payments')
  @RequirePermissions('service.pay')
  @ApiOperation({
    summary: 'Collect advance top-up / delivery balance / due (capped at final bill)',
  })
  collectPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ServiceJobPaymentDto,
  ) {
    return this.jobs.collectPayment(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('service.manage')
  @ApiOperation({ summary: 'Delete cancelled/unpaid job card (soft)' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.jobs.remove(user, id);
  }
}

@Module({
  controllers: [ServiceJobsController],
  providers: [ServiceJobsService, BranchAccessService],
})
export class ServiceJobsModule {}
