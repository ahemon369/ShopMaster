import { Body, Controller, Get, Module, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import {
  IssueGiftCardDto,
  ListGiftCardsQueryDto,
  LookupGiftCardDto,
  VoidGiftCardDto,
  WalletRefundDto,
  WalletTopUpDto,
} from './gift-cards.dto';
import { GiftCardsService } from './gift-cards.service';

@ApiTags('gift-cards')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'gift-cards', version: '1' })
export class GiftCardsController {
  constructor(private readonly cards: GiftCardsService) {}

  @Get()
  @RequirePermissions('giftcard.view')
  @ApiOperation({ summary: 'Gift cards (masked codes) + outstanding liability summary' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListGiftCardsQueryDto) {
    return this.cards.list(user, query);
  }

  @Post()
  @RequirePermissions('giftcard.manage')
  @ApiOperation({
    summary:
      'Issue a gift card: collect the amount now (liability, not revenue); plaintext code returned exactly once',
  })
  issue(@CurrentUser() user: AuthenticatedUser, @Body() dto: IssueGiftCardDto) {
    return this.cards.issue(user, dto);
  }

  @Post('lookup')
  @RequirePermissions('giftcard.view')
  @ApiOperation({ summary: 'POS balance check by full code (masked result)' })
  lookup(@CurrentUser() user: AuthenticatedUser, @Body() dto: LookupGiftCardDto) {
    return this.cards.lookup(user, dto.code);
  }

  @Get(':id')
  @RequirePermissions('giftcard.view')
  @ApiOperation({ summary: 'Gift card detail + ledger entries + payments (masked code)' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.cards.get(user, id);
  }

  @Post(':id/void')
  @RequirePermissions('giftcard.manage')
  @ApiOperation({ summary: 'Void card and refund its remaining balance in money' })
  voidCard(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: VoidGiftCardDto,
  ) {
    return this.cards.voidCard(user, id, dto);
  }
}

@ApiTags('customer-wallet')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'customers', version: '1' })
export class CustomerWalletController {
  constructor(private readonly cards: GiftCardsService) {}

  @Get(':id/wallet')
  @RequirePermissions('wallet.view')
  @ApiOperation({ summary: 'Customer wallet balance + append-only ledger' })
  wallet(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.cards.wallet(user, id);
  }

  @Post(':id/wallet/top-up')
  @RequirePermissions('wallet.manage')
  @ApiOperation({ summary: 'Collect money into the customer wallet (liability, not revenue)' })
  topUp(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: WalletTopUpDto,
  ) {
    return this.cards.walletTopUp(user, id, dto);
  }

  @Post(':id/wallet/refund')
  @RequirePermissions('wallet.manage')
  @ApiOperation({ summary: 'Pay wallet balance back out in money (capped at balance)' })
  refund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: WalletRefundDto,
  ) {
    return this.cards.walletRefund(user, id, dto);
  }
}

@Module({
  controllers: [GiftCardsController, CustomerWalletController],
  providers: [GiftCardsService, BranchAccessService],
})
export class GiftCardsModule {}
