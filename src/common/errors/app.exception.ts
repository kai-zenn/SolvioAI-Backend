import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-codes.js';

export class AppException extends HttpException {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    status: HttpStatus,
    public readonly details?: Record<string, unknown>[],
  ) {
    super({ code, message, details }, status);
  }

  static validation(
    message = 'Request validation failed',
    details?: Record<string, unknown>[],
  ) {
    return new AppException(
      ErrorCode.VALIDATION_ERROR,
      message,
      HttpStatus.BAD_REQUEST,
      details,
    );
  }

  static unauthenticated(message = 'Authentication required') {
    return new AppException(
      ErrorCode.UNAUTHENTICATED,
      message,
      HttpStatus.UNAUTHORIZED,
    );
  }

  static forbiddenRole(message = 'Insufficient role permissions') {
    return new AppException(
      ErrorCode.FORBIDDEN_ROLE,
      message,
      HttpStatus.FORBIDDEN,
    );
  }

  static notFound(message = 'Resource not found') {
    return new AppException(ErrorCode.NOT_FOUND, message, HttpStatus.NOT_FOUND);
  }

  static conflict(code: ErrorCode, message: string) {
    return new AppException(code, message, HttpStatus.CONFLICT);
  }

  static businessRule(
    code: ErrorCode,
    message: string,
    details?: Record<string, unknown>[],
  ) {
    return new AppException(
      code,
      message,
      HttpStatus.UNPROCESSABLE_ENTITY,
      details,
    );
  }
}
