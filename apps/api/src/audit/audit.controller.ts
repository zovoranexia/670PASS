import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/decorators.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { AuditService, auditListQuerySchema, type AuditListQuery } from './audit.service.js';

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit:read')
  list(@Query(zodBody(auditListQuerySchema)) query: AuditListQuery) {
    return this.audit.list(query);
  }

  /** Re-computes every hash in the chain; reports the first broken record, if any. */
  @Get('verify')
  @RequirePermissions('audit:verify_chain')
  verify() {
    return this.audit.verifyChain();
  }
}
