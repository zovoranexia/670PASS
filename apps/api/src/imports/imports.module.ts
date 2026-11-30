import { Module } from '@nestjs/common';
import { ImportsController } from './imports.controller.js';
import { PersonImportService } from './person-import.service.js';
import { PhotoZipService } from './photo-zip.service.js';

@Module({
  controllers: [ImportsController],
  providers: [PersonImportService, PhotoZipService],
  exports: [PersonImportService, PhotoZipService],
})
export class ImportsModule {}
