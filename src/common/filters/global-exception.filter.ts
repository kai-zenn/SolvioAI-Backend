import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { AppException } from '../errors/app.exception.js';
import { ErrorCode } from '../errors/error-codes.js';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest();
    const res = ctx.getResponse();
    const requestId: string = req.requestId || randomUUID();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = ErrorCode.INTERNAL_ERROR;
    let message = 'Unexpected server error';
    let details: Record<string, unknown>[] | undefined;

    if (exception instanceof AppException) {
      status = exception.getStatus();
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof ThrottlerException) {
      status = HttpStatus.TOO_MANY_REQUESTS;
      code = ErrorCode.RATE_LIMITED;
      message = 'Too many requests';
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse() as Record<string, any>;
      if (status === HttpStatus.BAD_REQUEST) {
        code = ErrorCode.VALIDATION_ERROR;
        message = 'Request validation failed';
        if (Array.isArray(response?.message)) {
          details = response.message.map((m: string) => ({ message: m }));
        }
      } else if (status === HttpStatus.UNAUTHORIZED) {
        code = ErrorCode.UNAUTHENTICATED;
        message = response?.message || 'Unauthenticated';
      } else if (status === HttpStatus.FORBIDDEN) {
        code = ErrorCode.FORBIDDEN_ROLE;
        message = response?.message || 'Forbidden';
      } else if (status === HttpStatus.NOT_FOUND) {
        code = ErrorCode.NOT_FOUND;
        message = response?.message || 'Not found';
      } else {
        message = response?.message || exception.message;
      }
    } else {
      this.logger.error(
        `Unhandled error [${requestId}]`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    res.status(status).json({
      error: {
        code,
        message,
        ...(details ? { details } : {}),
        requestId,
      },
    });
  }
}
