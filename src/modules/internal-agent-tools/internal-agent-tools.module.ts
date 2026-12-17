import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module.js';
import { EvidencesModule } from '../evidences/evidences.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { ServiceSlotsModule } from '../service-slots/service-slots.module.js';
import { WarrantyModule } from '../warranty/warranty.module.js';
import { InternalAgentToolsController } from './internal-agent-tools.controller.js';
import { InternalAgentToolsService } from './internal-agent-tools.service.js';

@Module({
  imports: [
    AuditLogsModule,
    EvidencesModule,
    WarrantyModule,
    InventoryModule,
    ServiceSlotsModule,
  ],
  controllers: [InternalAgentToolsController],
  providers: [InternalAgentToolsService],
})
export class InternalAgentToolsModule {}
