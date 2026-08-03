import 'reflect-metadata';
import { loadEnvFile } from '@ethos/db';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

// 모듈이 process.env를 읽기 전에 .env를 올린다.
loadEnvFile();

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  await app.listen(Number(process.env.PORT) || 3000);
  console.log(`core-api listening on ${await app.getUrl()}`);
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
