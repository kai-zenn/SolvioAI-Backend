import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { UserRole } from '@prisma/client';
import type { Response } from 'express';
import 'multer/index.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { UploadEvidenceDto } from './dto/upload-evidence.dto.js';
import { EvidencesService } from './evidences.service.js';

@Controller('api/v1')
@Roles(UserRole.CUSTOMER_SERVICE, UserRole.SUPERVISOR)
export class EvidencesController {
  constructor(private readonly evidencesService: EvidencesService) {}

  @Get('cases/:caseId/evidences')
  async listEvidences(@Param('caseId', new ParseUUIDPipe()) caseId: string) {
    return this.evidencesService.listEvidences(caseId);
  }

  @Post('cases/:caseId/evidences')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        files: 1,
        fileSize: 25 * 1024 * 1024, // Hard cap Multer; batas persis dicek via MAX_EVIDENCE_SIZE_BYTES (413 UPLOAD_TOO_LARGE)
      },
    }),
  )
  async uploadEvidence(
    @Param('caseId', new ParseUUIDPipe()) caseId: string,
    @Body() dto: UploadEvidenceDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    return this.evidencesService.uploadEvidence(
      caseId,
      dto.evidenceType,
      file,
      user.id,
    );
  }

  @Get('evidences/:evidenceId')
  async downloadEvidence(
    @Param('evidenceId', new ParseUUIDPipe()) evidenceId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const fileData = await this.evidencesService.downloadEvidence(evidenceId);
    const safeHeaderFilename = fileData.originalFileName.replace(/"/g, '');

    res.setHeader('Content-Type', fileData.mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${safeHeaderFilename}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');

    return new StreamableFile(fileData.buffer);
  }
}
