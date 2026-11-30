import { Global, Module } from '@nestjs/common';
import { HybridPublisher } from './hybrid-publisher.service.js';
import { QrService } from './qr.service.js';
import { SigningKeysService } from './signing-keys.service.js';
import { VerificationController } from './verification.controller.js';
import { VerificationService } from './verification.service.js';

@Global()
@Module({
  controllers: [VerificationController],
  providers: [SigningKeysService, QrService, VerificationService, HybridPublisher],
  exports: [SigningKeysService, QrService, VerificationService, HybridPublisher],
})
export class VerificationModule {}
