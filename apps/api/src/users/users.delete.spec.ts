import { describe, it, expect, vi, type Mock } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { UsersService, evaluateDeleteEligibility } from './users.service';
import type { PrismaService } from '../database/prisma.service';
import type { RolesService } from '../roles/roles.service';
import type { UserPermissionsService } from '../common/user-permissions.service';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const TARGET_ID = '33333333-3333-4333-8333-333333333333';

function makeInvitedUser(overrides: Record<string, unknown> = {}) {
  return {
    id: TARGET_ID,
    organizationId: ORG_ID,
    status: 'Invited',
    managerId: null,
    branchId: null,
    passwordHash: null,
    emailVerifiedAt: null,
    invitationAcceptedAt: null,
    lastLoginAt: null,
    passwordChangedAt: null,
    tokenVersion: 0,
    ...overrides,
  };
}

function makeDbMock(overrides: Record<string, unknown> = {}) {
  const zero = () => vi.fn().mockResolvedValue(0);
  const db: Record<string, unknown> = {
    user: {
      findFirst: vi.fn().mockResolvedValue(makeInvitedUser()),
      count: zero(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    userRole: {
      count: zero(),
    },
    authToken: {
      count: zero(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    userSession: {
      count: zero(),
    },
    auditLog: {
      count: zero(),
      create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
    },
    vacancyRequest: { count: zero() },
    vacancyStatusHistory: { count: zero() },
    vacancyRequestApproval: { count: zero() },
    vacancyAssignment: { count: zero() },
    vacancy: { count: zero() },
    application: { count: zero() },
    applicationStatusHistory: { count: zero() },
    candidateDocument: { count: zero() },
    vacancyDocument: { count: zero() },
    screeningLog: { count: zero() },
    screeningDraft: { count: zero() },
    applicationNote: { count: zero() },
    interviewAttendee: { count: zero() },
    interviewScorecard: { count: zero() },
    offerApproval: { count: zero() },
    hiringCase: { count: zero() },
    complianceRequirement: { count: zero() },
    hiringCaseApproval: { count: zero() },
    candidateImportJob: { count: zero() },
    notification: { count: zero() },
    task: { count: zero() },
    candidate: { count: zero() },
    recruiterTarget: { count: zero() },
    employeeActivityTarget: { count: zero() },
    employeeActivityTargetRevision: { count: zero() },
    offerVersionDecision: { count: zero() },
    fileReassignment: { count: zero() },
    joiningCheck: { count: zero() },
    candidateSkillEvidence: { count: zero() },
    offerSendEvent: { count: zero() },
    joiningPostponement: { count: zero() },
    candidateOutreach: { count: zero() },
    dueDateReminder: { count: zero() },
    offerVersion: { count: zero() },
    gradeBand: { count: zero() },
    $queryRaw: vi.fn().mockResolvedValue([makeInvitedUser()]),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
    ...overrides,
  };
  return db;
}

function makeService(db: Record<string, unknown>) {
  return new UsersService(
    db as unknown as PrismaService,
    {} as RolesService,
    {} as UserPermissionsService,
  );
}

describe('ADM-07 UsersService delete eligibility & deleteUser', () => {
  it('archives an unused Invited account by revoking pending invitation token, preserving role grants, and writing USER_INVITE_ARCHIVE audit', async () => {
    const db = makeDbMock();
    const service = makeService(db);

    const eligibility = await service.getDeleteEligibility(ORG_ID, ACTOR_ID, TARGET_ID);
    expect(eligibility).toEqual({ eligible: true, reasonCode: null, reason: null });

    const result = await service.deleteUser(ORG_ID, ACTOR_ID, TARGET_ID, { confirmUserId: TARGET_ID });
    expect(result).toEqual({ archived: true, deleted: false, id: TARGET_ID, status: 'Archived' });

    expect((db.$queryRaw as Mock)).toHaveBeenCalled();
    expect((db.authToken as { updateMany: Mock }).updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: ORG_ID,
        userId: TARGET_ID,
        type: 'Invitation',
        consumedAt: null,
      },
      data: {
        consumedAt: expect.any(Date),
      },
    });
    expect((db.user as { updateMany: Mock }).updateMany).toHaveBeenCalledWith({
      where: {
        id: TARGET_ID,
        organizationId: ORG_ID,
        status: 'Invited',
        managerId: null,
        branchId: null,
        passwordHash: null,
        emailVerifiedAt: null,
        invitationAcceptedAt: null,
        lastLoginAt: null,
        passwordChangedAt: null,
        tokenVersion: 0,
      },
      data: {
        status: 'Archived',
        tokenVersion: { increment: 1 },
      },
    });
    expect((db.auditLog as { create: Mock }).create).toHaveBeenCalledWith({
      data: {
        organizationId: ORG_ID,
        actorUserId: ACTOR_ID,
        action: 'USER_INVITE_ARCHIVE',
        entityType: 'User',
        entityId: TARGET_ID,
        result: 'SUCCESS',
      },
    });
  });

  it('rejects confirmation ID mismatch before starting a transaction', async () => {
    const db = makeDbMock();
    const service = makeService(db);

    await expect(
      service.deleteUser(ORG_ID, ACTOR_ID, TARGET_ID, { confirmUserId: ACTOR_ID }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when target user is not in the actor tenant', async () => {
    const db = makeDbMock();
    (db.user as { findFirst: Mock }).findFirst.mockResolvedValue(null);
    (db.$queryRaw as Mock).mockResolvedValue([]);
    const service = makeService(db);

    await expect(service.getDeleteEligibility(ORG_ID, ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.deleteUser(ORG_ID, ACTOR_ID, TARGET_ID, { confirmUserId: TARGET_ID }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('blocks self-deletion', async () => {
    const db = makeDbMock();
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      TARGET_ID,
      TARGET_ID,
      makeInvitedUser(),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('CANNOT_DELETE_SELF');
  });

  it('blocks administrator-role targets', async () => {
    const db = makeDbMock();
    (db.userRole as { count: Mock }).count.mockResolvedValue(1);
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      ACTOR_ID,
      TARGET_ID,
      makeInvitedUser(),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('CANNOT_DELETE_ADMIN');
  });

  it('blocks non-Invited accounts', async () => {
    const db = makeDbMock();
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      ACTOR_ID,
      TARGET_ID,
      makeInvitedUser({ status: 'Active' }),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('USER_NOT_INVITED');
  });

  it.each([
    ['passwordHash', { passwordHash: 'hash' }],
    ['emailVerifiedAt', { emailVerifiedAt: new Date() }],
    ['invitationAcceptedAt', { invitationAcceptedAt: new Date() }],
    ['lastLoginAt', { lastLoginAt: new Date() }],
    ['passwordChangedAt', { passwordChangedAt: new Date() }],
    ['tokenVersion', { tokenVersion: 1 }],
  ])('blocks invited account with %s history', async (_field, override) => {
    const db = makeDbMock();
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      ACTOR_ID,
      TARGET_ID,
      makeInvitedUser(override),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('USER_ALREADY_ACTIVATED');
  });

  it('blocks when consumed or non-Invitation auth tokens exist', async () => {
    const db = makeDbMock();
    (db.authToken as { count: Mock }).count.mockResolvedValue(1);
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      ACTOR_ID,
      TARGET_ID,
      makeInvitedUser(),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('USER_HAS_AUTH_HISTORY');
  });

  it('blocks when user sessions exist', async () => {
    const db = makeDbMock();
    (db.userSession as { count: Mock }).count.mockResolvedValue(1);
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      ACTOR_ID,
      TARGET_ID,
      makeInvitedUser(),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('USER_HAS_AUTH_HISTORY');
  });

  it.each([
    ['managerId', { managerId: ACTOR_ID }],
    ['branchId', { branchId: '44444444-4444-4444-8444-444444444444' }],
  ])('blocks invited account with outbound %s business link', async (_field, override) => {
    const db = makeDbMock();
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      ACTOR_ID,
      TARGET_ID,
      makeInvitedUser(override),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('USER_HAS_LINKED_RECORDS');
  });

  it('blocks when any linked FK relation exists (e.g. SetNull, Cascade, or manager reporting)', async () => {
    const db = makeDbMock();
    (db.user as { count: Mock }).count.mockResolvedValue(1);
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      ACTOR_ID,
      TARGET_ID,
      makeInvitedUser(),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('USER_HAS_LINKED_RECORDS');
  });

  it('blocks when non-FK historical audit activity exists while excluding USER_INVITE', async () => {
    const db = makeDbMock();
    (db.auditLog as { count: Mock }).count.mockResolvedValue(1);
    const result = await evaluateDeleteEligibility(
      db as unknown as PrismaService,
      ORG_ID,
      ACTOR_ID,
      TARGET_ID,
      makeInvitedUser(),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('USER_HAS_HISTORY');
    expect((db.auditLog as { count: Mock }).count).toHaveBeenCalledWith({
      where: {
        OR: [
          { actorUserId: TARGET_ID },
          {
            entityType: 'User',
            entityId: TARGET_ID,
            action: { not: 'USER_INVITE' },
          },
        ],
      },
    });
  });

  it('fails closed with ConflictException on concurrent state change before archive updateMany', async () => {
    const db = makeDbMock();
    (db.user as { updateMany: Mock }).updateMany.mockResolvedValue({ count: 0 });
    const service = makeService(db);

    await expect(
      service.deleteUser(ORG_ID, ACTOR_ID, TARGET_ID, { confirmUserId: TARGET_ID }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect((db.auditLog as { create: Mock }).create).not.toHaveBeenCalled();
  });

  it('translates Prisma conflict errors (P2003) into ConflictException', async () => {
    const db = makeDbMock();
    (db.user as { updateMany: Mock }).updateMany.mockRejectedValue({ code: 'P2003' });
    const service = makeService(db);

    await expect(
      service.deleteUser(ORG_ID, ACTOR_ID, TARGET_ID, { confirmUserId: TARGET_ID }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect((db.auditLog as { create: Mock }).create).not.toHaveBeenCalled();
  });

  it('propagates auditLog.create failures so the transaction rolls back', async () => {
    const db = makeDbMock();
    (db.auditLog as { create: Mock }).create.mockRejectedValue(new Error('audit write failed'));
    const service = makeService(db);

    await expect(
      service.deleteUser(ORG_ID, ACTOR_ID, TARGET_ID, { confirmUserId: TARGET_ID }),
    ).rejects.toThrow('audit write failed');
  });
});
