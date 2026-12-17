import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator.js';
import { AgentServiceKeyGuard } from '../../common/guards/agent-service-key.guard.js';
import { EvidencesService } from '../evidences/evidences.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { ServiceSlotsService } from '../service-slots/service-slots.service.js';
import { WarrantyService } from '../warranty/warranty.service.js';
import { EvidenceRequestCreateDto } from './dto/evidence-request-create.dto.js';
import { InventorySearchDto } from './dto/inventory-search.dto.js';
import { ServiceSlotSearchDto } from './dto/service-slot-search.dto.js';
import { WarrantyEvaluateDto } from './dto/warranty-evaluate.dto.js';
import { InternalAgentToolsService } from './internal-agent-tools.service.js';

@Public()
@UseGuards(AgentServiceKeyGuard)
@Controller('internal/v1/agent-tools')
export class InternalAgentToolsController {
  constructor(
    private readonly toolsService: InternalAgentToolsService,
    private readonly evidencesService: EvidencesService,
    private readonly warrantyService: WarrantyService,
    private readonly inventoryService: InventoryService,
    private readonly serviceSlotsService: ServiceSlotsService,
  ) {}

  @Get('cases/:caseId/context')
  async getCaseContext(@Param('caseId', new ParseUUIDPipe()) caseId: string) {
    return this.toolsService.getCaseContext(caseId);
  }

  @Get('cases/:caseId/evidence-status')
  async getEvidenceStatus(
    @Param('caseId', new ParseUUIDPipe()) caseId: string,
  ) {
    return this.evidencesService.evaluateEvidenceStatus(caseId);
  }

  @Post('warranty/evaluate')
  @HttpCode(HttpStatus.OK)
  async evaluateWarranty(@Body() dto: WarrantyEvaluateDto) {
    return this.warrantyService.evaluateForCase(dto.caseId);
  }

  @Post('inventory/search')
  @HttpCode(HttpStatus.OK)
  async searchInventory(@Body() dto: InventorySearchDto) {
    return this.inventoryService.searchStock({
      caseId: dto.caseId,
      componentId: dto.componentId,
      quantity: dto.quantity,
      preferredWarehouseId: dto.preferredWarehouseId,
      includeAlternatives: dto.includeAlternatives,
    });
  }

  @Post('service-slots/search')
  @HttpCode(HttpStatus.OK)
  async searchServiceSlots(@Body() dto: ServiceSlotSearchDto) {
    return this.serviceSlotsService.searchSlots({
      caseId: dto.caseId,
      serviceAreaCode: dto.serviceAreaCode,
      fromDate: dto.fromDate,
      toDate: dto.toDate,
      skillCode: dto.skillCode,
    });
  }

  @Post('cases/:caseId/evidence-requests')
  @HttpCode(HttpStatus.OK)
  async requestAdditionalEvidence(
    @Param('caseId', new ParseUUIDPipe()) caseId: string,
    @Body() dto: EvidenceRequestCreateDto,
  ) {
    return this.toolsService.requestAdditionalEvidence(caseId, dto);
  }
}
