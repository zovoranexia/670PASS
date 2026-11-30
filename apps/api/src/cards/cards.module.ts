import { Global, Module } from '@nestjs/common';
import { CardPrintingService } from './card-printing.service.js';
import { CardRevocationService } from './card-revocation.service.js';
import { CardSerialService } from './card-serial.service.js';
import { CardsController, PrintQueueController } from './cards.controller.js';
import { CardsService } from './cards.service.js';

@Global()
@Module({
  controllers: [CardsController, PrintQueueController],
  providers: [CardsService, CardPrintingService, CardRevocationService, CardSerialService],
  exports: [CardsService, CardPrintingService, CardRevocationService, CardSerialService],
})
export class CardsModule {}
