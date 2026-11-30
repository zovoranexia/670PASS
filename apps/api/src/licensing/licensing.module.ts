import { Global, Module } from '@nestjs/common';
import { LicenseController } from './license.controller.js';
import { LicenseService } from './license.service.js';
import { ProfileLimitGuard } from './profile-limit.guard.js';

@Global()
@Module({
  controllers: [LicenseController],
  providers: [LicenseService, ProfileLimitGuard],
  exports: [LicenseService, ProfileLimitGuard],
})
export class LicensingModule {}
