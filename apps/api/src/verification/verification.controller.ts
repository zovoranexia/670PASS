import { Body, Controller, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { verificationTokenSchema } from '@670pass/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Public, RequirePermissions } from '../auth/decorators.js';
import { zodBody } from '../common/http/zod-validation.pipe.js';
import { VerificationService } from './verification.service.js';

const scanSchema = z.object({ code: z.string().min(1).max(4096) });

@ApiTags('verification')
@Controller('verify')
export class VerificationController {
  constructor(private readonly verification: VerificationService) {}

  /** Scan result for a QR text (URL, token or offline-signed payload). Security verifiers only. */
  @ApiBearerAuth()
  @Post('scan')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @RequirePermissions('verify:scan')
  scan(@Body(zodBody(scanSchema)) body: z.infer<typeof scanSchema>) {
    return this.verification.scan(body.code);
  }

  @ApiBearerAuth()
  @Get('photo/:token')
  @RequirePermissions('verify:scan')
  async photo(
    @Param('token', zodBody(verificationTokenSchema)) token: string,
    @Res() res: Response,
  ) {
    const asset = await this.verification.photoForToken(token);
    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(asset.data);
  }

  /** Signed revocation list; the offline scanner PWA caches it whenever it is online. */
  @ApiBearerAuth()
  @Get('crl')
  @RequirePermissions('verify:scan')
  crl() {
    return this.verification.revocationList();
  }

  /** Public keys are public by design: they let a scanner verify offline QR codes. */
  @Public()
  @Get('keys')
  keys() {
    return this.verification.publicKeys();
  }
}
