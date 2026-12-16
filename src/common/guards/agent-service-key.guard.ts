import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import { AppException } from '../errors/app.exception.js';
import { ErrorCode } from '../errors/error-codes.js';

@Injectable()
export class AgentServiceKeyGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const provided = req.headers['x-agent-service-key'];
    const expected = this.config.get<string>('agent.agentToCoreSecret') || '';

    if (typeof provided !== 'string' || !expected) {
      throw new AppException(
        ErrorCode.INVALID_SERVICE_KEY,
        'Invalid service key',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AppException(
        ErrorCode.INVALID_SERVICE_KEY,
        'Invalid service key',
        HttpStatus.UNAUTHORIZED,
      );
    }
    return true;
  }
}
