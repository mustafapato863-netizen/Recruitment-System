import { DECLINED_OFFER_REASON, assertStageGate } from '../applications/application-gates';
import { CLOSED_APPLICATION_STAGES } from '../vacancy-core/vacancy-lifecycle';
import { lockVacancyLifecycleByApplication } from '../vacancy-core/vacancy-lifecycle-lock.helper';
import { pipelineSteps } from '../pipeline-settings/pipeline-steps';
import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException, Inject, Optional } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { EmailOutboxService } from '../email/email-outbox.service';
import { UserPermissionsService } from '../common/user-permissions.service';
import { approvalVacancySelect, auditBudgetApproval, validateOfferBasePay } from '../manager-decision/offer-decision.service';
import { PrismaService } from '../database/prisma.service';
import { HiringCaseProvisioner } from '../hiring/hiring-case-provisioner';
import { WorkflowReadinessService } from '../applications/workflow-readiness.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type {
  CreateOfferDto,
  CreateOfferRevisionDto,
  OfferDecisionDto,
  SubmitOfferDto,
  UpdateOfferStatusDto,
} from './offers.dto';
import type { AuthUser, OfferApprovalInboxItem, WorkflowReadinessSummary } from '@recruitflow/contracts';
import {
  calculateOfferCompensationSummary,
  normalizeCompensationCurrency,
  normalizeCompensationFrequency,
  normalizeCompensationType,
} from '@recruitflow/validation';
import type { Prisma } from '@recruitflow/database';
// Runtime service imports must remain value imports for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { NotificationsService } from '../notifications/notifications.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
// Runtime service import must remain a value import for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PAY_VIEW_PERMISSION } from '../common/access/pay-visibility';
import { reportingLineUserIds } from '../common/access/file-access';
import { userHoldsAnyPermission } from '../common/user-permissions.service';
import { AccessControlService } from '../access-control/access-control.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */

/** Canonical seeded permission and the legacy alias both authorize an offer decision. */
export const OFFER_APPROVE_PERM_CODES = ['APPROVE_OFFERS', 'OFFER_APPROVE'] as const;
/** Roles that may act on a pending OFFER_APPROVER step, plus the step's own role. */
export const OFFER_APPROVER_ROLES = ['OFFER_APPROVER', 'HIRING_MANAGER', 'HR_MANAGER', 'TALENT_MANAGER', 'ADMINISTRATOR'] as const;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanUuidParam(value?: string | null): string | null | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return undefined;
  return UUID_REGEX.test(trimmed) ? trimmed : null;
}

/**
 * B7: offer pay (base, package, component amounts) needs OFFER_PAY_VIEW. Fields are
 * OMITTED (absent), never null, without it. Current/expected salary is a separate rule
 * (VIEW_CURRENT_SALARY, canSeeCurrentSalary in common/access/pay-visibility.ts).
 */
type CompensationDisclosure = { viewOfferPay: boolean };

type OfferVersionRecord = {
  id: string;
  offerId: string;
  versionNumber: number;
  lockVersion?: number;
  submittedById?: string | null;
  monthlyPackage: Prisma.Decimal | null;
  annualFixed: Prisma.Decimal | null;
  contractType: string | null;
  probationPeriod: string | null;
  offerExpiry: Date | null;
  proposedJoiningDate: Date | null;
  workLocation: string | null;
  workingSchedule: string | null;
  approvalStatus: string;
  status: string;
  sentChannel?: string | null;
  sentTemplateId?: string | null;
  sentAt?: Date | null;
  declineReason?: string | null;
  sendEvents?: Array<{
    id: string;
    channel: string;
    templateId: string | null;
    proposedJoiningDate: Date | null;
    sentById: string | null;
    sentAt: Date;
  }>;
  createdAt: Date;
  updatedAt?: Date;
  components?: Array<{
    id: string;
    type: string;
    name: string;
    amount: Prisma.Decimal | null;
    currency: string | null;
    frequency: string | null;
    isTaxable: boolean;
  }>;
  approvals?: Array<{
    id: string;
    offerVersionId: string;
    approverUserId: string | null;
    approver?: { id?: string; displayName: string } | null;
    roleCode: string;
    status: string;
    comment: string | null;
    decidedAt: Date | null;
    createdAt: Date;
  }>;
  decisions?: Array<{
    id: string;
    decision: string;
    fromStatus: string;
    toStatus: string;
    reason: string | null;
    decidedById: string;
    decidedBy?: { id: string; displayName: string } | null;
    createdAt: Date;
  }>;
};

type OfferRecord = {
  id: string;
  organizationId: string;
  applicationId: string;
  offerCode: string;
  status: string;
  currentVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
  application?: {
    vacancyId?: string;
    primaryRecruiterId?: string | null;
    primaryRecruiter?: {
      id: string;
      displayName: string;
      manager?: { id: string; displayName: string } | null;
    } | null;
    candidate?: { firstName: string; lastName: string } | null;
    vacancy?: {
      id: string;
      branchId?: string;
      location?: string | null;
      vacancyRequest?: { grade?: { id: string; name: string } | null } | null;
      branch?: { name: string } | null;
      position?: { title: string } | null;
    } | null;
  } | null;
  versions?: OfferVersionRecord[];
};

export const OFFER_SEND_CHANNELS = ['email', 'whatsapp'] as const;
export type OfferSendChannel = (typeof OFFER_SEND_CHANNELS)[number];

@Injectable()
export class OffersService {
  constructor(
    private prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly accessControl: AccessControlService,
    @Optional() private readonly outbox?: EmailOutboxService,
    @Optional() private readonly userPermissions?: UserPermissionsService,
    @Optional() private readonly hiringCaseProvisioner?: HiringCaseProvisioner,
    @Optional() @Inject(WorkflowReadinessService) private readonly readiness?: WorkflowReadinessService,
  ) {}

  private async readinessByApplicationId(
    organizationId: string,
    applicationIds: string[],
  ): Promise<Map<string, WorkflowReadinessSummary>> {
    if (!this.readiness || applicationIds.length === 0 || typeof this.readiness.computeBatchForApplications !== 'function') {
      return new Map();
    }
    return this.readiness.computeBatchForApplications(organizationId, applicationIds);
  }

