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
  CollectCodDto,
  CreateDeliveryDto,
  ListDeliveriesQueryDto,
  SettleCodDto,
  UpdateDeliveryDto,
  UpdateDeliveryStatusDto,
} from './deliveries.dto';
import { DeliveriesService } from './deliveries.service';

@ApiTags('deliveries')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'deliveries', version: '1' })
export class DeliveriesController {
  constructor(private readonly deliveries: DeliveriesService) {}

  @Get()
  @RequirePermissions('delivery.view')
  @ApiOperation({ summary: 'Deliveries (status/branch filter, search, paging)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListDeliveriesQueryDto) {
    return this.deliveries.list(user, query);
  }

  @Get('summary')
  @RequirePermissions('delivery.view')
  @ApiQuery({ name: 'branchId', required: false })
  @ApiOperation({ summary: 'Dashboard widget: pending / on-the-way / COD pending / unsettled' })
  summary(@CurrentUser() user: AuthenticatedUser, @Query('branchId') branchId?: string) {
    return this.deliveries.summary(user, branchId || undefined);
  }

  @Get('settlements')
  @RequirePermissions('delivery.view')
  @ApiQuery({ name: 'branchId', required: false })
  @ApiOperation({ summary: 'Rider-wise unsettled COD (collected, not handed to shop)' })
  settlements(@CurrentUser() user: AuthenticatedUser, @Query('branchId') branchId?: string) {
    return this.deliveries.settlements(user, branchId || undefined);
  }

  @Post('settlements')
  @RequirePermissions('delivery.collect')
  @ApiOperation({ summary: 'Mark rider COD cash as settled (handover; no new payment row)' })
  settle(@CurrentUser() user: AuthenticatedUser, @Body() dto: SettleCodDto) {
    return this.deliveries.settleCod(user, dto);
  }

  @Post()
  @RequirePermissions('delivery.manage')
  @ApiOperation({
    summary: 'Create delivery DL-000001 (sale / order-request / manual; COD defaults from link)',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateDeliveryDto) {
    return this.deliveries.create(user, dto);
  }

  @Get(':id')
  @RequirePermissions('delivery.view')
  @ApiOperation({ summary: 'Delivery detail + payments + business block for label printing' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.deliveries.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('delivery.manage')
  @ApiOperation({
    summary: 'Edit delivery / assign rider (not after delivered/returned/cancelled)',
  })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateDeliveryDto,
  ) {
    return this.deliveries.update(user, id, dto);
  }

  @Patch(':id/status')
  @RequirePermissions('delivery.manage')
  @ApiOperation({
    summary:
      'PENDING→ASSIGNED→PICKED_UP→ON_THE_WAY→DELIVERED/FAILED/RETURNED; DELIVERED may collect COD in the same step',
  })
  setStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateDeliveryStatusDto,
  ) {
    return this.deliveries.setStatus(user, id, dto);
  }

  @Post(':id/cod')
  @RequirePermissions('delivery.collect')
  @ApiOperation({ summary: 'Collect COD (partial allowed, capped at codAmount)' })
  collectCod(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CollectCodDto,
  ) {
    return this.deliveries.collectCod(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('delivery.manage')
  @ApiOperation({
    summary: 'Delete pending/cancelled/failed delivery with no COD collected (soft)',
  })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.deliveries.remove(user, id);
  }
}

@Module({
  controllers: [DeliveriesController],
  providers: [DeliveriesService, BranchAccessService],
})
export class DeliveriesModule {}
