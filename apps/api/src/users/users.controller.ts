import { Controller, Get, Post, Patch, Delete, Body, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { UsersService } from './users.service';
import { CreateUserDto, UpdateUserDto, CreateInvitationDto, AdminChangeUserPasswordDto, DeleteUserDto } from './users.dto';
import { AuthService } from '../auth/auth.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { TenantScopedGuard } from '../common/guards/tenant-scoped.guard';
import { TenantResource } from '../common/decorators/tenant-resource.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions, RequireAdmin } from '../common/decorators/require-permissions.decorator';
import { AuditAction } from '../common/decorators/audit-action.decorator';
import type { AuthUser } from '@recruitflow/contracts';

@UseGuards(JwtAuthGuard)
@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly authService: AuthService,
  ) {}

  @Get('interviewers')
  @RequirePermissions('VACANCY_VIEW')
  listInterviewers(@CurrentUser() user: AuthUser) {
    return this.usersService.list(user.organizationId);
  }

  @Get()
  @RequirePermissions('USERS_VIEW')
  list(@CurrentUser() user: AuthUser, @Query('directory') directory?: string) {
    return this.usersService.list(user.organizationId, directory === '1');
  }

  /** B2-16: any signed-in user gets HIS OWN reports (the list is the caller's reporting tree only), so a Hiring Manager's Team work and requisition picker work. */
  @Get('assignable')
  listAssignable(@CurrentUser() user: AuthUser) {
    return this.usersService.listAssignable(user.organizationId, user.userId);
  }

  @Get(':id')
  @RequirePermissions('USERS_VIEW')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  getById(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.getById(user.organizationId, id);
  }

  @Post()
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @AuditAction('USER_CREATE')
  create(@CurrentUser() user: AuthUser, @Body() body: CreateUserDto) {
    return this.usersService.create(user.organizationId, body);
  }

  @Post('invitations')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @AuditAction('USER_INVITE')
  createInvitation(@CurrentUser() user: AuthUser, @Body() body: CreateInvitationDto) {
    return this.authService.createInvitation(
      user.organizationId,
      body.email,
      body.displayName,
      body.roleIds,
    );
  }

  @Patch(':id')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @AuditAction('USER_UPDATE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateUserDto) {
    return this.usersService.update(user.organizationId, id, body);
  }

  /**
   * Admin-set password. No route conflict with POST 'invitations' or
   * PATCH/DELETE ':id': this is the only two-segment POST under ':id'.
   */
  @Post(':id/password')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @AuditAction('USER_PASSWORD_CHANGE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  adminChangePassword(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminChangeUserPasswordDto,
  ) {
    return this.usersService.adminChangePassword(user.organizationId, id, body);
  }

  @Post(':id/roles/:roleId')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @AuditAction('USER_ASSIGN_ROLE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  assignRole(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
  ) {
    return this.usersService.assignRole(user.organizationId, id, roleId);
  }

  @Delete(':id/roles/:roleId')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @AuditAction('USER_REMOVE_ROLE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  removeRole(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
  ) {
    return this.usersService.removeRole(user.organizationId, id, roleId);
  }

  /** ADM-08: list active tracked sessions for a user in the caller's organization. */
  @Get(':id/sessions')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  listSessions(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.authService.listUserSessions(user.organizationId, id);
  }

  /** ADM-08: revoke a single tracked session (idempotent on already-revoked sessions). */
  @Delete(':id/sessions/:sessionId')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  revokeSession(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.authService.revokeUserSession(user.organizationId, user.userId, id, sessionId);
  }

  /** ADM-08: revoke all active tracked sessions and increment tokenVersion (invalidating legacy cookies). */
  @Delete(':id/sessions')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  revokeAllSessions(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.authService.revokeAllUserSessions(user.organizationId, user.userId, id);
  }

  /** ADM-07: read-only eligibility check using the exact same rules as DELETE /users/:id. */
  @Get(':id/delete-eligibility')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  getDeleteEligibility(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.getDeleteEligibility(user.organizationId, user.userId, id);
  }

  /**
   * ADM-07 (Option A): archive an explicitly confirmed unused Invited account
   * and revoke its pending invitation link without hard-deleting any row.
   * Success audit (USER_INVITE_ARCHIVE) is written inside the transaction so
   * archival and its audit record commit or roll back together.
   */
  @Delete(':id')
  @RequireAdmin()
  @RequirePermissions('USERS_MANAGE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'user', param: 'id' })
  deleteUser(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DeleteUserDto,
  ) {
    return this.usersService.deleteUser(user.organizationId, user.userId, id, body);
  }
}
