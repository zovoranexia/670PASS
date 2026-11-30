import { Global, Module } from '@nestjs/common';
import { ConsumablesController } from './consumables.controller.js';
import { ConsumablesService } from './consumables.service.js';

@Global()
@Module({
  controllers: [ConsumablesController],
  providers: [ConsumablesService],
  exports: [ConsumablesService],
})
export class ConsumablesModule {}
