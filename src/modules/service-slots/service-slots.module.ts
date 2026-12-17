import { Module } from '@nestjs/common';
import { ServiceSlotsService } from './service-slots.service.js';

@Module({
  providers: [ServiceSlotsService],
  exports: [ServiceSlotsService],
})
export class ServiceSlotsModule {}
