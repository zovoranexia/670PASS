import { Global, Module } from '@nestjs/common';
import { BrandingController, SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';

@Global()
@Module({
  controllers: [SettingsController, BrandingController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
