import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import { ImageService } from './image.service.js';
import { OBJECT_STORE, StorageService, createObjectStore } from './storage.service.js';

@Global()
@Module({
  providers: [
    {
      provide: OBJECT_STORE,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) => createObjectStore(c),
    },
    StorageService,
    ImageService,
  ],
  exports: [StorageService, ImageService, OBJECT_STORE],
})
export class StorageModule {}
