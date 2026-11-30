import type { Language, Permission } from '@670pass/shared';

/** The authenticated principal attached to `req.user` by JwtAuthGuard. */
export interface AuthUser {
  id: string;
  username: string;
  email: string;
  fullName: string;
  language: Language;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  roles: string[];
  permissions: ReadonlySet<Permission>;
  /** Refresh-token family of the session this access token belongs to */
  familyId: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export interface UserDto {
  id: string;
  username: string;
  email: string;
  fullName: string;
  language: Language;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  roles: string[];
  permissions: Permission[];
}

export function toUserDto(user: AuthUser): UserDto {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    fullName: user.fullName,
    language: user.language,
    mfaEnabled: user.mfaEnabled,
    mustChangePassword: user.mustChangePassword,
    roles: user.roles,
    permissions: [...user.permissions].sort(),
  };
}
