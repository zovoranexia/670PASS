import {
  Body,
  Controller,
  Delete,
  Get,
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
  cardTemplateSchema,
  cardTemplateUpdateSchema,
  type CardTemplateInput,
  type CardTemplateUpdateInput,
} from '@670pass/shared';
import type { Response } from 'express';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { UPLOAD_LIMITS, requireFile, type UploadedFileLike } from '../common/http/uploads.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import {
  TemplatesService,
  templateListQuerySchema,
  type TemplateListQuery,
} from './templates.service.js';

@ApiTags('templates')
@ApiBearerAuth()
@Controller('templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  @RequirePermissions('template:read')
  list(@Query(zodBody(templateListQuerySchema)) query: TemplateListQuery) {
    return this.templates.list(query);
  }

  @Post('assets')
  @RequirePermissions('template:manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_LIMITS.image } }))
  uploadAsset(@UploadedFile() file: UploadedFileLike | undefined) {
    return this.templates.uploadAsset(requireFile(file).buffer);
  }

  @Get('assets/:name')
  @RequirePermissions('template:read')
  async asset(@Param('name') name: string, @Res() res: Response) {
    const asset = await this.templates.getAsset(name);
    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(asset.data);
  }

  @Get(':id')
  @RequirePermissions('template:read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.templates.get(id);
  }

  @Post()
  @RequirePermissions('template:manage')
  create(
    @Body(zodBody(cardTemplateSchema)) body: CardTemplateInput,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.templates.create(body, { id: user.id, username: user.username }, ctx);
  }

  @Patch(':id')
  @RequirePermissions('template:manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(cardTemplateUpdateSchema)) body: CardTemplateUpdateInput,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.templates.update(id, body, { id: user.id, username: user.username }, ctx);
  }

  @Delete(':id')
  @RequirePermissions('template:manage')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.templates.remove(id, { id: user.id, username: user.username }, ctx);
  }
}
