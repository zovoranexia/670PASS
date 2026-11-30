import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  agentPairRequestSchema,
  printJobCreateSchema,
  type AgentPairRequest,
  type PrintJobCreateInput,
} from '@670pass/shared';
import type { Response } from 'express';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, Public, RequirePermissions } from '../auth/decorators.js';
import { visibleStatusesFor } from '../cards/cards.controller.js';
import { CardsService } from '../cards/cards.service.js';
import { AppException } from '../common/errors/app-exception.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { StorageService } from '../storage/storage.service.js';
import { AgentsService, agentCreateSchema, type AgentCreateInput } from './agents.service.js';
import { assetKey, AssetSigner, isAssetFile } from './asset-signer.js';
import { CardRenderService, type RenderSide } from './card-render.service.js';
import {
  PrintJobsService,
  printJobListQuerySchema,
  type PrintJobListQuery,
} from './print-jobs.service.js';

const actorOf = (u: AuthUser) => ({ id: u.id, username: u.username });
const SIDES: RenderSide[] = ['front', 'back', 'uv'];

@ApiTags('print')
@Controller('print')
export class PrintController {
  constructor(
    private readonly agents: AgentsService,
    private readonly jobs: PrintJobsService,
    private readonly cards: CardsService,
    private readonly renderer: CardRenderService,
  ) {}

  // ───────────────────────── agents ─────────────────────────

  @ApiBearerAuth()
  @Get('agents')
  @RequirePermissions('print:view')
  listAgents() {
    return this.agents.list();
  }

  /** Registers a print station; the one-time pairing code is returned once. */
  @ApiBearerAuth()
  @Post('agents')
  @RequirePermissions('print:manage_agents')
  createAgent(
    @Body(zodBody(agentCreateSchema)) body: AgentCreateInput,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.agents.create(body, actorOf(user), ctx);
  }

  /** Called by the agent itself: exchanges the pairing code for the persistent token. */
  @Public()
  @Post('agents/pair')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  pair(
    @Body(zodBody(agentPairRequestSchema)) body: AgentPairRequest,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.agents.pair(body, ctx);
  }

  @ApiBearerAuth()
  @Post('agents/:id/pairing-code')
  @HttpCode(200)
  @RequirePermissions('print:manage_agents')
  repair(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.agents.regeneratePairing(id, actorOf(user), ctx);
  }

  @ApiBearerAuth()
  @Delete('agents/:id')
  @HttpCode(204)
  @RequirePermissions('print:manage_agents')
  async revokeAgent(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.agents.revoke(id, actorOf(user), ctx);
    await this.jobs.abandonAgentJobs(id, actorOf(user));
  }

  // ───────────────────────── jobs ─────────────────────────

  @ApiBearerAuth()
  @Get('jobs')
  @RequirePermissions('print:view')
  listJobs(@Query(zodBody(printJobListQuerySchema)) query: PrintJobListQuery) {
    return this.jobs.list(query);
  }

  @ApiBearerAuth()
  @Get('jobs/:id')
  @RequirePermissions('print:view')
  getJob(@Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.get(id);
  }

  @ApiBearerAuth()
  @Post('jobs')
  @RequirePermissions('print:execute')
  createJobs(
    @Body(zodBody(printJobCreateSchema)) body: PrintJobCreateInput,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.jobs.create(body, actorOf(user), ctx);
  }

  @ApiBearerAuth()
  @Post('jobs/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('print:execute')
  cancelJob(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.jobs.cancel(id, actorOf(user), ctx);
  }

  @ApiBearerAuth()
  @Post('jobs/:id/retry')
  @HttpCode(200)
  @RequirePermissions('print:execute')
  retryJob(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.jobs.retry(id, actorOf(user), ctx);
  }

  // ───────────────────────── preview ─────────────────────────

  /** The exact 300 DPI artwork that would be printed (same engine as the print jobs). */
  @ApiBearerAuth()
  @Get('render/:cardId/:side')
  @RequirePermissions('card:read')
  async preview(
    @Param('cardId', ParseUUIDPipe) cardId: string,
    @Param('side', new ParseEnumPipe(SIDES)) side: RenderSide,
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ) {
    await this.cards.get(cardId, visibleStatusesFor(user)); // same visibility rules as the card itself
    const png = await this.renderer.render(cardId, side);
    if (!png) throw AppException.notFound('NOT_FOUND', 'errors.notFound');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(png);
  }
}

/** Signed download links handed to print agents. No session: the signature is the credential. */
@ApiTags('print')
@Controller('print/assets')
export class PrintAssetsController {
  constructor(
    private readonly signer: AssetSigner,
    private readonly storage: StorageService,
  ) {}

  @Public()
  @Get(':jobId/:file')
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async asset(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('file') file: string,
    @Query('exp') exp: string | undefined,
    @Query('sig') sig: string | undefined,
    @Res() res: Response,
  ) {
    if (!isAssetFile(file) || !exp || !sig || !this.signer.verify(jobId, file, Number(exp), sig)) {
      throw AppException.forbidden('ASSET_LINK_INVALID', 'errors.assetLinkInvalid');
    }
    const asset = await this.storage.get(assetKey(jobId, file));
    if (!asset) throw AppException.notFound('NOT_FOUND', 'errors.notFound');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(asset.data);
  }
}
