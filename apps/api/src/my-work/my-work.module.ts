import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { ApplicationsModule } from '../applications/applications.module';
import { MyWorkController } from './my-work.controller';
import { MyWorkService } from './my-work.service';

@Module({
  imports: [DatabaseModule, ApplicationsModule],
  controllers: [MyWorkController],
  providers: [MyWorkService],
})
export class MyWorkModule {}
