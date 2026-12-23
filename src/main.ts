import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { AppModule } from './app.module.js';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter.js';
import { RequestIdInterceptor } from './common/interceptors/request-id.interceptor.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  const config = app.get(ConfigService);

  app.use(helmet());

  app.enableCors({
    origin: config.get<string[]>('corsOrigins'),
    credentials: true,
  });

  app.useGlobalInterceptors(new RequestIdInterceptor());
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const openApiPath = path.join(
    process.cwd(),
    'contracts',
    'openapi',
    'solvio-v1.yaml',
  );

  const exposeApiDocs =
    (config.get<string>('nodeEnv') || 'development').toLowerCase() !== 'production' || process.env.ENABLE_API_DOCS === 'true';
  if (exposeApiDocs && fs.existsSync(openApiPath)) {
    const rawYaml = fs.readFileSync(openApiPath, 'utf8');
    const document = parseYaml(rawYaml);
    SwaggerModule.setup('docs', app, document);
  }

  const port = config.get<number>('port') || 3000;
  await app.listen(port);
}
bootstrap();
