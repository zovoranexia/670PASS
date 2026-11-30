import { Module } from '@nestjs/common';
import { AgentsGateway } from './agents.gateway.js';
import { AgentsService } from './agents.service.js';
import { AssetSigner } from './asset-signer.js';
import { CardRenderService } from './card-render.service.js';
import { AgentHub, LiveHub } from './hubs.js';
import { LiveGateway } from './live.gateway.js';
import { PrintAssetsController, PrintController } from './print.controller.js';
import { PrintJobsService } from './print-jobs.service.js';

/**
 * Phase 5: the bridge between the approved-card queue and the Windows Print Agents —
 * pairing, Socket.IO gateways, 300 DPI rendering, job lifecycle and signed asset downloads.
 */
@Module({
  controllers: [PrintController, PrintAssetsController],
  providers: [
    AgentHub,
    LiveHub,
    AssetSigner,
    AgentsService,
    CardRenderService,
    PrintJobsService,
    AgentsGateway,
    LiveGateway,
  ],
  exports: [PrintJobsService, AgentsService, CardRenderService],
})
export class PrintModule {}
