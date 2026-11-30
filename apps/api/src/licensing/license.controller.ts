import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { licenseFileSchema, type LicenseFile } from '@670pass/shared';
import { z } from 'zod';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { LicenseService } from './license.service.js';

@ApiTags('license')
@ApiBearerAuth()
@Controller('license')
export class LicenseController {
  constructor(private readonly license: LicenseService) {}

  /** Status, limits, support period and whether the renewal banner should show. */
  @Get()
  @RequirePermissions('license:read')
  state() {
    return this.license.getState();
  }

  /** Give this value to the vendor to receive a licence bound to this server. */
  @Get('fingerprint')
  @RequirePermissions('license:read')
  fingerprint() {
    return { hardwareFingerprint: this.license.getHardwareFingerprint() };
  }

  /** Upload the vendor-signed `.lic` JSON file. */
  @Post()
  @HttpCode(200)
  @RequirePermissions('license:upload')
  @ApiBody({ schema: z.toJSONSchema(licenseFileSchema, { io: 'input' }) as never })
  upload(
    @Body(zodBody(licenseFileSchema)) body: LicenseFile,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.license.upload(body, { id: user.id, username: user.username }, ctx);
  }
}