  private assertOptimisticLock(
    version: { versionNumber?: number; lockVersion?: number; updatedAt?: Date | undefined },
    expected?: { expectedLockVersion?: number; expectedUpdatedAt?: string },
  ): void {
    if (!expected) return;
    if (
      expected.expectedLockVersion !== undefined &&
      typeof version.lockVersion === 'number' &&
      version.lockVersion !== expected.expectedLockVersion
    ) {
      throw new ConflictException({
        code: 'OFFER_LOCK_CONFLICT',
        message: 'This offer version changed while you were reviewing it. Reload and try again.',
        details: {
          currentLockVersion: version.lockVersion,
          expectedVersion: expected.expectedLockVersion,
        },
      });
    }
    if (expected.expectedUpdatedAt !== undefined) {
      const expectedDate = new Date(expected.expectedUpdatedAt);
      if (Number.isNaN(expectedDate.getTime())) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          field: 'expectedUpdatedAt',
          fields: { expectedUpdatedAt: ['expectedUpdatedAt must be a valid timestamp.'] },
          message: 'expectedUpdatedAt must be a valid timestamp.',
        });
      }
      if (version.updatedAt && expectedDate.getTime() !== new Date(version.updatedAt).getTime()) {
        throw new ConflictException({
          code: 'OFFER_VERSION_CONFLICT',
          message: 'This offer version changed while you were reviewing it. Reload and try again.',
          details: {
            ...(version.versionNumber !== undefined ? { currentVersion: version.versionNumber } : {}),
            ...(typeof version.lockVersion === 'number' ? { currentLockVersion: version.lockVersion } : {}),
          },
        });
      }
    }
  }

  private applicationVisibility(user: AuthUser) {
    return this.accessControl.getApplicationVisibilityWhere(user);
  }

  /** Read-only: owners plus the current approver of the file (B1 follow-up). */
  private applicationReadVisibility(user: AuthUser) {
    return this.accessControl.getApplicationReadVisibilityWhere(user);
  }

  private notify(input: {
    organizationId: string;
    recipientUserId: string;
    type: string;
    title: string;
    message: string;
    entityType?: string;
    entityId?: string;
  }): Promise<void> {
    return this.notifications.create(input);
  }

  /**
   * Offer approval notices go to legacy OFFER_APPROVER holders and to the
   * 3-role approvers: Hiring Manager, Administrator, OFFER_APPROVE, and the
   * job owner's manager. The submitter is excluded.
   */
  private async offerApprovalRecipientIds(user: AuthUser, applicationId: string): Promise<string[]> {
    const [holders, application] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          organizationId: user.organizationId,
          status: 'Active',
          userRoles: {
            some: {
              role: {
                status: 'Active',
                OR: [
                  { code: { in: [...OFFER_APPROVER_ROLES] } },
                  { permissions: { some: { permission: { code: { in: [...OFFER_APPROVE_PERM_CODES] }, status: 'Active' } } } },
                ],
              },
            },
          },
        },
        select: { id: true },
      }),
      this.prisma.application.findFirst({
        where: { id: applicationId, organizationId: user.organizationId },
        select: { vacancy: { select: { primaryRecruiter: { select: { managerId: true } } } } },
      }),
    ]);
    const ids = new Set(holders.map((holder) => holder.id));
    const managerId = application?.vacancy?.primaryRecruiter?.managerId;
    if (managerId) {
      const manager = await this.prisma.user.findFirst({
        where: { id: managerId, organizationId: user.organizationId, status: 'Active' },
        select: { id: true },
      });
      if (manager) ids.add(manager.id);
    }
    ids.delete(user.userId);
    return [...ids];
  }

  private async canActAsOfferApprover(orgId: string, user: AuthUser): Promise<boolean> {
    const roles = user.roleCodes ?? [];
    if (roles.some((role) => (OFFER_APPROVER_ROLES as readonly string[]).includes(role))) return true;
    return userHoldsAnyPermission(this.userPermissions, user.userId, orgId, OFFER_APPROVE_PERM_CODES);
  }

  private async nextOfferCode(year: number): Promise<string> {
    const seq = await this.prisma.codeSequence.upsert({
      where: { key: `OFF:${year}` },
      create: { key: `OFF:${year}`, lastIssued: 1 },
      update: { lastIssued: { increment: 1 } },
    });
    return `OFF-${year}-${String(seq.lastIssued).padStart(4, '0')}`;
  }

  private calculatePackage(
    components: { type?: string; name?: string; amount?: number | null; currency?: string | null; frequency?: string | null }[],
  ) {
    const summary = calculateOfferCompensationSummary(
      components.map((c) => ({
        type: c.type ?? 'Allowance',
        name: c.name ?? '',
        amount: c.amount ?? null,
        currency: c.currency ?? null,
        frequency: c.frequency ?? null,
      })),
    );
    return {
      monthlyPackage: summary.monthlyRecurringEquiv,
      annualFixed: summary.annualizedRecurringEquiv,
      summary,
    };
  }

  async getOffers(
    user: AuthUser,
    query: { status?: string; search?: string; candidateId?: string; vacancyId?: string; applicationId?: string },
    disclosure: CompensationDisclosure,
  ) {
    const cleanCandidateId = cleanUuidParam(query.candidateId);
    const cleanVacancyId = cleanUuidParam(query.vacancyId);
    const cleanApplicationId = cleanUuidParam(query.applicationId);
    if (query.applicationId && cleanApplicationId === null) return [];

    // If candidateId or vacancyId was provided but is not a valid UUID,
    // safely return empty list rather than triggering database UUID syntax errors.
    if ((query.candidateId && cleanCandidateId === null) || (query.vacancyId && cleanVacancyId === null)) {
      return [];
    }

    const visibility = await this.applicationVisibility(user);
    // Id filters are ANDed with the access scope; they never replace it.
    const idFilters: Prisma.ApplicationWhereInput[] = [];
    if (cleanCandidateId) idFilters.push({ candidateId: cleanCandidateId });
    if (cleanVacancyId) idFilters.push({ vacancyId: cleanVacancyId });
    if (cleanApplicationId) idFilters.push({ id: cleanApplicationId });

    const where: Prisma.OfferWhereInput = {
      organizationId: user.organizationId,
      // applicationId is ANDed with visibility (never overrides an id-based scope).
      application: idFilters.length ? { AND: [visibility, ...idFilters] } : visibility,
    };

    if (query.status && query.status !== 'ALL' && query.status !== 'undefined' && query.status !== 'null') {
      where.status = query.status.trim();
    }

    if (query.search && query.search !== 'undefined' && query.search !== 'null') {
      const term = query.search.trim();
      where.OR = [
        { offerCode: { contains: term, mode: 'insensitive' } },
        { application: { candidate: { firstName: { contains: term, mode: 'insensitive' } } } },
        { application: { candidate: { lastName: { contains: term, mode: 'insensitive' } } } },
      ];
    }

    const offers = await this.prisma.offer.findMany({
      where,
      include: {
        application: {
          include: {
            candidate: true,
            primaryRecruiter: { select: { id: true, displayName: true, manager: { select: { id: true, displayName: true } } } },
            vacancy: { include: { position: true, branch: true, vacancyRequest: { select: { grade: { select: { id: true, name: true } } } } } },
          },
        },
        versions: {
          include: {
            components: { where: { supersededAt: null } },
            approvals: { include: { approver: true } },
            decisions: { include: { decidedBy: { select: { id: true, displayName: true } } }, orderBy: { createdAt: 'desc' } },
            sendEvents: { orderBy: { sentAt: 'asc' } },
          },
          orderBy: { versionNumber: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const readinessMap = await this.readinessByApplicationId(
      user.organizationId,
      offers.map((o) => o.applicationId),
    );
    return offers.map((o) => this.mapOfferSummary(o, disclosure, readinessMap.get(o.applicationId) ?? null));
  }

  async getOfferById(user: AuthUser, id: string, disclosure: CompensationDisclosure) {
    const visibility = await this.applicationReadVisibility(user);
    const offer = await this.prisma.offer.findFirst({
      where: { id, organizationId: user.organizationId, application: visibility },
      include: {
        application: {
          include: {
            candidate: true,
            primaryRecruiter: { select: { id: true, displayName: true, manager: { select: { id: true, displayName: true } } } },
            vacancy: { include: { position: true, branch: true, vacancyRequest: { select: { grade: { select: { id: true, name: true } } } } } },
          },
        },
        versions: {
          include: {
            components: { where: { supersededAt: null } },
            approvals: { include: { approver: true } },
            decisions: { include: { decidedBy: { select: { id: true, displayName: true } } }, orderBy: { createdAt: 'desc' } },
            sendEvents: { orderBy: { sentAt: 'asc' } },
          },
          orderBy: { versionNumber: 'desc' },
        },
      },
    });

    if (!offer) throw new NotFoundException('Offer not found');
    const readinessMap = await this.readinessByApplicationId(user.organizationId, [offer.applicationId]);
    return this.mapOfferDetail(offer, disclosure, readinessMap.get(offer.applicationId) ?? null);
  }

  async createOffer(user: AuthUser, dto: CreateOfferDto) {
    await this.accessControl.assertApplicationAccess(user, dto.applicationId);
    const visibility = await this.applicationVisibility(user);
    const application = await this.prisma.application.findFirst({
      where: { AND: [visibility, { id: dto.applicationId }] },
      include: { vacancy: { include: { branch: true } } },
    });

    if (!application) throw new NotFoundException('Application not found');

    const year = new Date().getUTCFullYear();
    const offerCode = await this.nextOfferCode(year);
    const { monthlyPackage, annualFixed } = this.calculatePackage(dto.components);
    const vacancyWorkLocation = application.vacancy?.location?.trim() || application.vacancy?.branch?.name?.trim() || null;
    const workLocation = dto.workLocation?.trim() || vacancyWorkLocation;

    const offerId = await this.prisma.$transaction(async (tx) => {
      const offer = await tx.offer.create({
        data: {
          organizationId: user.organizationId,
          applicationId: application.id,
          offerCode,
          status: 'Draft',
        },
      });

      const version = await tx.offerVersion.create({
        data: {
          offerId: offer.id,
          versionNumber: 1,
          monthlyPackage,
          annualFixed,
          contractType: dto.contractType ?? null,
          probationPeriod: dto.probationPeriod ?? null,
          offerExpiry: dto.offerExpiry ?? null,
          proposedJoiningDate: dto.proposedJoiningDate ?? null,
          workLocation,
          workingSchedule: dto.workingSchedule ?? null,
          // B5 follow-up: a new offer is a Draft; POST /offers/:id/submit sends it for approval.
          approvalStatus: 'Draft',
          status: 'Draft',
          components: {
            create: dto.components.map((c) => ({
              type: normalizeCompensationType(c.type),
              name: c.name.trim(),
              amount: c.amount ?? null,
              currency: normalizeCompensationCurrency(c.currency, 'AED'),
              frequency: normalizeCompensationFrequency(c.frequency),
              isTaxable: c.isTaxable,
            })),
          },
        },
      });

      await tx.offer.update({
        where: { id: offer.id },
        data: { currentVersionId: version.id, status: 'Draft' },
      });

      return offer.id;
    });

    return offerId;
  }

  async createOfferRevision(user: AuthUser, id: string, dto: CreateOfferRevisionDto) {
    const visibility = await this.applicationVisibility(user);
    const offer = await this.prisma.offer.findFirst({
      where: { id, organizationId: user.organizationId, application: visibility },
      include: {
        versions: { orderBy: { versionNumber: 'desc' }, take: 1 },
        application: { include: { vacancy: { include: { branch: true } } } },
      },
    });

    if (!offer) throw new NotFoundException('Offer not found');

    // B5: an Expired offer leaves the file in Offer; the owner drafts a new version
    // (allowed) or rejects. Closed outcomes cannot be revised.
    if (['Accepted', 'Declined', 'Withdrawn'].includes(offer.status)) {
      throw new ConflictException({ code: 'OFFER_CLOSED', message: `An ${offer.status.toLowerCase()} offer cannot get a new version.` });
    }
    const lastVersion = offer.versions[0];
    if (lastVersion) {
      this.assertOptimisticLock(lastVersion, dto);
    }
    const newVersionNumber = lastVersion ? lastVersion.versionNumber + 1 : 1;
    const { monthlyPackage, annualFixed } = this.calculatePackage(dto.components);
    const vacancyWorkLocation = offer.application?.vacancy?.location?.trim() || offer.application?.vacancy?.branch?.name?.trim() || null;
    const workLocation = dto.workLocation?.trim() || vacancyWorkLocation;

    const versionId = await this.prisma.$transaction(async (tx) => {
      // Previous version is superseded as Revised once a new version replaces it (rejected/withdrawn versions remain Withdrawn).
      if (offer.currentVersionId) {
        await tx.offerVersion.updateMany({
          where: { id: offer.currentVersionId, status: { in: ['Draft', 'Changes Requested', 'Pending Approval', 'Approved', 'Sent', 'Expired'] } },
          data: { status: 'Revised', lockVersion: { increment: 1 } },
        });
        await tx.offerApproval.updateMany({ where: { offerVersionId: offer.currentVersionId, status: 'Pending' }, data: { status: 'Cancelled' } });
      }
      const version = await tx.offerVersion.create({
        data: {
          offerId: offer.id,
          versionNumber: newVersionNumber,
          lockVersion: 1,
          monthlyPackage,
          annualFixed,
          contractType: dto.contractType ?? null,
          probationPeriod: dto.probationPeriod ?? null,
          offerExpiry: dto.offerExpiry ?? null,
          proposedJoiningDate: dto.proposedJoiningDate ?? null,
          workLocation,
          workingSchedule: dto.workingSchedule ?? null,
          approvalStatus: 'Draft',
          status: 'Draft',
          components: {
            create: dto.components.map((c) => ({
              type: normalizeCompensationType(c.type),
              name: c.name.trim(),
              amount: c.amount ?? null,
              currency: normalizeCompensationCurrency(c.currency, 'AED'),
              frequency: normalizeCompensationFrequency(c.frequency),
              isTaxable: c.isTaxable,
            })),
          },
        },
      });

      await tx.offer.update({
        where: { id: offer.id },
        data: { currentVersionId: version.id, status: 'Draft' },
      });

      if (typeof (tx as { auditLog?: { create?: unknown } }).auditLog?.create === 'function') {
        await tx.auditLog.create({
          data: {
            action: 'OFFER_REVISION_CREATE',
            actorUserId: user.userId,
            organizationId: user.organizationId,
            entityType: 'OfferVersion',
            entityId: version.id,
            result: 'SUCCESS',
            reason: lastVersion && ['Approved', 'Sent'].includes(lastVersion.status)
              ? 'Material revision created from previously approved/sent offer; re-approval required.'
              : `Created offer revision v${newVersionNumber}.`,
          },
        });
      }

      return version.id;
    });

    return versionId;
  }

  /** B5 follow-up: Draft (or Changes Requested) -> Pending Approval; opens the approval step and notifies approvers. */
  private async assertOfferLifecycleOpen(
    tx: Prisma.TransactionClient,
    organizationId: string,
    applicationId: string,
    verb: 'submitted' | 'sent' | 'accepted',
  ): Promise<void> {
    const lockedApp = await tx.application.findFirst({
      where: { id: applicationId, organizationId },
      select: {
        id: true,
        stage: true,
        vacancy: {
          select: {
            status: true,
            vacancyRequest: { select: { status: true } },
          },
        },
      },
    });
    if (!lockedApp) throw new NotFoundException('Application not found');
    if (lockedApp.vacancy?.vacancyRequest?.status === 'Cancelled') {
      throw new ConflictException({
        code: 'REQUISITION_CANCELLED',
        message: `This requisition is cancelled; offers can no longer be ${verb}.`,
      });
    }
    if (lockedApp.vacancy?.status === 'Closed') {
      throw new ConflictException({
        code: 'JOB_NOT_EDITABLE',
        message: `This job is closed; offers can no longer be ${verb}.`,
      });
    }
    if (CLOSED_APPLICATION_STAGES.includes(lockedApp.stage)) {
      throw new ConflictException({
        code: 'FILE_CLOSED',
        message: `This file is ${lockedApp.stage} (closed); offers can no longer be ${verb}.`,
      });
    }
  }

  async submitOffer(user: AuthUser, id: string, dto?: SubmitOfferDto) {
    const visibility = await this.applicationVisibility(user);
    const offer = await this.prisma.offer.findFirst({ where: { id, organizationId: user.organizationId, application: visibility } });
    if (!offer) throw new NotFoundException('Offer not found');
    const current = offer.currentVersionId
      ? await this.prisma.offerVersion.findUnique({ where: { id: offer.currentVersionId } })
      : await this.prisma.offerVersion.findFirst({ where: { offerId: offer.id }, orderBy: { versionNumber: 'desc' } });
    if (current?.status === 'Withdrawn') {
      throw new ConflictException({
        code: 'OFFER_VERSION_WITHDRAWN',
        message: 'A rejected/withdrawn offer version cannot be resubmitted. Create a new offer revision instead.',
      });
    }
    if (!current || !['Draft', 'Changes Requested'].includes(current.status)) {
      throw new ConflictException({ code: 'OFFER_NOT_DRAFT', message: `Only a Draft (or Changes Requested) version can be submitted; this one is ${current?.status ?? 'missing'}.` });
    }
    this.assertOptimisticLock(current, dto);
    const applicationRow = typeof this.prisma.application?.findFirst === 'function'
      ? await this.prisma.application.findFirst({
          where: { id: offer.applicationId, organizationId: user.organizationId },
          select: { primaryRecruiterId: true, vacancy: { select: { primaryRecruiter: { select: { managerId: true } } } } },
        })
      : null;
    const candidateManagerId = applicationRow?.vacancy?.primaryRecruiter?.managerId ?? null;
    let assignedApproverId: string | null = null;
    if (candidateManagerId && candidateManagerId !== user.userId && typeof this.prisma.user?.findFirst === 'function') {
      const activeMgr = await this.prisma.user.findFirst({
        where: { id: candidateManagerId, organizationId: user.organizationId, status: 'Active' },
        select: { id: true },
      });
      if (activeMgr) assignedApproverId = activeMgr.id;
    }

    const currentLock = (current as { lockVersion?: number }).lockVersion;
    await this.prisma.$transaction(async (tx) => {
      await lockVacancyLifecycleByApplication(tx, user.organizationId, offer.applicationId);
      await this.assertOfferLifecycleOpen(tx, user.organizationId, offer.applicationId, 'submitted');
      const moved = await tx.offerVersion.updateMany({
        where: {
          id: current.id,
          status: current.status,
          ...(typeof currentLock === 'number' ? { lockVersion: dto?.expectedLockVersion ?? currentLock } : {}),
        },
        data: { status: 'Pending Approval', approvalStatus: 'Pending', submittedById: user.userId, lockVersion: { increment: 1 } },
      });
      if (moved.count !== 1) {
        if (typeof tx.offerVersion?.findUnique === 'function') {
          const latest = await tx.offerVersion.findUnique({ where: { id: current.id }, select: { status: true, lockVersion: true } });
          if (latest && ['Draft', 'Changes Requested'].includes(latest.status)) {
            throw new ConflictException({
              code: 'OFFER_LOCK_CONFLICT',
              message: 'This offer version changed while you were submitting it. Reload and try again.',
              details: { currentLockVersion: latest.lockVersion },
            });
          }
        }
        throw new ConflictException({ code: 'OFFER_NOT_DRAFT', message: 'The version changed; reload and try again.' });
      }
      if (typeof tx.offerApproval?.updateMany === 'function') {
        await tx.offerApproval.updateMany({
          where: { offerVersionId: current.id, status: 'Pending' },
          data: { status: 'Cancelled' },
        });
      }
      await tx.offerApproval.create({
        data: {
          offerVersionId: current.id,
          roleCode: 'OFFER_APPROVER',
          status: 'Pending',
          ...(assignedApproverId ? { approverUserId: assignedApproverId } : {}),
        },
      });
      await tx.offer.update({ where: { id }, data: { status: 'Pending Approval', ...(offer.currentVersionId ? {} : { currentVersionId: current.id }) } });
      if (typeof (tx as { auditLog?: { create?: unknown } }).auditLog?.create === 'function') {
        await tx.auditLog.create({
          data: {
            action: 'OFFER_SUBMIT',
            actorUserId: user.userId,
            organizationId: user.organizationId,
            entityType: 'OfferVersion',
            entityId: current.id,
            result: 'SUCCESS',
            reason: `Submitted offer ${offer.offerCode} v${current.versionNumber} for approval.`,
          },
        });
      }
    });
    const approverIds = await this.offerApprovalRecipientIds(user, offer.applicationId);
    for (const recipientUserId of approverIds) {
      await this.notify({
        organizationId: user.organizationId, recipientUserId, type: 'OfferApprovalRequested',
        title: 'Offer awaiting your approval', message: `Offer ${offer.offerCode} v${current.versionNumber} was submitted and is pending approval.`,
        entityType: 'Offer', entityId: offer.id,
      });
    }
    return { id, status: 'Pending Approval', versionId: current.id };
  }

  /**
   * B5 follow-up: send an Approved offer with { channel, templateId }.
   * email: the template must be an active EmailTemplate; the rendered message goes to the
   *   existing email outbox (template "notification"). whatsapp: an active WhatsAppTemplate;
   *   there is no WhatsApp provider, so the rendered text and a wa.me link are returned for a
   *   manual send. Either way the version records channel, template, who and when.
   */
  async sendOffer(
    user: AuthUser,
    id: string,
    dto: { channel: string; templateId: string; prepareOnly?: boolean; proposedJoiningDate?: string; resend?: boolean; expectedLockVersion?: number; expectedUpdatedAt?: string },
  ) {
    const channel = (dto.channel ?? '').trim().toLowerCase();
    if (!OFFER_SEND_CHANNELS.includes(channel as OfferSendChannel)) {
      throw new BadRequestException({ code: 'OFFER_CHANNEL_INVALID', message: 'channel must be email or whatsapp.' });
    }
    const visibility = await this.applicationVisibility(user);
    const offer = await this.prisma.offer.findFirst({
      where: { id, organizationId: user.organizationId, application: visibility },
      include: { application: { include: { candidate: true, vacancy: { include: { position: true } } } }, organization: true },
    });
    if (!offer) throw new NotFoundException('Offer not found');
    const current = offer.currentVersionId
      ? await this.prisma.offerVersion.findUnique({ where: { id: offer.currentVersionId } })
      : await this.prisma.offerVersion.findFirst({ where: { offerId: offer.id }, orderBy: { versionNumber: 'desc' } });
    const allowResend = Boolean(dto.resend) && current?.status === 'Sent' && offer.status === 'Sent';
    if (!current || (!allowResend && (current.status !== 'Approved' || offer.status !== 'Approved'))) {
      throw new ConflictException({ code: 'OFFER_NOT_APPROVED', message: 'Only an approved offer version can be sent.' });
    }
    if (!allowResend) {
      if (current.approvalStatus && current.approvalStatus !== 'Approved') {
        throw new ConflictException({ code: 'OFFER_REAPPROVAL_REQUIRED', message: 'Offer approval is incomplete or requires re-approval before sending.' });
      }
      if (typeof this.prisma.offerApproval?.count === 'function') {
        const pendingCount = await this.prisma.offerApproval.count({ where: { offerVersionId: current.id, status: 'Pending' } });
        if (pendingCount > 0) {
          throw new ConflictException({ code: 'OFFER_REAPPROVAL_REQUIRED', message: 'All offer approval steps must complete before sending.' });
        }
      }
    }
    this.assertOptimisticLock(current, dto);
    // Ticket 05: Expected Joining Date is required on send and resend.
    const parsedIncomingDate = dto.proposedJoiningDate ? new Date(dto.proposedJoiningDate) : null;
    if (parsedIncomingDate && Number.isNaN(parsedIncomingDate.getTime())) {
      throw new BadRequestException({
        code: 'EXPECTED_JOINING_DATE_INVALID',
        field: 'proposedJoiningDate',
        message: 'Expected joining date must be a valid calendar date.',
      });
    }
    const effectiveJoiningDate = parsedIncomingDate ?? (current.proposedJoiningDate ? new Date(current.proposedJoiningDate) : null);
    if (!effectiveJoiningDate || Number.isNaN(effectiveJoiningDate.getTime())) {
      throw new BadRequestException({
        code: 'EXPECTED_JOINING_DATE_REQUIRED',
        field: 'proposedJoiningDate',
        message: 'An expected joining date is required before sending or resending the offer.',
      });
    }
    const template = await this.resolveSendTemplate(user.organizationId, channel as OfferSendChannel, dto.templateId);
    const candidate = offer.application.candidate;
    const vars: Record<string, string> = {
      candidateName: `${candidate.firstName} ${candidate.lastName}`.trim(),
      positionTitle: offer.application.vacancy?.position?.title ?? '',
      organizationName: offer.organization?.name ?? '',
      offerCode: offer.offerCode,
    };
    const render = (text: string) => text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => vars[k] ?? '');
    const body = render(template.body);
    const subject = render(template.subject ?? `Your offer ${offer.offerCode}`);
    if (channel === 'email' && !candidate.email) throw new ConflictException({ code: 'OFFER_CANDIDATE_NO_CONTACT', message: 'The candidate has no email address.' });
    if (channel === 'whatsapp' && !candidate.phone) throw new ConflictException({ code: 'OFFER_CANDIDATE_NO_CONTACT', message: 'The candidate has no phone number.' });
    const waLink = channel === 'whatsapp' ? `https://wa.me/${candidate.phone!.replace(/\D/g, '')}?text=${encodeURIComponent(body)}` : undefined;
    if (channel === 'whatsapp' && dto.prepareOnly) {
      return {
        id,
        status: offer.status as 'Approved' | 'Sent',
        prepared: true,
        channel,
        templateId: template.id,
        message: body,
        waLink,
        proposedJoiningDate: effectiveJoiningDate.toISOString(),
      };
    }

    const sentAt = new Date();
    const currentLock = (current as { lockVersion?: number }).lockVersion;
    await this.prisma.$transaction(async (tx) => {
      await lockVacancyLifecycleByApplication(tx, user.organizationId, offer.applicationId);
      await this.assertOfferLifecycleOpen(tx, user.organizationId, offer.applicationId, 'sent');
      const moved = await tx.offerVersion.updateMany({
        where: {
          id: current.id,
          status: allowResend ? 'Sent' : 'Approved',
          ...(typeof currentLock === 'number' ? { lockVersion: dto.expectedLockVersion ?? currentLock } : {}),
        },
        data: {
          status: 'Sent',
          sentChannel: channel,
          sentTemplateId: template.id,
          sentAt: current.sentAt ?? sentAt,
          sendDates: { push: sentAt },
          sentById: user.userId,
          lockVersion: { increment: 1 },
          ...(parsedIncomingDate ? { proposedJoiningDate: parsedIncomingDate } : {}),
        },
      });
      if (moved.count !== 1) {
        if (typeof tx.offerVersion?.findUnique === 'function') {
          const latest = await tx.offerVersion.findUnique({ where: { id: current.id }, select: { status: true, lockVersion: true } });
          if (latest && latest.status === (allowResend ? 'Sent' : 'Approved')) {
            throw new ConflictException({
              code: 'OFFER_LOCK_CONFLICT',
              message: 'This offer version changed while you were sending it. Reload and try again.',
              details: { currentLockVersion: latest.lockVersion },
            });
          }
        }
        throw new ConflictException({ code: 'OFFER_NOT_APPROVED', message: 'The version changed; reload and try again.' });
      }
      await tx.offer.update({ where: { id }, data: { status: 'Sent' } });
      if (typeof (tx as { offerSendEvent?: { create?: unknown } }).offerSendEvent?.create === 'function') {
        await (tx as unknown as { offerSendEvent: { create(args: unknown): Promise<unknown> } }).offerSendEvent.create({
          data: {
            organizationId: user.organizationId,
            offerId: id,
            offerVersionId: current.id,
            channel,
            templateId: template.id,
            proposedJoiningDate: effectiveJoiningDate,
            sentById: user.userId,
            sentAt,
          },
        });
      }
      if (channel === 'email' && this.outbox) {
        await this.outbox.enqueueWithTx(tx, { organizationId: user.organizationId, toEmail: candidate.email!, subject, template: 'notification', payload: { title: subject, message: body } });
      }
    });
    return {
      id,
      status: 'Sent',
      channel,
      templateId: template.id,
      proposedJoiningDate: effectiveJoiningDate.toISOString(),
      ...(channel === 'email' ? { queued: Boolean(this.outbox) } : { message: body, waLink }),
    };
  }

  private async resolveSendTemplate(organizationId: string, channel: OfferSendChannel, templateId: string): Promise<{ id: string; subject: string | null; body: string }> {
    if (!templateId) throw new BadRequestException({ code: 'OFFER_TEMPLATE_INVALID', message: 'templateId is required.' });
    const [email, whatsapp] = await Promise.all([
      this.prisma.emailTemplate.findFirst({ where: { id: templateId, organizationId } }),
      this.prisma.whatsAppTemplate.findFirst({ where: { id: templateId, organizationId } }),
    ]);
    const mine = channel === 'email' ? email : whatsapp;
    const other = channel === 'email' ? whatsapp : email;
    if (!mine && other) throw new BadRequestException({ code: 'OFFER_TEMPLATE_CHANNEL_MISMATCH', message: `That template is a ${channel === 'email' ? 'WhatsApp' : 'email'} template.` });
    if (!mine || mine.status !== 'Active') throw new BadRequestException({ code: 'OFFER_TEMPLATE_INVALID', message: 'The template does not exist or is not active.' });
    return { id: mine.id, subject: email && channel === 'email' ? email.subject : null, body: mine.bodyTemplate };
  }

  /** Pending offer approvals for a manager or a canonical/legacy offer approver. */
  async getPendingApprovals(orgId: string, user: AuthUser): Promise<OfferApprovalInboxItem[]> {
    return this.getApprovalInbox({ ...user, organizationId: orgId }, { viewOfferPay: false });
  }

  async getApprovalInbox(user: AuthUser, disclosure: CompensationDisclosure): Promise<OfferApprovalInboxItem[]> {
    const userRoleCodes = user.roleCodes ?? [];
    const isAdmin = userRoleCodes.includes('ADMINISTRATOR');
    const seesOfferApproverQueue = await this.canActAsOfferApprover(user.organizationId, user);
    const actorRoles = userRoleCodes.filter((role) => (OFFER_APPROVER_ROLES as readonly string[]).includes(role) && role !== 'OFFER_APPROVER');
    const matchedRoleCodes = seesOfferApproverQueue || actorRoles.length > 0
      ? [...new Set([...userRoleCodes, 'OFFER_APPROVER'])]
      : userRoleCodes;
    const teamScoped = !isAdmin && !userRoleCodes.includes('OFFER_APPROVER');
    const teamIds = teamScoped
      ? await reportingLineUserIds(this.prisma, user.organizationId, user.userId)
      : null;
    const visibility = await this.applicationReadVisibility(user);

    const where: Prisma.OfferApprovalWhereInput = {
      status: 'Pending',
      offerVersion: {
        offer: {
          organizationId: user.organizationId,
          application: visibility,
        },
      },
    };

    if (!isAdmin) {
      where.OR = [
        { approverUserId: user.userId },
        { roleCode: { in: matchedRoleCodes } },
      ];
    }
    if (teamIds) {
      where.AND = [{
        OR: [
          { approverUserId: user.userId },
          { offerVersion: { offer: { application: { primaryRecruiterId: { in: teamIds } } } } },
        ],
      }];
    }

    const approvals = await this.prisma.offerApproval.findMany({
      where,
      include: {
        approver: { select: { id: true, displayName: true } },
        offerVersion: {
          include: {
            components: { where: { supersededAt: null } },
            decisions: { include: { decidedBy: { select: { id: true, displayName: true } } }, orderBy: { createdAt: 'desc' } },
            offer: {
              include: {
                application: {
                  include: {
                    candidate: true,
                    primaryRecruiter: { select: { id: true, displayName: true, manager: { select: { id: true, displayName: true } } } },
                    vacancy: { include: { position: true, branch: true, vacancyRequest: { select: { grade: { select: { id: true, name: true } } } } } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const visible = approvals.filter((app) => {
      // Ticket 16: never show self-submitted or self-owned offers in the approver inbox.
      const submittedBy = (app.offerVersion as { submittedById?: string | null })?.submittedById ?? null;
      const recruiterId = app.offerVersion?.offer?.application?.primaryRecruiterId ?? null;
      if (submittedBy === user.userId || recruiterId === user.userId) return false;
      if (teamIds === null) return true;
      if (app.approverUserId === user.userId) return true;
      return recruiterId !== null && teamIds.includes(recruiterId);
    });

    const readinessMap = await this.readinessByApplicationId(
      user.organizationId,
      visible.map((app) => app.offerVersion.offer.applicationId),
    );

    const nowMs = Date.now();
    return visible.map((app) => {
      const summary = disclosure.viewOfferPay
        ? calculateOfferCompensationSummary(app.offerVersion.components ?? [])
        : null;
      const versionObj = app.offerVersion as unknown as OfferVersionRecord;
      const appObj = app.offerVersion.offer.application as unknown as OfferRecord['application'];
      const manager = appObj?.primaryRecruiter?.manager ?? null;
      const approverRel = (app as unknown as { approver?: { id?: string; displayName: string } | null }).approver ?? null;
      const responsibleApprover = app.approverUserId
        ? { id: app.approverUserId, name: approverRel?.displayName ?? null, roleCode: app.roleCode }
        : manager
          ? { id: manager.id, name: manager.displayName, roleCode: app.roleCode }
          : { id: null, name: null, roleCode: app.roleCode };
      const pendingSinceDate = (app as unknown as { createdAt?: Date }).createdAt ?? versionObj.updatedAt ?? versionObj.createdAt;
      const pendingSince = pendingSinceDate ? pendingSinceDate.toISOString() : null;
      const pendingDurationHours = pendingSinceDate
        ? Math.max(0, Math.round(((nowMs - pendingSinceDate.getTime()) / 3_600_000) * 10) / 10)
        : 0;
      const versionStampDate = versionObj.updatedAt ?? versionObj.createdAt;
      const appReadiness = readinessMap.get(app.offerVersion.offer.applicationId) ?? null;
      return {
        id: app.id,
        offerId: app.offerVersion.offer.id,
        offerVersionId: app.offerVersionId,
        offerCode: app.offerVersion.offer.offerCode,
        candidateName: app.offerVersion.offer.application.candidate
          ? `${app.offerVersion.offer.application.candidate.firstName} ${app.offerVersion.offer.application.candidate.lastName}`
          : '',
        positionTitle: app.offerVersion.offer.application.vacancy.position.title,
        branchName: app.offerVersion.offer.application.vacancy.branch?.name,
        versionNumber: app.offerVersion.versionNumber,
        lockVersion: versionObj.lockVersion ?? 1,
        ...(versionStampDate ? { updatedAt: versionStampDate.toISOString() } : {}),
        grade: app.offerVersion.offer.application.vacancy.vacancyRequest?.grade ?? null,
        ...(disclosure.viewOfferPay && summary ? {
          monthlyPackage: app.offerVersion.monthlyPackage !== null && app.offerVersion.monthlyPackage !== undefined
            ? Number(app.offerVersion.monthlyPackage)
            : summary.monthlyRecurringEquiv,
          packageCurrency: summary.primaryCurrency,
          monthlyRecurringTotal: summary.monthlyRecurringTotal,
          annualRecurringTotal: summary.annualRecurringTotal,
          oneTimeTotal: summary.oneTimeTotal,
          compensationByCurrency: summary.byCurrency,
        } : {}),
        roleCode: app.roleCode,
        status: app.status,
        step: 1,
        responsibleApprover,
        pendingSince,
        pendingDurationHours,
        nextActorRole: app.roleCode,
        nextActor: responsibleApprover.name ?? 'Pending offer approver',
        decisionHistory: this.mapDecisionHistory(versionObj),
        readinessSummary: appReadiness && this.readiness ? this.readiness.toLightweight(appReadiness) : null,
      };
    });
  }

  async submitDecision(
    user: AuthUser,
    approvalId: string,
    dto: OfferDecisionDto,
    opts?: { requireReason?: boolean },
  ) {
    if (!['Approve', 'RequestChanges', 'Reject'].includes(dto.decision)) {
      throw new BadRequestException({
        code: 'DECISION_INVALID',
        field: 'decision',
        message: 'decision must be Approve, RequestChanges, or Reject.',
      });
    }
    const note = (dto.reason ?? dto.note ?? dto.comment)?.trim() || '';
    if (dto.decision === 'RequestChanges' && note.length < 3) {
      throw new BadRequestException({
        code: 'DECISION_REASON_REQUIRED',
        field: 'reason',
        message: 'A reason of at least 3 characters is required when requesting changes.',
      });
    }
    if (dto.decision === 'Reject' && opts?.requireReason && note.length < 3) {
      throw new BadRequestException({
        code: 'DECISION_REASON_REQUIRED',
        field: 'reason',
        message: 'A rejection reason of at least 3 characters is required.',
      });
    }

    const visibility = await this.applicationReadVisibility(user);
    const approval = await this.prisma.offerApproval.findFirst({
      where: {
        id: approvalId,
        offerVersion: { offer: { organizationId: user.organizationId, application: visibility } },
      },
      include: { offerVersion: { include: { offer: true } } },
    });

    if (!approval || approval.offerVersion.offer.organizationId !== user.organizationId) {
      throw new NotFoundException('Approval not found');
    }

    if (approval.offerVersion.offer.currentVersionId && approval.offerVersion.offer.currentVersionId !== approval.offerVersionId) {
      throw new ConflictException({ code: 'OFFER_NOT_CURRENT_VERSION', message: 'Only the current offer version can be decided.' });
    }
    if (approval.status !== 'Pending') {
      throw new ConflictException({ code: 'OFFER_ALREADY_DECIDED', message: 'This offer approval has already been decided.' });
    }
    const versionStatus = (approval.offerVersion as { status?: string }).status;
    if (versionStatus && versionStatus !== 'Pending Approval') {
      throw new ConflictException({
        code: 'OFFER_NOT_PENDING_APPROVAL',
        message: `Only an offer version in Pending Approval can be decided (this one is ${versionStatus}).`,
      });
    }
    this.assertOptimisticLock(approval.offerVersion as unknown as OfferVersionRecord, dto);

    const application = await this.prisma.application.findUnique({
      where: { id: approval.offerVersion.offer.applicationId },
      select: { primaryRecruiterId: true, taskOwnerId: true, vacancyId: true },
    });

    const ownerIds = new Set<string>();
    if (application?.primaryRecruiterId) ownerIds.add(application.primaryRecruiterId);
    if (application?.taskOwnerId) ownerIds.add(application.taskOwnerId);
    if (application?.vacancyId && typeof this.prisma.vacancyAssignment?.findMany === 'function') {
      const primaryAssignments = await this.prisma.vacancyAssignment.findMany({
        where: { vacancyId: application.vacancyId, isActive: true, assignmentKind: 'PRIMARY' },
        select: { userId: true },
      });
      for (const a of primaryAssignments) ownerIds.add(a.userId);
    }

    // Ticket 16: prevent self-approval even for multi-role users or ADMINISTRATOR.
    const offerSubmittedById = (approval.offerVersion as { submittedById?: string | null })?.submittedById ?? null;
    if (
      (offerSubmittedById && offerSubmittedById === user.userId) ||
      ownerIds.has(user.userId)
    ) {
      throw new ForbiddenException({
        code: 'SELF_APPROVAL_FORBIDDEN',
        message: 'You cannot decide on an offer you submitted or own.',
      });
    }

    const offerApproverByCapability = approval.roleCode === 'OFFER_APPROVER' && await this.canActAsOfferApprover(user.organizationId, user);
    const isAuthorized =
      approval.approverUserId === user.userId ||
      user.roleCodes.includes(approval.roleCode) ||
      user.roleCodes.includes('ADMINISTRATOR') ||
      offerApproverByCapability;

    if (!isAuthorized) {
      throw new ForbiddenException('Not authorized to decide this approval');
    }

    const holdsStepRole = user.roleCodes.includes(approval.roleCode);
    if (approval.approverUserId !== user.userId && !user.roleCodes.includes('ADMINISTRATOR') && !holdsStepRole) {
      const teamIds = await reportingLineUserIds(this.prisma, user.organizationId, user.userId);
      const recruiterId = application?.primaryRecruiterId ?? null;
      if (teamIds !== null && (!recruiterId || !teamIds.includes(recruiterId))) {
        throw new ForbiddenException('This approval is outside your reporting line');
      }
    }

    const updateData: Prisma.OfferApprovalUpdateInput = {
      status: dto.decision === 'Approve' ? 'Approved' : 'Rejected',
      approver: { connect: { id: user.userId } },
      decidedAt: new Date(),
    };
    if (note) updateData.comment = note;

    // The inbox uses the same pay check and visibility rules as the manager decision.
    let usedRequisitionBudget = false;
    let gradeBandId: string | null = null;
    if (dto.decision === 'Approve') {
      const v = await this.prisma.offerVersion.findUniqueOrThrow({
        where: { id: approval.offerVersionId },
        include: { components: { where: { supersededAt: null } }, offer: { include: { application: { include: { vacancy: { select: approvalVacancySelect } } } } } },
      });
      const payValidation = await validateOfferBasePay(
        this.prisma, user.organizationId,
        async () => Boolean(await this.userPermissions?.hasPermission(user.userId, user.organizationId, PAY_VIEW_PERMISSION)),
        v.components, v.offer.application.vacancy,
      );
      usedRequisitionBudget = payValidation.source === 'requisitionBudget';
      if (payValidation.source === 'gradeBand') {
        gradeBandId = payValidation.bandId;
      }
    }

    const currentLock = (approval.offerVersion as { lockVersion?: number }).lockVersion;
    const outcome = await this.prisma.$transaction(async (tx) => {
      if (typeof tx.offerApproval?.updateMany === 'function') {
        const claimed = await tx.offerApproval.updateMany({
          where: { id: approvalId, status: 'Pending' },
          data: {
            status: dto.decision === 'Approve' ? 'Approved' : 'Rejected',
            approverUserId: user.userId,
            decidedAt: new Date(),
            ...(note ? { comment: note } : {}),
          },
        });
        if (claimed.count !== 1) {
          throw new ConflictException({
            code: 'OFFER_ALREADY_DECIDED',
            message: 'This offer approval has already been decided.',
          });
        }
      } else {
        await tx.offerApproval.update({
          where: { id: approvalId },
          data: updateData,
        });
      }

      if (usedRequisitionBudget) await auditBudgetApproval(tx, user, approval.offerVersionId);

      const pendingRemaining = await tx.offerApproval.count({
        where: { offerVersionId: approval.offerVersionId, status: 'Pending' },
      });

      const moveVersion = async (nextVersionStatus: string, nextApprovalStatus: string) => {
        if (typeof tx.offerVersion?.updateMany === 'function') {
          const moved = await tx.offerVersion.updateMany({
            where: {
              id: approval.offerVersionId,
              status: 'Pending Approval',
              ...(typeof currentLock === 'number' ? { lockVersion: dto.expectedLockVersion ?? currentLock } : {}),
            },
            data: { approvalStatus: nextApprovalStatus, status: nextVersionStatus, lockVersion: { increment: 1 } },
          });
          if (moved.count !== 1) {
            if (typeof tx.offerVersion?.findUnique === 'function') {
              const latest = await tx.offerVersion.findUnique({
                where: { id: approval.offerVersionId },
                select: { status: true, lockVersion: true },
              });
              if (latest && latest.status === 'Pending Approval') {
                throw new ConflictException({
                  code: 'OFFER_LOCK_CONFLICT',
                  message: 'This offer version changed while you were deciding. Reload and try again.',
                  details: { currentLockVersion: latest.lockVersion },
                });
              }
            }
            throw new ConflictException({
              code: 'OFFER_NOT_PENDING_APPROVAL',
              message: 'This offer version has already been decided.',
            });
          }
        } else {
          await tx.offerVersion.update({
            where: { id: approval.offerVersionId },
            data: { approvalStatus: nextApprovalStatus, status: nextVersionStatus },
          });
        }
      };

      const recordDecisionAndAudit = async (toStatus: string, auditAction: string) => {
        if (typeof (tx as { offerVersionDecision?: { create?: unknown } }).offerVersionDecision?.create === 'function') {
          await tx.offerVersionDecision.create({
            data: {
              organizationId: user.organizationId,
              offerVersionId: approval.offerVersionId,
              decision: dto.decision,
              fromStatus: versionStatus ?? 'Pending Approval',
              toStatus,
              reason: note || null,
              decidedById: user.userId,
              gradeBandId: dto.decision === 'Approve' ? gradeBandId : null,
            },
          });
        }
        if (typeof (tx as { auditLog?: { create?: unknown } }).auditLog?.create === 'function') {
          await tx.auditLog.create({
            data: {
              action: auditAction,
              actorUserId: user.userId,
              organizationId: user.organizationId,
              entityType: 'OfferVersion',
              entityId: approval.offerVersionId,
              result: dto.decision.toUpperCase(),
              reason: note || null,
            },
          });
        }
      };

      if (dto.decision === 'RequestChanges') {
        if (typeof tx.offerApproval?.updateMany === 'function') {
          await tx.offerApproval.updateMany({
            where: { offerVersionId: approval.offerVersionId, status: 'Pending', id: { not: approvalId } },
            data: { status: 'Cancelled' },
          });
        }
        await moveVersion('Changes Requested', 'Changes Requested');
        await tx.offer.update({
          where: { id: approval.offerVersion.offerId },
          data: { status: 'Draft' },
        });
        await recordDecisionAndAudit('Changes Requested', 'OFFER_APPROVAL_DECISION');
        return { decided: 'ChangesRequested' as const, toStatus: 'Changes Requested' as const };
      }

      if (dto.decision === 'Reject') {
        if (typeof tx.offerApproval?.updateMany === 'function') {
          await tx.offerApproval.updateMany({
            where: { offerVersionId: approval.offerVersionId, status: 'Pending', id: { not: approvalId } },
            data: { status: 'Cancelled' },
          });
        }
        await moveVersion('Withdrawn', 'Rejected');
        await tx.offer.update({
          where: { id: approval.offerVersion.offerId },
          data: { status: 'Draft' },
        });
        await recordDecisionAndAudit('Withdrawn', 'OFFER_APPROVAL_DECISION');
        return { decided: 'Rejected' as const, toStatus: 'Withdrawn' as const };
      }

      if (pendingRemaining === 0) {
        await moveVersion('Approved', 'Approved');
        await tx.offer.update({
          where: { id: approval.offerVersion.offerId },
          data: { status: 'Approved' },
        });
        await recordDecisionAndAudit('Approved', 'OFFER_APPROVAL_DECISION');
        return { decided: 'Approved' as const, toStatus: 'Approved' as const };
      }

      await recordDecisionAndAudit('Pending Approval', 'OFFER_APPROVAL_STEP');
      return { decided: 'StepApproved' as const, toStatus: 'Pending Approval' as const };
    });

    const recruiterId = application?.primaryRecruiterId ?? null;
    if (recruiterId && recruiterId !== user.userId && outcome.decided !== 'StepApproved') {
      const decisionVerb = outcome.decided === 'ChangesRequested'
        ? 'requested changes on'
        : outcome.decided.toLowerCase();
      await this.notify({
        organizationId: user.organizationId,
        recipientUserId: recruiterId,
        type: 'OfferApprovalDecision',
        title: outcome.decided === 'ChangesRequested' ? 'Offer changes requested' : `Offer ${outcome.decided.toLowerCase()}`,
        message: `${user.roleCodes.includes('ADMINISTRATOR') ? 'An administrator' : 'An approver'} ${decisionVerb} offer version for ${approval.offerVersion.offer.offerCode}.`,
        entityType: 'Offer',
        entityId: approval.offerVersion.offer.id,
      });
    }

    return {
      id: approvalId,
      offerId: approval.offerVersion.offerId,
      offerVersionId: approval.offerVersionId,
      decision: dto.decision,
      toStatus: outcome.toStatus,
      reason: note || null,
    };
  }

  /** Decide a pending offer step. `id` is the OfferApproval id. */
  async decideOffer(orgId: string, id: string, dto: OfferDecisionDto, user: AuthUser) {
    return this.submitDecision({ ...user, organizationId: orgId }, id, dto);
  }

  /**
   * An accepted offer moves the file to Pre-Hire, so it has to clear the same two
   * checks every other stage move clears: the configured pipeline order (Pre-Hire is
   * the next stage) and the Pre-Hire gate (an accepted offer on the file). A file
   * anywhere else is refused with what is missing instead of being written straight
   * to Pre-Hire.
   */
  private async assertAcceptOpensPreHire(
    tx: Prisma.TransactionClient,
    organizationId: string,
    application: { id: string; stage: string },
  ): Promise<void> {
    if (['Joined', 'Rejected', 'Withdrawn'].includes(application.stage)) {
      throw new ConflictException({
        code: 'FILE_CLOSED',
        message: `This file is ${application.stage} (closed); an accepted offer cannot move it to Pre-Hire.`,
      });
    }
    const template = await tx.pipelineTemplate.findFirst({
      where: { organizationId, isDefault: true, status: { not: 'Archived' } },
      include: {
        stages: {
          where: { status: { not: 'Archived' } },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
      },
    });
    const steps = pipelineSteps(template?.stages ?? []);
    if (steps.length) {
      const index = steps.findIndex((step) => step.name === application.stage || step.stageKey === application.stage);
      const next = index >= 0 ? steps[index + 1] : undefined;
      if (!next || next.stageKey !== 'Pre-Hire') {
        throw new ConflictException({
          code: 'OFFER_ACCEPT_STAGE_BLOCKED',
          message: `An accepted offer moves a file to Pre-Hire only from the stage just before it. This file is at ${application.stage} and its next stage is ${next ? next.name : 'none'}. Move the file forward first, then record the acceptance.`,
        });
      }
    } else if (application.stage !== 'Offer') {
      throw new ConflictException({
        code: 'OFFER_ACCEPT_STAGE_BLOCKED',
        message: `An accepted offer moves a file to Pre-Hire only from Offer. This file is at ${application.stage}.`,
      });
    }
    await assertStageGate(tx, application, 'Pre-Hire');
  }

  async updateOfferStatus(user: AuthUser, id: string, dto: UpdateOfferStatusDto) {
    const visibility = await this.applicationVisibility(user);
    const offer = await this.prisma.offer.findFirst({
      where: { id, organizationId: user.organizationId, application: visibility },
      include: { versions: { orderBy: { versionNumber: 'desc' } } },
    });

    if (!offer) throw new NotFoundException('Offer not found');

    const allowedTransitions: Record<string, string[]> = {
      Draft: ['Withdrawn'],
      'Pending Approval': ['Withdrawn'],
      Approved: ['Sent', 'Expired', 'Withdrawn'],
      Sent: ['Accepted', 'Declined', 'Expired', 'Withdrawn'],
      Accepted: [],
      Declined: [],
      Expired: [],
      Withdrawn: [],
    };
    if (dto.status === 'Sent') {
      throw new BadRequestException({ code: 'OFFER_SEND_REQUIRES_TEMPLATE', message: 'Send an offer with POST /offers/:id/send { channel, templateId }.' });
    }
    if (!allowedTransitions[offer.status]?.includes(dto.status)) {
      throw new BadRequestException(`Cannot update status from ${offer.status} to ${dto.status}`);
    }

    const currentVersion = (offer.currentVersionId ? offer.versions.find((version) => version.id === offer.currentVersionId) : null) ?? offer.versions[0];
    if (!currentVersion) {
      throw new BadRequestException('Offer has no current version');
    }
    this.assertOptimisticLock(currentVersion as unknown as OfferVersionRecord, dto);

    const currentLock = (currentVersion as { lockVersion?: number }).lockVersion;
    const result = await this.prisma.$transaction(async (tx) => {
      await lockVacancyLifecycleByApplication(tx, user.organizationId, offer.applicationId);
      if (dto.status === 'Accepted') {
        await this.assertOfferLifecycleOpen(tx, user.organizationId, offer.applicationId, 'accepted');
      }
      // B5: the version carries the state (replaces isLocked).
      if (typeof tx.offerVersion?.updateMany === 'function') {
        const moved = await tx.offerVersion.updateMany({
          where: {
            id: currentVersion.id,
            status: currentVersion.status,
            ...(typeof currentLock === 'number' ? { lockVersion: dto.expectedLockVersion ?? currentLock } : {}),
          },
          data: {
            status: dto.status,
            lockVersion: { increment: 1 },
            ...(dto.status === 'Declined' ? { declineReason: dto.reason?.trim() || DECLINED_OFFER_REASON } : {}),
          },
        });
        if (moved.count !== 1) {
          throw new ConflictException({
            code: 'OFFER_LOCK_CONFLICT',
            message: 'Offer version changed while updating status. Reload and try again.',
          });
        }
      } else {
        await tx.offerVersion.update({
          where: { id: currentVersion.id },
          data: {
            status: dto.status,
            ...(dto.status === 'Declined' ? { declineReason: dto.reason?.trim() || DECLINED_OFFER_REASON } : {}),
          },
        });
      }

      // B5 exit rule: a declined offer rejects the file with reason "Declined offer".
      if (dto.status === 'Declined') {
        const app = await tx.application.findUnique({ where: { id: offer.applicationId }, select: { stage: true } });
        if (app && !['Joined', 'Rejected', 'Withdrawn'].includes(app.stage)) {
          await tx.application.update({
            where: { id: offer.applicationId },
            data: { stage: 'Rejected', rejectionReason: DECLINED_OFFER_REASON, version: { increment: 1 } },
          });
          await tx.applicationStatusHistory.create({
            data: { applicationId: offer.applicationId, fromStage: app.stage, toStage: 'Rejected', changedById: user.userId, reason: DECLINED_OFFER_REASON },
          });
        }
      }

      await tx.offer.update({
        where: { id },
        data: { status: dto.status },
      });

      if (dto.status === 'Accepted') {
        const acceptedApp = await tx.application.findUnique({ where: { id: offer.applicationId }, select: { id: true, stage: true } });
        if (!acceptedApp) throw new NotFoundException('Application not found');
        await this.assertAcceptOpensPreHire(tx, user.organizationId, acceptedApp);
        await tx.applicationStatusHistory.create({
          data: {
            applicationId: offer.applicationId,
            toStage: 'Pre-Hire',
            changedById: user.userId,
            reason: `Offer ${offer.offerCode} accepted. Transitioned to Pre-Hire.`,
          },
        });
        await tx.application.update({
          where: { id: offer.applicationId },
          data: { stage: 'Pre-Hire' },
        });
        if (this.hiringCaseProvisioner) {
          await this.hiringCaseProvisioner.ensureForAcceptedOffer(
            tx as unknown as Parameters<HiringCaseProvisioner['ensureForAcceptedOffer']>[0],
            offer.applicationId,
            user.userId,
          );
        }
        // Meeting notes 2026-11-25 (item 4): a (re-)accepted version's start date
        // becomes the hiring case's expected joining date (only when the version has one,
        // so a manually edited date is never wiped by a dateless version).
        if (currentVersion.proposedJoiningDate) {
          await tx.hiringCase.updateMany({
            where: { applicationId: offer.applicationId },
            data: { plannedJoiningDate: currentVersion.proposedJoiningDate },
          });
        }
      }
      if (dto.reason?.trim() && typeof tx.applicationNote?.create === 'function') {
        await tx.applicationNote.create({
          data: {
            organizationId: user.organizationId,
            applicationId: offer.applicationId,
            authorId: user.userId,
            content: dto.status === 'Declined'
              ? `Candidate declined offer v${currentVersion.versionNumber}: ${dto.reason.trim()}`
              : dto.status === 'Withdrawn'
                ? `Candidate withdrew: ${dto.reason.trim()}`
                : `Offer ${dto.status.toLowerCase()}: ${dto.reason.trim()}`,
          },
        });
      }
      if (typeof (tx as { auditLog?: { create?: unknown } }).auditLog?.create === 'function') {
        await tx.auditLog.create({
          data: {
            action: 'OFFER_STATUS_UPDATE',
            actorUserId: user.userId,
            organizationId: user.organizationId,
            entityType: 'OfferVersion',
            entityId: currentVersion.id,
            result: dto.status.toUpperCase(),
            reason: dto.reason?.trim() || null,
          },
        });
      }
      return { success: true, status: dto.status };
    });

    if (['Sent', 'Accepted', 'Declined'].includes(dto.status)) {
      const application = await this.prisma.application.findUnique({
        where: { id: offer.applicationId },
        select: { primaryRecruiterId: true },
      });
      const recruiterId = application?.primaryRecruiterId ?? null;
      if (recruiterId && recruiterId !== user.userId) {
        await this.notify({
          organizationId: user.organizationId,
          recipientUserId: recruiterId,
          type: `Offer${dto.status}`,
          title: `Offer ${offer.offerCode} ${dto.status.toLowerCase()}`,
          message: `Offer ${offer.offerCode} is now ${dto.status}.`,
          entityType: 'Offer',
          entityId: offer.id,
        });
      }
    }

    return result;
  }

  // --- Mappers ---

  private mapDecisionHistory(v: OfferVersionRecord | undefined) {
    if (!v) return [];
    if (v.decisions && v.decisions.length > 0) {
      return v.decisions.map((d) => ({
        id: d.id,
        offerVersionId: v.id,
        versionNumber: v.versionNumber,
        decision: d.decision,
        fromStatus: d.fromStatus,
        toStatus: d.toStatus,
        reason: d.reason,
        decidedById: d.decidedById,
        decidedByName: d.decidedBy?.displayName ?? null,
        decidedAt: d.createdAt.toISOString(),
      }));
    }
    return [...(v.approvals ?? [])]
      .filter((a) => a.status !== 'Pending' && a.decidedAt)
      .sort((a, b) => b.decidedAt!.getTime() - a.decidedAt!.getTime())
      .map((a) => ({
        id: a.id,
        offerVersionId: v.id,
        versionNumber: v.versionNumber,
        decision: a.status === 'Approved' ? 'Approve' : v.status === 'Changes Requested' ? 'RequestChanges' : 'Reject',
        fromStatus: 'Pending Approval',
        toStatus: v.status,
        reason: a.comment ?? null,
        decidedById: a.approverUserId ?? null,
        decidedByName: a.approver?.displayName ?? null,
        decidedAt: a.decidedAt!.toISOString(),
      }));
  }

  private computeWorkflowVisibility(offer: OfferRecord, version: OfferVersionRecord | undefined) {
    const recruiter = offer.application?.primaryRecruiter ?? null;
    const manager = recruiter?.manager ?? null;
    const candidateName = offer.application?.candidate
      ? `${offer.application.candidate.firstName} ${offer.application.candidate.lastName}`.trim()
      : null;
    const pendingApproval = version?.approvals?.find((a) => a.status === 'Pending') ?? null;

    const responsibleApprover = pendingApproval
      ? {
          id: pendingApproval.approverUserId ?? manager?.id ?? null,
          name: pendingApproval.approver?.displayName ?? manager?.displayName ?? null,
          roleCode: pendingApproval.roleCode,
        }
      : manager
        ? {
            id: manager.id,
            name: manager.displayName,
            roleCode: 'HIRING_MANAGER',
          }
        : null;

    const isPending = offer.status === 'Pending Approval' || version?.status === 'Pending Approval';
    const pendingSinceDate = isPending
      ? (pendingApproval?.createdAt ?? version?.updatedAt ?? version?.createdAt ?? offer.updatedAt)
      : null;
    const pendingSince = pendingSinceDate ? pendingSinceDate.toISOString() : null;
    const pendingDurationHours = pendingSinceDate
      ? Math.max(0, Math.round(((Date.now() - pendingSinceDate.getTime()) / 3_600_000) * 10) / 10)
      : null;

    let nextActorRole: string | null = null;
    let nextActor: string | null = null;
    if (isPending) {
      nextActorRole = pendingApproval?.roleCode ?? responsibleApprover?.roleCode ?? 'OFFER_APPROVER';
      nextActor = responsibleApprover?.name ?? 'Pending offer approver';
    } else if (offer.status === 'Draft' || offer.status === 'Approved' || offer.status === 'Accepted') {
      nextActorRole = 'RECRUITER';
      nextActor = recruiter?.displayName ?? 'Responsible recruiter';
    } else if (offer.status === 'Sent') {
      nextActorRole = 'CANDIDATE';
      nextActor = candidateName || 'Candidate';
    }

    return {
      responsibleApprover,
      pendingSince,
      pendingDurationHours,
      nextActorRole,
      nextActor,
    };
  }

  private mapOfferSummary(
    offer: OfferRecord,
    disclosure: CompensationDisclosure,
    readiness: WorkflowReadinessSummary | null = null,
  ) {
    const version = (offer.currentVersionId ? offer.versions?.find((v) => v.id === offer.currentVersionId) : null) ?? offer.versions?.[0];
    const wf = this.computeWorkflowVisibility(offer, version);
    return {
      id: offer.id,
      organizationId: offer.organizationId,
      applicationId: offer.applicationId,
      vacancyId: offer.application?.vacancy?.id,
      offerCode: offer.offerCode,
      status: offer.status,
      candidateName: offer.application?.candidate
        ? `${offer.application.candidate.firstName} ${offer.application.candidate.lastName}`
        : undefined,
      positionTitle: offer.application?.vacancy?.position?.title,
      grade: offer.application?.vacancy?.vacancyRequest?.grade ?? null,
      /** M3: the job's site (branch) for band matching; siteId is an alias of branchId. */
      branchId: offer.application?.vacancy?.branchId ?? null,
      siteId: offer.application?.vacancy?.branchId ?? null,
      location: offer.application?.vacancy?.location ?? offer.application?.vacancy?.branch?.name ?? null,
      currentVersionId: offer.currentVersionId,
      currentVersion: version ? this.mapVersion(version, disclosure) : null,
      ...wf,
      readinessSummary: readiness && this.readiness ? this.readiness.toLightweight(readiness) : null,
      createdAt: offer.createdAt.toISOString(),
      updatedAt: offer.updatedAt.toISOString(),
    };
  }

  private mapOfferDetail(
    offer: OfferRecord,
    disclosure: CompensationDisclosure,
    readiness: WorkflowReadinessSummary | null = null,
  ) {
    const currentVersion = (offer.currentVersionId ? offer.versions?.find((v) => v.id === offer.currentVersionId) : null) ?? offer.versions?.[0];
    const wf = this.computeWorkflowVisibility(offer, currentVersion);
    const decisionHistory = (offer.versions ?? [])
      .flatMap((v) => this.mapDecisionHistory(v))
      .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
    return {
      id: offer.id,
      organizationId: offer.organizationId,
      applicationId: offer.applicationId,
      vacancyId: offer.application?.vacancy?.id,
      offerCode: offer.offerCode,
      status: offer.status,
      candidateName: offer.application?.candidate
        ? `${offer.application.candidate.firstName} ${offer.application.candidate.lastName}`
        : undefined,
      positionTitle: offer.application?.vacancy?.position?.title,
      grade: offer.application?.vacancy?.vacancyRequest?.grade ?? null,
      /** M3: the job's site (branch) for band matching; siteId is an alias of branchId. */
      branchId: offer.application?.vacancy?.branchId ?? null,
      siteId: offer.application?.vacancy?.branchId ?? null,
      location: offer.application?.vacancy?.location ?? offer.application?.vacancy?.branch?.name ?? null,
      currentVersionId: offer.currentVersionId,
      currentVersion: currentVersion ? this.mapVersion(currentVersion, disclosure) : null,
      versions: offer.versions?.map((v) => this.mapVersion(v, disclosure)) || [],
      ...wf,
      readinessSummary: readiness && this.readiness ? this.readiness.toLightweight(readiness) : null,
      readiness,
      decisionHistory,
      createdAt: offer.createdAt.toISOString(),
      updatedAt: offer.updatedAt.toISOString(),
    };
  }

  private mapVersion(v: OfferVersionRecord, disclosure: CompensationDisclosure) {
    const showCompensation = disclosure.viewOfferPay;
    const summary = showCompensation ? calculateOfferCompensationSummary(v.components ?? []) : null;
    const versionStampIso = (v.updatedAt ?? v.createdAt).toISOString();
    return {
      id: v.id,
      offerId: v.offerId,
      versionNumber: v.versionNumber,
      lockVersion: v.lockVersion ?? 1,
      ...(showCompensation && summary ? {
        versionStamp: versionStampIso,
        monthlyPackage: v.monthlyPackage !== null && v.monthlyPackage !== undefined ? Number(v.monthlyPackage) : null,
        annualFixed: v.annualFixed !== null && v.annualFixed !== undefined ? Number(v.annualFixed) : null,
        monthlyRecurringTotal: summary.monthlyRecurringTotal,
        annualRecurringTotal: summary.annualRecurringTotal,
        oneTimeTotal: summary.oneTimeTotal,
        compensationByCurrency: summary.byCurrency,
      } : {}),
      contractType: v.contractType,
      probationPeriod: v.probationPeriod,
      offerExpiry: v.offerExpiry ? v.offerExpiry.toISOString() : null,
      proposedJoiningDate: v.proposedJoiningDate ? v.proposedJoiningDate.toISOString() : null,
      workLocation: v.workLocation,
      workingSchedule: v.workingSchedule,
      approvalStatus: v.approvalStatus,
      status: v.status,
      sentChannel: v.sentChannel ?? null,
      sentAt: v.sentAt ? v.sentAt.toISOString() : null,
      declineReason: v.declineReason ?? null,
      ...(v.sendEvents
        ? {
            sendEvents: v.sendEvents.map((ev) => ({
              id: ev.id,
              channel: ev.channel,
              templateId: ev.templateId,
              proposedJoiningDate: ev.proposedJoiningDate ? ev.proposedJoiningDate.toISOString() : null,
              sentById: ev.sentById,
              sentAt: ev.sentAt.toISOString(),
            })),
          }
        : {}),
      /** R07: Approval-request timestamp (latest pending approval createdAt, or latest approval createdAt). */
      submittedAt: (() => {
        const pending = [...(v.approvals ?? [])]
          .filter((a) => a.status === 'Pending' && a.createdAt)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
        if (pending?.createdAt) return pending.createdAt.toISOString();
        const latest = [...(v.approvals ?? [])]
          .filter((a) => a.createdAt)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
        return latest?.createdAt ? latest.createdAt.toISOString() : null;
      })(),
      /** B5 follow-up: the approver's note (latest decided approval with a comment). */
      approverNote: (() => {
        const a = [...(v.approvals ?? [])].filter((x) => x.decidedAt && x.comment?.trim()).sort((x, y) => y.decidedAt!.getTime() - x.decidedAt!.getTime())[0];
        return a ? { byUserId: a.approverUserId, byName: a.approver?.displayName ?? null, at: a.decidedAt!.toISOString(), text: a.comment! } : null;
      })(),
      /** derived: a version is frozen once it left Draft/Pending/Changes Requested. */
      // TODO(E3): remove isLocked once Frontend reads `status` (derived, read-only).
      isLocked: !['Draft', 'Pending Approval', 'Changes Requested'].includes(v.status),
      components:
        v.components?.map((c) => ({
          id: c.id,
          type: c.type,
          name: c.name,
          ...(showCompensation ? { amount: c.amount !== null && c.amount !== undefined ? Number(c.amount) : null } : {}),
          currency: normalizeCompensationCurrency(c.currency, 'AED'),
          frequency: c.frequency ?? 'Monthly',
          isTaxable: c.isTaxable,
        })) || [],
      approvals:
        v.approvals?.map((a) => ({
          id: a.id,
          offerVersionId: a.offerVersionId,
          approverUserId: a.approverUserId,
          approverName: a.approver?.displayName,
          roleCode: a.roleCode,
          status: a.status,
          comment: a.comment,
          createdAt: a.createdAt ? a.createdAt.toISOString() : null,
          decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null,
        })) || [],
      decisionHistory: this.mapDecisionHistory(v),
      createdAt: v.createdAt.toISOString(),
      updatedAt: versionStampIso,
    };
  }
}
