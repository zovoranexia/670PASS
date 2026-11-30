import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  changePasswordSchema,
  loginSchema,
  totpCodeSchema,
  updateProfileSchema,
  type ChangePasswordInput,
  type LoginInput,
  type UpdateProfileInput,
} from '@670pass/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppException } from '../common/errors/app-exception.js';
import {
  ReqContext,
  contextFromRequest,
  type RequestContext,
} from '../common/http/request-context.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import { AuthService, type AuthResult } from './auth.service.js';
import { toUserDto, type AuthUser } from './auth.types.js';
import { AllowPasswordChangePending, CurrentUser, Public } from './decorators.js';

export const REFRESH_COOKIE = 'pass670_rt';
const COOKIE_PATH = '/api/v1/auth';

const mfaCodeSchema = z.object({ code: totpCodeSchema });
const mfaDisableSchema = z.object({ password: z.string().min(1).max(128), code: totpCodeSchema });

const jsonBody = (schema: z.ZodType) =>
  ApiBody({ schema: z.toJSONSchema(schema, { io: 'input' }) as never });

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private setRefreshCookie(res: Response, result: AuthResult): void {
    res.cookie(REFRESH_COOKIE, result.refresh.rawToken, {
      httpOnly: true,
      secure: this.config.cookieSecure,
      sameSite: 'strict',
      path: COOKIE_PATH,
      expires: result.refresh.expiresAt,
    });
  }

  private clearRefreshCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE, {
      httpOnly: true,
      secure: this.config.cookieSecure,
      sameSite: 'strict',
      path: COOKIE_PATH,
    });
  }

  private publicResult(result: AuthResult) {
    return { accessToken: result.accessToken, expiresIn: result.expiresIn, user: result.user };
  }

  /** Access token (15 min) in the body; rotating refresh token in an HttpOnly cookie. */
  @Public()
  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @jsonBody(loginSchema)
  async login(
    @Body(zodBody(loginSchema)) body: LoginInput,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(body, ctx);
    this.setRefreshCookie(res, result);
    return this.publicResult(result);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = (req.cookies as Record<string, string | undefined> | undefined)?.[REFRESH_COOKIE];
    if (!token) throw AppException.unauthorized('INVALID_TOKEN', 'errors.invalidToken');
    try {
      const result = await this.auth.refresh(token, contextFromRequest(req));
      this.setRefreshCookie(res, result);
      return this.publicResult(result);
    } catch (error) {
      this.clearRefreshCookie(res);
      throw error;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const token = (req.cookies as Record<string, string | undefined> | undefined)?.[REFRESH_COOKIE];
    await this.auth.logout(token, contextFromRequest(req));
    this.clearRefreshCookie(res);
  }

  @ApiBearerAuth()
  @AllowPasswordChangePending()
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return toUserDto(user);
  }

  @ApiBearerAuth()
  @AllowPasswordChangePending()
  @Patch('profile')
  @jsonBody(updateProfileSchema)
  updateProfile(
    @CurrentUser() user: AuthUser,
    @Body(zodBody(updateProfileSchema)) body: UpdateProfileInput,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.auth.updateProfile(user, body, ctx);
  }

  @ApiBearerAuth()
  @AllowPasswordChangePending()
  @Post('change-password')
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @jsonBody(changePasswordSchema)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body(zodBody(changePasswordSchema)) body: ChangePasswordInput,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.auth.changePassword(user, body, ctx);
  }

  @ApiBearerAuth()
  @Post('mfa/setup')
  @HttpCode(200)
  setupMfa(@CurrentUser() user: AuthUser) {
    return this.auth.setupMfa(user);
  }

  @ApiBearerAuth()
  @Post('mfa/enable')
  @HttpCode(204)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @jsonBody(mfaCodeSchema)
  async enableMfa(
    @CurrentUser() user: AuthUser,
    @Body(zodBody(mfaCodeSchema)) body: z.infer<typeof mfaCodeSchema>,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.auth.enableMfa(user, body.code, ctx);
  }

  @ApiBearerAuth()
  @Post('mfa/disable')
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @jsonBody(mfaDisableSchema)
  async disableMfa(
    @CurrentUser() user: AuthUser,
    @Body(zodBody(mfaDisableSchema)) body: z.infer<typeof mfaDisableSchema>,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    await this.auth.disableMfa(user, body.password, body.code, ctx);
  }
}
