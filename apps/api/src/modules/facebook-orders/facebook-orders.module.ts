import { Body, Controller, Get, Module, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { SalesModule } from '../sales/sales.module';
import {
  ConvertFacebookOrderDto,
  CreateFacebookOrderDto,
  ListFacebookOrdersQueryDto,
  ParseFacebookOrderDto,
} from './facebook-orders.dto';
import { FacebookOrdersService } from './facebook-orders.service';

/**
 * Facebook Order -> Invoice (Step 9): paste Messenger order text,
 * review parsed hints + product matches, confirm as order request /
 * quotation / invoice (+ optional delivery). No Graph API — that
 * needs a Page token + Meta app review.
 */
@ApiTags('facebook-orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'facebook-orders', version: '1' })
export class FacebookOrdersController {
  constructor(private readonly facebookOrders: FacebookOrdersService) {}

  @Post('parse')
  @RequirePermissions('catalog.view')
  @ApiOperation({ summary: 'Parse pasted Messenger order text + product match suggestions' })
  parse(@CurrentUser() user: AuthenticatedUser, @Body() dto: ParseFacebookOrderDto) {
    return this.facebookOrders.parse(user, dto.text);
  }

  @Get()
  @RequirePermissions('catalog.view')
  @ApiOperation({ summary: 'Facebook/manual order history (source=FACEBOOK/MANUAL)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListFacebookOrdersQueryDto) {
    return this.facebookOrders.list(user, query);
  }

  @Post()
  @RequirePermissions('catalog.manage')
  @ApiOperation({
    summary:
      'Confirm reviewed order: ORDER_REQUEST lead, QUOTATION, or INVOICE (real sale, due/COD; sale.create checked for INVOICE, delivery.manage for delivery)',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateFacebookOrderDto) {
    return this.facebookOrders.create(user, dto);
  }

  @Post(':id/convert')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Convert an open Facebook order to quotation/invoice' })
  convert(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ConvertFacebookOrderDto,
  ) {
    return this.facebookOrders.convertExisting(user, id, dto);
  }
}

@Module({
  imports: [SalesModule],
  controllers: [FacebookOrdersController],
  providers: [FacebookOrdersService, BranchAccessService],
})
export class FacebookOrdersModule {}
