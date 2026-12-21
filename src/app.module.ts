import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import configuration from './config/configuration.js';
import { DatabaseModule } from './database/database.module.js';
import { APP_GUARD } from '@nestjs/core';
import { RolesGuard } from './common/guards/roles.guard.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { AuthService } from './modules/auth/auth.service.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { OrdersController } from './modules/orders/orders.controller.js';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module.js';
import { CasesModule } from './modules/cases/cases.module.js';
import { EvidencesModule } from './modules/evidences/evidences.module.js';
import { WarrantyModule } from './modules/warranty/warranty.module.js';
import { InventoryModule } from './modules/inventory/inventory.module.js';
import { ServiceSlotsModule } from './modules/service-slots/service-slots.module.js';
import { InternalAgentToolsModule } from './modules/internal-agent-tools/internal-agent-tools.module.js';
import { AgentRunsModule } from './modules/agent-runs/agent-runs.module.js';
import { ProposalsModule } from './modules/proposals/proposals.module.js';
import { ActionsModule } from './modules/actions/actions.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [
        {
          ttl: (config.get<number>('rateLimit.ttlSeconds') || 60) * 1000,
          limit: config.get<number>('rateLimit.maxAttempts') || 5,
        },
      ],
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    AuthModule,
    OrdersModule,
    AuditLogsModule,
    CasesModule,
    EvidencesModule,
    WarrantyModule,
    InventoryModule,
    ServiceSlotsModule,
    InternalAgentToolsModule,
    AgentRunsModule,
    ProposalsModule,
    ActionsModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
  ],
  controllers: [AuthController, OrdersController],
})
export class AppModule {}
