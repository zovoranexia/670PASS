import { Controller, Get, Param, ParseEnumPipe, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { isoDateSchema } from '@670pass/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { localeForRequest } from '../common/errors/all-exceptions.filter.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { REPORT_KINDS, ReportsService, type ReportKind } from './reports.service.js';

const rangeSchema = z
  .object({ from: isoDateSchema.optional(), to: isoDateSchema.optional() })
  .refine((v) => !v.from || !v.to || v.to >= v.from, {
    message: 'validation.endBeforeStart',
    path: ['to'],
  });

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** CSV export (UTF-8 with BOM, localised headers). Every export is audited. */
  @Get(':kind')
  @RequirePermissions('report:export')
  async export(
    @Param('kind', new ParseEnumPipe(REPORT_KINDS)) kind: ReportKind,
    @Query(zodBody(rangeSchema)) range: z.infer<typeof rangeSchema>,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const report = await this.reports.generate(
      kind,
      range,
      localeForRequest(req),
      { id: user.id, username: user.username },
      ctx,
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
    res.setHeader('X-Row-Count', String(report.rows));
    res.setHeader('Cache-Control', 'no-store');
    res.end(report.csv);
  }
}
