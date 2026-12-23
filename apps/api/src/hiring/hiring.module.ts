import { Module } from '@nestjs/common';
import { HiringController } from './hiring.controller';
import { HiringService } from './hiring.service';
import { HiringCaseProvisioner } from './hiring-case-provisioner';
import { DatabaseModule } from '../database/database.module';
import { AuditModule } from '../audit/audit.module';
import { AccessControlModule } from '../access-control/access-control.module';
import { ApplicationsModule } from '../applications/applications.module';

@Module({
  imports: [DatabaseModule, AuditModule, AccessControlModule, ApplicationsModule],
  controllers: [HiringController],
  providers: [HiringService, HiringCaseProvisioner],
  exports: [HiringService, HiringCaseProvisioner],
})
export class HiringModule {}
