import { Module } from '@nestjs/common';
import { AccessControlModule } from '../access-control/access-control.module';
import { DatabaseModule } from '../database/database.module';
import { CommonModule } from '../common/common.module';
import { MatchingController } from './matching.controller';
import { MatchingService } from './matching.service';
import { AtsScoringService } from './ats-scoring.service';
import { ContactKeysBootstrap } from './contact-keys.bootstrap';

@Module({
  imports: [DatabaseModule, CommonModule, AccessControlModule],
  controllers: [MatchingController],
  providers: [MatchingService, AtsScoringService, ContactKeysBootstrap],
  exports: [MatchingService, AtsScoringService],
})
export class MatchingModule {}
