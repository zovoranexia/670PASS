import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { localeForRequest } from '../common/errors/all-exceptions.filter.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { UPLOAD_LIMITS, requireFile, type UploadedFileLike } from '../common/http/uploads.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { PersonImportService } from './person-import.service.js';
import { PhotoZipService } from './photo-zip.service.js';

/** Multipart fields arrive as strings. `dryRun` defaults to TRUE so nothing is committed by accident. */
const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === 'true' || v === '1'));

const importFields = z.object({ dryRun: flag(true), updateExisting: flag(true) });
const photoFields = z.object({ dryRun: flag(true) });
const templateQuery = z.object({ format: z.enum(['csv', 'xlsx']).default('xlsx') });

const actorOf = (u: AuthUser) => ({ id: u.id, username: u.username });

@ApiTags('import')
@ApiBearerAuth()
@Controller('import/persons')
export class ImportsController {
  constructor(
    private readonly people: PersonImportService,
    private readonly photos: PhotoZipService,
  ) {}

  /** Template with canonical headers and a localised guide sheet (language from the request). */
  @Get('template')
  @RequirePermissions('person:import')
  async template(
    @Query(zodBody(templateQuery)) q: z.infer<typeof templateQuery>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const file = await this.people.buildTemplate(localeForRequest(req), q.format);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.end(file.data);
  }

  /** Validate (dry run, default) or commit a CSV / Excel file of people. */
  @Post()
  @HttpCode(200)
  @RequirePermissions('person:import')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_LIMITS.spreadsheet } }))
  importPeople(
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body(zodBody(importFields)) body: z.infer<typeof importFields>,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.people.run(requireFile(file), body, actorOf(user), ctx);
  }

  /** ZIP of `<employeeNo>.jpg|png` portraits. */
  @Post('photos')
  @HttpCode(200)
  @RequirePermissions('person:import', 'person:capture_media')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_LIMITS.zip } }))
  importPhotos(
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body(zodBody(photoFields)) body: z.infer<typeof photoFields>,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.photos.run(requireFile(file), body, actorOf(user), ctx);
  }
}
