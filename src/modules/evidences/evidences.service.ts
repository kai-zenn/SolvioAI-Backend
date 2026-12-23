import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ActorType, CaseStatus, CaseType, EvidenceType } from '@prisma/client';
import 'multer/index.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { LocalEvidenceStorageService } from './local-evidence-storage/local-evidence-storage.service.js';


const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function hasValidImageMagicBytes(mimeType: string, buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

@Injectable()
export class EvidencesService {
  private readonly maxBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: LocalEvidenceStorageService,
    private readonly auditLogsService: AuditLogsService,
    config: ConfigService,
  ) {
    this.maxBytes = config.get<number>('storage.maxBytes') || 10 * 1024 * 1024;
  }

  getRequiredEvidenceTypes(caseType: CaseType): EvidenceType[] {
    if (caseType === CaseType.DAMAGED_COMPONENT) {
      return [EvidenceType.DAMAGE_PHOTO];
    }
    return [];
  }

  computeEvidenceGate(caseType: CaseType, availableTypes: EvidenceType[]) {
    const requiredEvidence = this.getRequiredEvidenceTypes(caseType);
    const uniqueAvailable = Array.from(new Set(availableTypes));
    const missingEvidence = requiredEvidence.filter(
      (reqType) => !uniqueAvailable.includes(reqType),
    );
    const satisfied = missingEvidence.length === 0;

    const instructionForAgent = satisfied
      ? 'All required evidence is satisfied. Proceed with investigation.'
      : `Missing required evidence (${missingEvidence.join(', ')}). Request additional evidence from Customer Service and pause investigation.`;

    return {
      caseType,
      satisfied,
      requiredEvidence,
      availableEvidence: uniqueAvailable,
      missingEvidence,
      instructionForAgent,
    };
  }

  async evaluateEvidenceStatus(caseId: string) {
    const caseRecord = await this.prisma.case.findUnique({
      where: { id: caseId },
      include: {
        evidences: {
          select: { evidenceType: true },
        },
      },
    });

    if (!caseRecord) {
      throw AppException.notFound('Case not found');
    }

    const gate = this.computeEvidenceGate(
      caseRecord.caseType,
      caseRecord.evidences.map((e) => e.evidenceType),
    );

    return {
      ...gate,
      requestedEvidenceType: caseRecord.requestedEvidenceType ?? null,
    };
  }

  async listEvidences(caseId: string) {
    const caseExists = await this.prisma.case.findUnique({
      where: { id: caseId },
      select: { id: true },
    });
    if (!caseExists) {
      throw AppException.notFound('Case not found');
    }

    const evidences = await this.prisma.caseEvidence.findMany({
      where: { caseId },
      orderBy: { createdAt: 'asc' },
    });

    return evidences.map((ev) => ({
      id: ev.id,
      caseId: ev.caseId,
      evidenceType: ev.evidenceType,
      originalFileName: ev.originalFileName,
      mimeType: ev.mimeType,
      fileSizeBytes: ev.fileSizeBytes,
      uploadedAt: ev.createdAt.toISOString(),
    }));
  }

  async uploadEvidence(
    caseId: string,
    evidenceType: EvidenceType,
    file: Express.Multer.File | undefined,
    actorUserId: string,
  ) {
    if (!file || !file.buffer || file.size <= 0) {
      throw AppException.validation('Evidence image file is required');
    }

    if (file.size > this.maxBytes) {
      throw new AppException(
        ErrorCode.UPLOAD_TOO_LARGE,
        `File size exceeds maximum limit of ${this.maxBytes} bytes`,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }

    if (
      !ALLOWED_MIME_TYPES.has(file.mimetype) ||
      !hasValidImageMagicBytes(file.mimetype, file.buffer)
    ) {
      throw new AppException(
        ErrorCode.UNSUPPORTED_MEDIA,
        'Unsupported media type. Only valid JPEG, PNG, and WebP images are allowed',
        HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      );
    }

    const safeOriginalName =
      file.originalname.replace(/[^\w.\-() ]+/g, '_').slice(0, 200) ||
      'evidence.bin';

    const storageKey = await this.storage.save(
      caseId,
      file.mimetype,
      file.buffer,
    );

    try {
      const createdEvidence = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM "Case" WHERE id = ${caseId}::uuid FOR UPDATE
        `;

        const caseRecord = await tx.case.findUnique({
          where: { id: caseId },
          include: {
            evidences: {
              select: { evidenceType: true },
            },
          },
        });

        if (!caseRecord) {
          throw AppException.notFound('Case not found');
        }

        const ev = await tx.caseEvidence.create({
          data: {
            caseId,
            evidenceType,
            storageKey,
            originalFileName: safeOriginalName,
            mimeType: file.mimetype,
            fileSizeBytes: file.size,
            uploadedByUserId: actorUserId,
          },
        });

        await this.auditLogsService.record(
          {
            actorUserId,
            actorType: ActorType.USER,
            action: 'EVIDENCE_UPLOADED',
            entityType: 'CaseEvidence',
            entityId: ev.id,
            metadata: {
              caseId,
              evidenceType,
              mimeType: file.mimetype,
              fileSizeBytes: file.size,
            },
          },
          tx,
        );

        const allTypes = [
          ...caseRecord.evidences.map((existing) => existing.evidenceType),
          evidenceType,
        ];
        const gate = this.computeEvidenceGate(caseRecord.caseType, allTypes);

        if (
          gate.satisfied &&
          caseRecord.status === CaseStatus.WAITING_FOR_EVIDENCE
        ) {
          await tx.case.update({
            where: { id: caseId },
            data: {
              status: CaseStatus.OPEN,
              requestedEvidenceType: null,
              evidenceRequestNote: null,
            },
          });

          await this.auditLogsService.record(
            {
              actorUserId,
              actorType: ActorType.SYSTEM,
              action: 'CASE_REOPENED_AFTER_EVIDENCE',
              entityType: 'Case',
              entityId: caseId,
              metadata: {
                previousStatus: CaseStatus.WAITING_FOR_EVIDENCE,
                newStatus: CaseStatus.OPEN,
              },
            },
            tx,
          );
        }

        return ev;
      });

      return {
        id: createdEvidence.id,
        caseId: createdEvidence.caseId,
        evidenceType: createdEvidence.evidenceType,
        originalFileName: createdEvidence.originalFileName,
        mimeType: createdEvidence.mimeType,
        fileSizeBytes: createdEvidence.fileSizeBytes,
        uploadedAt: createdEvidence.createdAt.toISOString(),
      };
    } catch (err) {
      await this.storage.deleteQuietly(storageKey);
      throw err;
    }
  }

  async downloadEvidence(evidenceId: string) {
    const evidence = await this.prisma.caseEvidence.findUnique({
      where: { id: evidenceId },
    });

    if (!evidence) {
      throw AppException.notFound('Evidence not found');
    }

    const buffer = await this.storage.read(evidence.storageKey);

    return {
      buffer,
      mimeType: evidence.mimeType,
      originalFileName: evidence.originalFileName,
    };
  }
}
