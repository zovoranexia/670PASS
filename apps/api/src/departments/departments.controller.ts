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
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { departmentSchema, type DepartmentInput } from '@670pass/shared';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import {
  DepartmentsService,
  departmentPatchSchema,
  type DepartmentPatch,
} from './departments.service.js';

@ApiTags('departments')
@ApiBearerAuth()
@Controller('departments')
export class DepartmentsController {
  constructor(private readonly departments: DepartmentsService) {}

  @Get()
  @RequirePermissions('department:read')
  list() {
    return this.departments.list();
  }

  @Get('tree')
  @RequirePermissions('department:read')
  tree() {
    return this.departments.tree();
  }

  @Get(':id')
  @RequirePermissions('department:read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.departments.get(id);
  }

  @Post()
  @RequirePermissions('department:manage')
  create(
    @Body(zodBody(departmentSchema)) body: DepartmentInput,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.departments.create(body, { id: user.id, username: user.username }, ctx);
  }

  @Patch(':id')
  @RequirePermissions('department:manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(departmentPatchSchema)) body: DepartmentPatch,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.departments.update(id, body, { id: user.id, username: user.username }, ctx);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('department:manage')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.departments.remove(id, { id: user.id, username: user.username }, ctx);
  }
}
