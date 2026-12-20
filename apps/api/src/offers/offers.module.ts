import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { OffersService } from './offers.service';
import { OffersController } from './offers.controller';
import { DatabaseModule } from '../database/database.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CommonModule } from '../common/common.module';
import { AccessControlModule } from '../access-control/access-control.module';
import { HiringModule } from '../hiring/hiring.module';
import { ApplicationsModule } from '../applications/applications.module';

@Module({
  imports: [DatabaseModule, NotificationsModule, CommonModule, AccessControlModule, EmailModule, HiringModule, ApplicationsModule],
  controllers: [OffersController],
  providers: [OffersService],
  exports: [OffersService],
})
export class OffersModule {}
