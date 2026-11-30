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
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  PRINTABLE_CARD_STATUSES,
  cardApproveSchema,
  cardCreateSchema,
  cardListQuerySchema,
  cardRejectSchema,
  cardReprintSchema,
  cardRevokeSchema,
  cardRfidSchema,
  hasAnyPermission,
  isoDateSchema,
  uuidSchema,
  type CardApproveInput,
  type CardCreateInput,
  type CardListQuery,
  type CardRejectInput,
  type CardReprintInput,
  type CardRevokeInput,
  type CardStatus,
} from '@670pass/shared';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { UPLOAD_LIMITS, type UploadedFileLike } from '../common/http/uploads.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { CardPrintingService } from './card-printing.service.js';
import { CardsService } from './cards.service.js';

const updateSchema = z.object({
  templateId: uuidSchema.optional(),
  expiryDate: isoDateSchema.optional(),
});
const issueFieldsSchema = z.object({ note: z.string().trim().max(500).optional() });

const actorOf = (u: AuthUser) => ({ id: u.id, username: u.username });

/**
 * Print operators may only see cards that are approved/being printed — never drafts or the full
 * card register. Anyone who can create/approve/revoke cards or read the audit trail sees everything.
 */
export function visibleStatusesFor(user: AuthUser): readonly CardStatus[] | undefined {
  const broad = hasAnyPermission(user.permissions, [
    'card:create',
    'card:approve',
    'card:revoke',
    'card:reprint',
    'audit:read',
  ]);
  return broad ? undefined : [...PRINTABLE_CARD_STATUSES, 'PRINTING', 'PRINTED'];
}

@ApiTags('cards')
@ApiBearerAuth()
@Controller('cards')
export class CardsController {
  constructor(private readonly cards: CardsService) {}

  @Get()
  @RequirePermissions('card:read')
  list(@Query(zodBody(cardListQuerySchema)) query: CardListQuery, @CurrentUser() user: AuthUser) {
    return this.cards.list(query, visibleStatusesFor(user));
  }

  @Post()
  @RequirePermissions('card:create')
  create(
    @Body(zodBody(cardCreateSchema)) body: CardCreateInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.create(body, actorOf(u), ctx);
  }

  /** Replace a card: new serial linked to the old one; mandatory reason. */
  @Post('reprint')
  @RequirePermissions('card:reprint')
  reprint(
    @Body(zodBody(cardReprintSchema)) body: CardReprintInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.reprint(body, actorOf(u), ctx);
  }

  @Get(':id')
  @RequirePermissions('card:read')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.cards.get(id, visibleStatusesFor(user));
  }

  @Patch(':id')
  @RequirePermissions('card:create')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(updateSchema)) body: z.infer<typeof updateSchema>,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.updateDraft(id, body, actorOf(u), ctx);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermissions('card:submit')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.submit(id, actorOf(u), ctx);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('card:approve')
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(cardApproveSchema)) body: CardApproveInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.approve(id, body, actorOf(u), ctx);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('card:reject')
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(cardRejectSchema)) body: CardRejectInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.reject(id, body, actorOf(u), ctx);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @RequirePermissions('card:revoke')
  revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(cardRevokeSchema)) body: CardRevokeInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.revoke(id, body, actorOf(u), ctx);
  }

  @Post(':id/rfid')
  @HttpCode(200)
  @RequirePermissions('print:record_rfid')
  rfid(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(cardRfidSchema)) body: z.infer<typeof cardRfidSchema>,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.recordRfid(id, body.rfidUid, actorOf(u), ctx);
  }

  /** Handover: optional multipart `file` (recipient signature / photo proof) and `note`. */
  @Post(':id/issue')
  @HttpCode(200)
  @RequirePermissions('card:issue')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_LIMITS.image } }))
  issue(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body(zodBody(issueFieldsSchema)) body: z.infer<typeof issueFieldsSchema>,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cards.issue(
      id,
      { note: body.note ?? null, proof: file?.buffer ?? null },
      actorOf(u),
      ctx,
    );
  }

  @Get(':id/handover-proof')
  @RequirePermissions('card:read')
  async proof(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const asset = await this.cards.getHandoverProof(id);
    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(asset.data);
  }

  @Get(':id/qr')
  @RequirePermissions('card:read')
  qr(@Param('id', ParseUUIDPipe) id: string) {
    return this.cards.qrContent(id);
  }

  @Get(':id/eid')
  @RequirePermissions('card:view_eid')
  eid(@Param('id', ParseUUIDPipe) id: string) {
    return this.cards.digitalId(id);
  }

  @Get(':id/history')
  @RequirePermissions('card:read')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.cards.history(id);
  }
}

@ApiTags('print')
@ApiBearerAuth()
@Controller('print')
export class PrintQueueController {
  constructor(private readonly printing: CardPrintingService) {}

  /** Approved cards waiting for the printer — the only cards a print operator works with. */
  @Get('queue')
  @RequirePermissions('print:view')
  queue() {
    return this.printing.queue();
  }
}
