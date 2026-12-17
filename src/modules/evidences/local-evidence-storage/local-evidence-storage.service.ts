import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AppException } from '../../../common/errors/app.exception.js';


const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

@Injectable()
export class LocalEvidenceStorageService {
  private readonly baseDir: string;

  constructor(config: ConfigService) {
    const configuredPath =
      config.get<string>('storage.path') || './storage/evidence';
    this.baseDir = path.resolve(process.cwd(), configuredPath);
  }

  private resolveSafePath(storageKey: string): string {
    const targetPath = path.resolve(this.baseDir, storageKey);
    if (
      !targetPath.startsWith(this.baseDir + path.sep) &&
      targetPath !== this.baseDir
    ) {
      throw AppException.notFound('Evidence file not found');
    }
    return targetPath;
  }

  async save(
    caseId: string,
    mimeType: string,
    buffer: Buffer,
  ): Promise<string> {
    const ext = MIME_TO_EXT[mimeType] || '.bin';
    const storageKey = `${caseId}/${randomUUID()}${ext}`;
    const fullPath = this.resolveSafePath(storageKey);

    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, buffer);
    return storageKey;
  }

  async read(storageKey: string): Promise<Buffer> {
    const fullPath = this.resolveSafePath(storageKey);
    try {
      return await fs.readFile(fullPath);
    } catch {
      throw AppException.notFound('Evidence file not found in storage');
    }
  }

  async deleteQuietly(storageKey: string): Promise<void> {
    try {
      const fullPath = this.resolveSafePath(storageKey);
      await fs.unlink(fullPath);
    } catch {
      // Ignore cleanup errors
    }
  }
}
