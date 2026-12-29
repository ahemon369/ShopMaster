import { Body, Controller, Get, Module, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { EmiSettlementDto, ListEmiPlansQueryDto } from './emi.dto';
import { EmiService } from './emi.service';

@ApiTags('emi')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'emi-plans', version: '1' })
export class EmiController {
  constructor(private readonly emi: EmiService) {}

  @Get()
  @RequirePermissions('emi.view')
  @ApiOperation({ summary: 'Bank EMI register (settlement filter, search, paging)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListEmiPlansQueryDto) {
    return this.emi.list(user, query);
  }

  @Get('summary')
  @RequirePermissions('emi.view')
  @ApiQuery({ name: 'branchId', required: false })
  @ApiOperation({ summary: 'Register cards: pending/received settlement, financed total' })
  summary(@CurrentUser() user: AuthenticatedUser, @Query('branchId') branchId?: string) {
    return this.emi.summary(user, branchId || undefined);
  }

  @Get(':id')
  @RequirePermissions('emi.view')
  @ApiOperation({ summary: 'EMI plan detail + schedule snapshot + settlement payments' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.emi.get(user, id);
  }

  @Patch(':id/settlement')
  @RequirePermissions('emi.manage')
  @ApiOperation({
    summary:
      'Record bank settlement received (BANK Payment IN) or undo it (mirror OUT). Record-keeping only — no bank API.',
  })
  settlement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: EmiSettlementDto,
  ) {
    return this.emi.settlement(user, id, dto);
  }
}

@Module({
  controllers: [EmiController],
  providers: [EmiService, BranchAccessService],
})
export class EmiModule {}
