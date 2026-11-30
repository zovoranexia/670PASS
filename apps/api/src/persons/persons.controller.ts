import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  hasPermission,
  personCreateSchema,
  personListQuerySchema,
  personStatusChangeSchema,
  personUpdateSchema,
  type PersonCreateInput,
  type PersonListQuery,
  type PersonStatusChangeInput,
  type PersonUpdateInput,
} from '@670pass/shared';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { UPLOAD_LIMITS, requireFile, type UploadedFileLike } from '../common/http/uploads.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { PersonsService, type PersonActor } from './persons.service.js';

const photoQuerySchema = z.object({ size: z.enum(['full', 'thumb']).default('full') });
const fileBody = {
  schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
} as const;

const actorOf = (user: AuthUser): PersonActor => ({ id: user.id, username: user.username });

/** Personal images must never be cached by browsers or proxies. */
function sendImage(res: Response, asset: { data: Buffer; contentType: string }) {
  res.setHeader('Content-Type', asset.contentType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(asset.data);
}

@ApiTags('persons')
@ApiBearerAuth()
@Controller('persons')
export class PersonsController {
  constructor(private readonly persons: PersonsService) {}

  @Get()
  @RequirePermissions('person:read')
  list(@Query(zodBody(personListQuerySchema)) query: PersonListQuery) {
    return this.persons.list(query);
  }

  @Get(':id')
  @RequirePermissions('person:read')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.persons.get(id, hasPermission(user.permissions, 'person:read_sensitive'));
  }

  @Post()
  @RequirePermissions('person:create')
  create(
    @Body(zodBody(personCreateSchema)) body: PersonCreateInput,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.persons.create(body, 'MANUAL', actorOf(user), ctx);
  }

  @Patch(':id')
  @RequirePermissions('person:update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(personUpdateSchema)) body: PersonUpdateInput,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.persons.update(id, body, actorOf(user), ctx);
  }

  /** Suspending / resigning / retiring / expiring a person revokes all of their active cards. */
  @Post(':id/status')
  @HttpCode(200)
  @RequirePermissions('person:update')
  changeStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(personStatusChangeSchema)) body: PersonStatusChangeInput,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.persons.changeStatus(id, body, actorOf(user), ctx);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('person:delete')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.persons.remove(id, actorOf(user), ctx);
  }

  // ───────────────────────── media ─────────────────────────

  @Put(':id/photo')
  @HttpCode(204)
  @RequirePermissions('person:capture_media')
  @ApiConsumes('multipart/form-data')
  @ApiBody(fileBody)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_LIMITS.image } }))
  async putPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.persons.setPhoto(id, requireFile(file).buffer, actorOf(user), ctx);
  }

  @Get(':id/photo')
  @RequirePermissions('person:read')
  async photo(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(zodBody(photoQuerySchema)) query: z.infer<typeof photoQuerySchema>,
    @Res() res: Response,
  ) {
    sendImage(res, await this.persons.getPhoto(id, query.size));
  }

  @Put(':id/signature')
  @HttpCode(204)
  @RequirePermissions('person:capture_media')
  @ApiConsumes('multipart/form-data')
  @ApiBody(fileBody)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_LIMITS.image } }))
  async putSignature(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.persons.setSignature(id, requireFile(file).buffer, actorOf(user), ctx);
  }

  @Get(':id/signature')
  @RequirePermissions('person:read')
  async signature(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    sendImage(res, await this.persons.getSignature(id));
  }
}
