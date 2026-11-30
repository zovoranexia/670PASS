import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { loadConfig } from './config/env.js';

async function bootstrap(): Promise<void> {
  const config = loadConfig(); // fail fast, with a readable message, on bad configuration
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: false,
    // The inbound HMAC webhook signs the exact request bytes, so the raw body must be kept.
    rawBody: true,
  });
  configureApp(app, config);

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('670PASS API')
      .setDescription('On-premise ID Card Management System')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build(),
  );
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(config.port);
  new Logger('Bootstrap').log(`API listening on :${config.port} (docs at /api/docs)`);
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
