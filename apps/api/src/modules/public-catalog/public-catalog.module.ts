import {
  Body,
  Controller,
  Get,
  Module,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import {
  CreateOrderRequestDto,
  ListOrderRequestsQueryDto,
  UpdateOrderRequestStatusDto,
} from './public-catalog.dto';
import { PublicCatalogService } from './public-catalog.service';

/** Unauthenticated public catalog. Rate-limited via the global throttle
 * guard's expensive bucket (public/ paths). Allow-list payload only. */
@ApiTags('public-catalog')
@Controller({ path: 'public/catalog', version: '1' })
export class PublicCatalogController {
  constructor(private readonly catalog: PublicCatalogService) {}

  @Get(':slug')
  @ApiOperation({ summary: 'Public shop catalog (retail prices, in/out stock only)' })
  get(@Param('slug') slug: string) {
    return this.catalog.catalog(slug);
  }

  @Post(':slug/order-requests')
  @ApiOperation({
    summary: 'Submit an order request (lead; server-priced, no online payment)',
  })
  create(@Param('slug') slug: string, @Body() dto: CreateOrderRequestDto) {
    return this.catalog.createOrderRequest(slug, dto);
  }
}

@ApiTags('order-requests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'order-requests', version: '1' })
export class OrderRequestsController {
  constructor(private readonly catalog: PublicCatalogService) {}

  @Get()
  @RequirePermissions('catalog.view')
  @ApiOperation({ summary: 'Online order-request inbox (status filter, search, paging)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListOrderRequestsQueryDto) {
    return this.catalog.list(user, query);
  }

  @Patch(':id/status')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Mark NEW/CONTACTED/CONVERTED/CANCELLED' })
  setStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateOrderRequestStatusDto,
  ) {
    return this.catalog.setStatus(user, id, dto.status);
  }
}

@Module({
  controllers: [PublicCatalogController, OrderRequestsController],
  providers: [PublicCatalogService],
})
export class PublicCatalogModule {}
