import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  apiKeyCreateSchema,
  ldapConfigSchema,
  ldapTestOverrideSchema,
  type ApiKeyCreateInput,
  type LdapConfigInput,
  type LdapTestOverride,
} from '@670pass/shared';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { ApiKeysService } from './api-keys.service.js';
import { LdapService } from './ldap/ldap.service.js';

const syncBody = z.object({ dryRun: z.boolean().default(true) });
const logsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

const actorOf = (u: AuthUser) => ({ id: u.id, username: u.username });

@ApiTags('integrations')
@ApiBearerAuth()
@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly keys: ApiKeysService,
    private readonly ldap: LdapService,
  ) {}

  // ───────────────────────── API keys (inbound REST / webhook) ─────────────────────────

  @Get('api-keys')
  @RequirePermissions('integration:read')
  listKeys() {
    return this.keys.list();
  }

  /** The key and its signing secret are returned ONCE, in this response only. */
  @Post('api-keys')
  @RequirePermissions('integration:manage')
  createKey(
    @Body(zodBody(apiKeyCreateSchema)) body: ApiKeyCreateInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.keys.create(body, actorOf(u), ctx);
  }

  @Delete('api-keys/:id')
  @HttpCode(204)
  @RequirePermissions('integration:manage')
  async revokeKey(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.keys.revoke(id, actorOf(u), ctx);
  }

  // ───────────────────────── LDAP / Active Directory ─────────────────────────

  @Get('ldap')
  @RequirePermissions('integration:read')
  getLdap() {
    return this.ldap.getConfig();
  }

  /** Saves the connector (the bind password is write-only) and (re)schedules the cron sync. */
  @Put('ldap')
  @RequirePermissions('integration:manage')
  saveLdap(
    @Body(zodBody(ldapConfigSchema)) body: LdapConfigInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.ldap.saveConfig(body, actorOf(u), ctx);
  }

  /** Connects, binds and counts a few users — with the saved settings, optionally overridden. */
  @Post('ldap/test')
  @HttpCode(200)
  @RequirePermissions('integration:manage')
  testLdap(@Body(zodBody(ldapTestOverrideSchema)) body: LdapTestOverride) {
    return this.ldap.testConnection(body);
  }

  /** `dryRun` (default) reports what would change; `dryRun: false` applies it. */
  @Post('ldap/sync')
  @HttpCode(200)
  @RequirePermissions('integration:manage')
  syncLdap(
    @Body(zodBody(syncBody)) body: z.infer<typeof syncBody>,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.ldap.sync({ dryRun: body.dryRun }, actorOf(u), ctx);
  }

  @Get('sync-logs')
  @RequirePermissions('integration:read')
  logs(@Query(zodBody(logsQuery)) q: z.infer<typeof logsQuery>) {
    return this.ldap.syncLogs(q.limit);
  }
}
