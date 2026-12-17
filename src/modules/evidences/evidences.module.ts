import { Module } from '@nestjs/common';
import { LocalEvidenceStorageService } from './local-evidence-storage/local-evidence-storage.service.js';
import { EvidencesService } from './evidences.service.js';
import { EvidencesController } from './evidences.controller.js';
import { AuditLogsModule } from '../audit-logs/audit-logs.module.js';

@Module({
  imports: [AuditLogsModule],
  controllers: [EvidencesController],
  providers: [EvidencesService, LocalEvidenceStorageService],
  exports: [EvidencesService],
})
export class EvidencesModule {}
