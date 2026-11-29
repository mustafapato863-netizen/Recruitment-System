import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { ApplicationsService } from './applications.service';
import {
  CreateApplicationDto,
  CreateApplicationNoteDto,
  RequestInformationDto,
  UpdateApplicationStageDto,
  UpdateApplicationDto,
  ApplicationQueryDto,
} from './applications.dto';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { TenantScopedGuard } from '../common/guards/tenant-scoped.guard';
import { AllowFileApprover, TenantResource } from '../common/decorators/tenant-resource.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireAnyPermissions, RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { AuditAction } from '../common/decorators/audit-action.decorator';
import type { AuthUser } from '@recruitflow/contracts';

@UseGuards(JwtAuthGuard)
@Controller('applications')
export class ApplicationsController {
  constructor(private readonly applicationsService: ApplicationsService) {}

  @Get()
  @RequirePermissions('APPLICATION_VIEW')
  listApplications(
    @CurrentUser() user: AuthUser,
    @Query() query: ApplicationQueryDto,
  ) {
    return this.applicationsService.listApplications(user.organizationId, query, user);
  }

  @Get(':id/workspace')
  @RequirePermissions('APPLICATION_VIEW')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'id' })
  getWorkspace(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.applicationsService.getWorkspace(user.organizationId, id, user);
  }

  @Get(':id')
  @RequireAnyPermissions('APPLICATION_VIEW', 'APPROVE_OFFERS', 'FINAL_HIRING_APPROVAL')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'id' })
  @AllowFileApprover()
  getApplication(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.applicationsService.getApplication(user.organizationId, id, user);
  }

  @Get(':id/history')
  @RequirePermissions('APPLICATION_VIEW')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'id' })
  getApplicationHistory(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.applicationsService.getApplicationHistory(user.organizationId, id, user);
  }

  @Get(':id/notes')
  @RequirePermissions('APPLICATION_VIEW')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'id' })
  listNotes(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.applicationsService.listNotes(user.organizationId, id, user);
  }

  @Post(':id/notes')
  @RequirePermissions('CANDIDATE_EDIT')
  @AuditAction('APPLICATION_NOTE_CREATE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'id' })
  createNote(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateApplicationNoteDto,
  ) {
    return this.applicationsService.createNote(
      user.organizationId,
      id,
      user.userId,
      body.content,
      user,
    );
  }

  @Post()
  @RequirePermissions('APPLICATION_CREATE')
  @AuditAction('APPLICATION_CREATE')
  createApplication(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateApplicationDto,
  ) {
    return this.applicationsService.createApplication(user.organizationId, body, user);
  }

  @Patch(':id/stage')
  @RequirePermissions('APPLICATION_MOVE_STAGE')
  @AuditAction('APPLICATION_MOVE_STAGE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'id' })
  updateStage(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateApplicationStageDto,
  ) {
    return this.applicationsService.updateStage(
      user.organizationId,
      id,
      user.userId,
      body,
      user,
    );
  }

  @Post(':id/request-information')
  @RequirePermissions('CANDIDATE_EDIT')
  @AuditAction('APPLICATION_REQUEST_INFO')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'id' })
  requestInformation(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RequestInformationDto,
  ) {
    return this.applicationsService.requestInformation(
      user.organizationId,
      id,
      user.userId,
      body,
      user,
    );
  }

  @Patch(':id')
  @RequirePermissions('CANDIDATE_EDIT')
  @AuditAction('APPLICATION_UPDATE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'id' })
  updateApplication(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateApplicationDto,
  ) {
    return this.applicationsService.updateApplication(
      user.organizationId,
      id,
      user.userId,
      body,
      user,
    );
  }
}

