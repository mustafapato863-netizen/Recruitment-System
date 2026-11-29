import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module';
import { DatabaseModule } from '../database/database.module';
import { AccessControlModule } from '../access-control/access-control.module';
import { ReportsModule } from '../reports/reports.module';
import { RecruitmentReportingAssistant } from './recruitment-reporting-assistant.service';
import { AssistantController } from './assistant.controller';
import { AssistantLlmProvider } from './assistant-llm.provider';
import { AssistantService } from './assistant.service';
import { KnowledgeIndexService } from './knowledge-index.service';

@Module({
  imports: [DatabaseModule, CommonModule, AccessControlModule, ReportsModule],
  controllers: [AssistantController],
  providers: [KnowledgeIndexService, AssistantLlmProvider, AssistantService, RecruitmentReportingAssistant],
  exports: [AssistantService, KnowledgeIndexService],
})
export class AssistantModule {}
