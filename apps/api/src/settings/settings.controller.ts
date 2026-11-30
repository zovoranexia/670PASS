import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  Patch,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { systemSettingsPatchSchema, type SystemSettingsPatch, LANGUAGES } from '@670pass/shared';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, Public, RequirePermissions } from '../auth/decorators.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { UPLOAD_LIMITS, requireFile, type UploadedFileLike } from '../common/http/uploads.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { AppException } from '../common/errors/app-exception.js';
import { HybridPublisher } from '../verification/hybrid-publisher.service.js';
import { SettingsService } from './settings.service.js';

type AssetKind = 'logo' | 'favicon';
const ASSET_KINDS: AssetKind[] = ['logo', 'favicon'];
const fileBody = {
  schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
} as const;

@ApiTags('settings')
@ApiBearerAuth()
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly hybrid: HybridPublisher,
  ) {}

  @Get()
  @RequirePermissions('settings:read')
  get() {
    return this.settings.get();
  }

  /** Partial update. The hybrid API key is write-only; send `null` to clear it. */
  @Patch()
  @RequirePermissions('settings:update')
  @ApiBody({ schema: z.toJSONSchema(systemSettingsPatchSchema, { io: 'input' }) as never })
  async patch(
    @Body(zodBody(systemSettingsPatchSchema)) body: SystemSettingsPatch,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    const { settings, change } = await this.settings.patch(
      body,
      { id: user.id, username: user.username },
      ctx,
    );
    const hybridChanged =
      change.after.verificationMode === 'HYBRID_PUBLIC' &&
      (change.before.verificationMode !== 'HYBRID_PUBLIC' ||
        change.before.hybridPublicEndpoint !== change.after.hybridPublicEndpoint ||
        change.before.hybridApiKeyEncrypted !== change.after.hybridApiKeyEncrypted);
    if (hybridChanged) await this.hybrid.resyncAll();
    return settings;
  }

  @Put(':kind')
  @RequirePermissions('settings:update')
  @ApiConsumes('multipart/form-data')
  @ApiBody(fileBody)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_LIMITS.image } }))
  upload(
    @Param('kind', new ParseEnumPipe(ASSET_KINDS)) kind: AssetKind,
    @UploadedFile() file: UploadedFileLike | undefined,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.settings.setLogo(
      kind,
      requireFile(file).buffer,
      { id: user.id, username: user.username },
      ctx,
    );
  }

  @Delete(':kind')
  @RequirePermissions('settings:update')
  clear(
    @Param('kind', new ParseEnumPipe(ASSET_KINDS)) kind: AssetKind,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.settings.clearLogo(kind, { id: user.id, username: user.username }, ctx);
  }
}

/** Unauthenticated: what the login page needs to render the organisation's branding. */
@ApiTags('branding')
@Controller('branding')
export class BrandingController {
  constructor(private readonly settings: SettingsService) {}

  @Public()
  @Get()
  async branding() {
    const s = await this.settings.get();
    return {
      orgName: s.orgName,
      orgShortName: s.orgShortName,
      primaryColor: s.primaryColor,
      secondaryColor: s.secondaryColor,
      logoUrl: s.logoUrl,
      faviconUrl: s.faviconUrl,
      defaultLanguage: s.defaultLanguage,
      languages: LANGUAGES,
    };
  }

  @Public()
  @Get(':kind')
  async asset(
    @Param('kind', new ParseEnumPipe(ASSET_KINDS)) kind: AssetKind,
    @Res() res: Response,
  ) {
    const asset = await this.settings.getBrandingAsset(kind);
    if (!asset) throw AppException.notFound('NOT_FOUND', 'errors.notFound');
    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(asset.data);
  }
}
