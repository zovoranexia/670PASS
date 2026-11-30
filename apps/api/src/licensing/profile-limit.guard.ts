import { type CanActivate, Injectable, UseGuards, applyDecorators } from '@nestjs/common';
import { LicenseService } from './license.service.js';

/** Rejects the request with 403 LICENSE_LIMIT when one more active profile would exceed the licence. */
@Injectable()
export class ProfileLimitGuard implements CanActivate {
  constructor(private readonly license: LicenseService) {}

  async canActivate(): Promise<boolean> {
    await this.license.assertCanActivateProfiles(1);
    return true;
  }
}

/** Put on endpoints that create (or re-activate) a single active Person. Bulk flows call the service directly. */
export const EnforceProfileLimit = () => applyDecorators(UseGuards(ProfileLimitGuard));
