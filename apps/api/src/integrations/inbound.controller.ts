import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  integrationPersonStatusSchema,
  integrationPersonUpsertSchema,
  type IntegrationPersonStatusInput,
  type IntegrationPersonUpsertInput,
} from '@670pass/shared';
import type { Request } from 'express';
import { Public } from '../auth/decorators.js';
import { AppException } from '../common/errors/app-exception.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { DepartmentsService } from '../departments/departments.service.js';
import { PersonsService, type PersonActor } from '../persons/persons.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ApiKeyHmacGuard, RequireApiScope } from './api-key-hmac.guard.js';

/**
 * Real-time HRIS / CRM receiver. Not a browser API: authenticated by API key + HMAC, not by JWT.
 * Every call is recorded in the synchronisation history.
 */
@ApiTags('integrations')
@ApiHeader({ name: 'X-API-Key', description: 'p670_… key from Backoffice → Integrations' })
@ApiHeader({ name: 'X-Timestamp', description: 'Unix seconds; ±300 s accepted' })
@ApiHeader({
  name: 'X-Signature',
  description: 'hex HMAC-SHA256(signingSecret, `${timestamp}.${rawBody}`)',
})
@Controller('integrations/persons')
@Public()
@UseGuards(ApiKeyHmacGuard)
@Throttle({ default: { limit: 300, ttl: 60_000 } })
export class InboundController {
  constructor(
    private readonly persons: PersonsService,
    private readonly departments: DepartmentsService,
    private readonly prisma: PrismaService,
  ) {}

  private actor(req: Request): PersonActor {
    return { id: null, username: `api-key:${req.apiKey!.prefix}` };
  }

  private async log(
    status: 'SUCCESS' | 'FAILED',
    counts: { created?: number; updated?: number; skipped?: number },
    errors: unknown,
    req: Request,
  ) {
    await this.prisma.syncLog.create({
      data: {
        source: 'API_WEBHOOK',
        status,
        finishedAt: new Date(),
        createdCount: counts.created ?? 0,
        updatedCount: counts.updated ?? 0,
        skippedCount: counts.skipped ?? 0,
        failedCount: status === 'FAILED' ? 1 : 0,
        errorsJson: errors ? ({ key: req.apiKey!.prefix, error: errors } as never) : undefined,
      },
    });
  }

  /** Create or update one person; a status other than ACTIVE revokes their cards. */
  @Post('upsert')
  @HttpCode(200)
  @RequireApiScope('persons:upsert')
  async upsert(
    @Body(zodBody(integrationPersonUpsertSchema)) body: IntegrationPersonUpsertInput,
    @Req() req: Request,
    @ReqContext() ctx: RequestContext,
  ) {
    try {
      const department = await this.departments.findByCode(body.departmentCode);
      if (!department)
        throw AppException.unprocessable('DEPARTMENT_UNKNOWN', 'errors.departmentUnknown', {
          value: body.departmentCode,
        });
      const outcome = await this.persons.upsertFromSource(
        {
          externalId: body.externalId,
          employeeOrMemberNo: body.employeeOrMemberNo,
          fullName: body.fullName,
          titleOrRank: body.titleOrRank ?? null,
          departmentId: department.id,
          category: body.category,
          email: body.email ?? null,
          phone: body.phone ?? null,
          nationalIdNo: body.nationalIdNo ?? null,
          bloodType: body.bloodType ?? null,
          emergencyContact: body.emergencyContact ?? null,
          joinDate: body.joinDate ?? null,
          contractEndDate: body.contractEndDate ?? null,
          status: body.status,
          metadata: body.metadata,
        },
        'API_WEBHOOK',
        this.actor(req),
        ctx,
      );
      await this.log(
        'SUCCESS',
        {
          created: outcome.action === 'CREATED' ? 1 : 0,
          updated: outcome.action === 'UPDATED' ? 1 : 0,
          skipped: outcome.action === 'UNCHANGED' ? 1 : 0,
        },
        null,
        req,
      );
      return {
        action: outcome.action,
        personId: outcome.personId,
        status: body.status,
        revokedCards: outcome.revokedCardIds.length,
      };
    } catch (error) {
      await this.log('FAILED', {}, error instanceof AppException ? error.code : 'ERROR', req);
      throw error;
    }
  }

  /** Change status only (e.g. HR system reports a resignation). Revokes active cards automatically. */
  @Post('status')
  @HttpCode(200)
  @RequireApiScope('persons:status')
  async status(
    @Body(zodBody(integrationPersonStatusSchema)) body: IntegrationPersonStatusInput,
    @Req() req: Request,
    @ReqContext() ctx: RequestContext,
  ) {
    try {
      const result = await this.persons.changeStatusByIdentifier(
        { externalId: body.externalId, employeeOrMemberNo: body.employeeOrMemberNo },
        body.status,
        body.reason ?? null,
        'API_WEBHOOK',
        this.actor(req),
        ctx,
      );
      await this.log('SUCCESS', { updated: 1 }, null, req);
      return {
        personId: result.person.id,
        status: result.person.status,
        revokedCards: result.revokedCardIds.length,
      };
    } catch (error) {
      await this.log('FAILED', {}, error instanceof AppException ? error.code : 'ERROR', req);
      throw error;
    }
  }
}
