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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { ReqContext, type RequestContext } from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import {
  RolesService,
  roleCreateSchema,
  roleUpdateSchema,
  type RoleCreateInput,
  type RoleUpdateInput,
} from './roles.service.js';
import {
  UsersService,
  adminUserCreateSchema,
  userListQuerySchema,
  userPatchSchema,
  type AdminUserCreateInput,
  type UserActor,
  type UserListQuery,
  type UserPatchInput,
} from './users.service.js';

const actorOf = (u: AuthUser): UserActor => ({
  id: u.id,
  username: u.username,
  permissions: u.permissions,
});

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermissions('user:read')
  list(@Query(zodBody(userListQuerySchema)) query: UserListQuery) {
    return this.users.list(query);
  }

  @Get(':id')
  @RequirePermissions('user:read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.get(id);
  }

  /** Returns `temporaryPassword` once when no password was supplied. The user must change it at first sign-in. */
  @Post()
  @RequirePermissions('user:manage')
  create(
    @Body(zodBody(adminUserCreateSchema)) body: AdminUserCreateInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.users.create(body, actorOf(u), ctx);
  }

  @Patch(':id')
  @RequirePermissions('user:manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(userPatchSchema)) body: UserPatchInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.users.update(id, body, actorOf(u), ctx);
  }

  @Post(':id/reset-password')
  @HttpCode(200)
  @RequirePermissions('user:manage')
  resetPassword(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.users.resetPassword(id, actorOf(u), ctx);
  }

  @Post(':id/reset-mfa')
  @HttpCode(204)
  @RequirePermissions('user:manage')
  async resetMfa(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.users.resetMfa(id, actorOf(u), ctx);
  }

  @Post(':id/unlock')
  @HttpCode(204)
  @RequirePermissions('user:manage')
  async unlock(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.users.unlock(id, actorOf(u), ctx);
  }
}

@ApiTags('roles')
@ApiBearerAuth()
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermissions('role:read')
  list() {
    return this.roles.list();
  }

  @Get('permissions')
  @RequirePermissions('role:read')
  catalogue() {
    return this.roles.catalogue();
  }

  @Post()
  @RequirePermissions('role:manage')
  create(
    @Body(zodBody(roleCreateSchema)) body: RoleCreateInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.roles.create(body, actorOf(u), ctx);
  }

  @Patch(':id')
  @RequirePermissions('role:manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(roleUpdateSchema)) body: RoleUpdateInput,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.roles.update(id, body, actorOf(u), ctx);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('role:manage')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthUser,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.roles.remove(id, actorOf(u), ctx);
  }
}
