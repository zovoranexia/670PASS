import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  consumableCreateSchema,
  consumableUpdateSchema,
  stockAdjustSchema,
  stockInSchema,
  type ConsumableCreateInput,
  type ConsumableUpdateInput,
  type StockAdjustInput,
  type StockInInput,
} from '@670pass/shared';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { ConsumablesService } from './consumables.service.js';

const ledgerQuery = z.object({
  stockId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
const listQuery = z.object({
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

const actorOf = (u: AuthUser) => ({ id: u.id, username: u.username });

@ApiTags('consumables')
@ApiBearerAuth()
@Controller('consumables')
export class ConsumablesController {
  constructor(private readonly consumables: ConsumablesService) {}

  @Get()
  @RequirePermissions('consumable:read')
  list(@Query(zodBody(listQuery)) q: z.infer<typeof listQuery>) {
    return this.consumables.list(q);
  }

  @Get('low-stock')
  @RequirePermissions('consumable:read')
  low() {
    return this.consumables.lowStock();
  }

  @Get('ledger')
  @RequirePermissions('consumable:read')
  ledger(@Query(zodBody(ledgerQuery)) q: z.infer<typeof ledgerQuery>) {
    return this.consumables.ledger(q);
  }

  @Get(':id')
  @RequirePermissions('consumable:read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.consumables.get(id);
  }

  @Post()
  @RequirePermissions('consumable:manage')
  create(
    @Body(zodBody(consumableCreateSchema)) body: ConsumableCreateInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.consumables.create(body, actorOf(u), ctx);
  }

  @Patch(':id')
  @RequirePermissions('consumable:manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(consumableUpdateSchema)) body: ConsumableUpdateInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.consumables.update(id, body, actorOf(u), ctx);
  }

  @Post(':id/stock-in')
  @HttpCode(200)
  @RequirePermissions('consumable:manage')
  stockIn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(stockInSchema)) body: StockInInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.consumables.stockIn(id, body, actorOf(u), ctx);
  }

  @Post(':id/adjust')
  @HttpCode(200)
  @RequirePermissions('consumable:manage')
  adjust(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(stockAdjustSchema)) body: StockAdjustInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.consumables.adjust(id, body, actorOf(u), ctx);
  }
}
