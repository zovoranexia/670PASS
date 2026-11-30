import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import { AppException } from '../common/errors/app-exception.js';

export const JWT_ISSUER = '670pass';
export const JWT_AUDIENCE = '670pass-api';

export interface AccessTokenClaims {
  sub: string;
  /** Refresh-token family: killing the family (logout / reuse detection) kills the access token too */
  fid: string;
  typ: 'access';
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get accessTtlSeconds(): number {
    return this.config.jwtAccessTtlSeconds;
  }

  signAccessToken(userId: string, familyId: string): Promise<string> {
    const claims: AccessTokenClaims = { sub: userId, fid: familyId, typ: 'access' };
    return this.jwt.signAsync(claims, {
      secret: this.config.jwtAccessSecret,
      algorithm: 'HS256',
      expiresIn: this.config.jwtAccessTtlSeconds,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    try {
      const claims = await this.jwt.verifyAsync<AccessTokenClaims>(token, {
        secret: this.config.jwtAccessSecret,
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      if (claims.typ !== 'access' || !claims.sub || !claims.fid) throw new Error('bad claims');
      return claims;
    } catch (error) {
      const expired = error instanceof Error && error.name === 'TokenExpiredError';
      throw AppException.unauthorized(
        expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
        expired ? 'errors.tokenExpired' : 'errors.invalidToken',
      );
    }
  }
}
