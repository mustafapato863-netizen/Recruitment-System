import { JOINING_CHECK_LABELS } from '../applications/application-gates';
import { CLOSED_APPLICATION_STAGES } from '../vacancy-core/vacancy-lifecycle';
import { lockVacancyLifecycleByApplication } from '../vacancy-core/vacancy-lifecycle-lock.helper';
import {
  RECORD_ACTUAL_JOINING,
  assertCanMarkJoined,
  checkPreHireAssessmentBlock,
  compliancePlan,
  currentCaseFingerprint,
  dismissClosedApplicationTasks,
  executeJoiningTransition,
  invalidateStaleApproval,
  isPreHireAssessmentRequired,
  isResponsibleRecruiter,
  joiningTypeForRequirement,
  panelAssessmentFacts,
  parseSnapshot,
  preHireAssessmentQuery,
  resolveSnapshot,
  snapshotForNewCase,
  throwJoiningDecision,
  type JoiningExecutionTx,
} from './joining-policy';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Inject,
  Optional,
} from '@nestjs/common';
import type { Prisma } from '@recruitflow/database';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { WorkflowReadinessService } from '../applications/workflow-readiness.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { AuthUser, OutstandingHiringAction } from '@recruitflow/contracts';
import type {
  CreateHiringCaseDto,
  FinalApprovalDto,
  JoiningUpdateDto,
  UpdateComplianceDto,
  UpdatePlannedJoiningDateDto,
} from './hiring.dto';
import { AccessControlService } from '../access-control/access-control.service';
import { loadAccessProfile, reportingLineUserIds } from '../common/access/file-access';
import { UserPermissionsService, userHoldsAnyPermission } from '../common/user-permissions.service';

/** Canonical final-hiring permission plus the legacy aliases that already decide this gate. */
export const FINAL_APPROVAL_PERM_CODES = ['FINAL_HIRING_APPROVAL', 'VACANCY_APPROVE', 'OFFER_APPROVE'] as const;
/** Roles that may act on a pending FINAL_HIRING_APPROVER step. Administrator is checked separately. */
export const FINAL_APPROVER_ROLES = ['FINAL_HIRING_APPROVER', 'HIRING_MANAGER', 'HR_MANAGER', 'TALENT_MANAGER'] as const;

@Injectable()
export class HiringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() @Inject(AccessControlService) private readonly accessControl?: AccessControlService,
    @Optional() @Inject(UserPermissionsService) private readonly userPermissions?: UserPermissionsService,
    @Optional() @Inject(WorkflowReadinessService) private readonly readiness?: WorkflowReadinessService,
  ) {}

  private async applicationVisibility(user?: AuthUser) {
    return user && this.accessControl
      ? this.accessControl.getApplicationVisibilityWhere(user)
      : undefined;
  }

  /** Read-only: owners plus the current final-hire/offer approver of the file (B1 follow-up). */
  private async applicationReadVisibility(user?: AuthUser) {
    return user && this.accessControl
      ? this.accessControl.getApplicationReadVisibilityWhere(user)
      : undefined;
  }

  /**
   * LICENSE_CHECK: the hiring cases in the caller's role data scope (ownership not required).
   * Null when the caller doesn't hold LICENSE_CHECK.
   */
  private async licenseScope(user?: AuthUser): Promise<Prisma.ApplicationWhereInput | null> {
    if (!user || !this.accessControl) return null;
    const profile = await loadAccessProfile(this.prisma, user);
    if (!profile.permissions.includes('LICENSE_CHECK')) return null;
    if (profile.isOversight || profile.permissions.includes('APPLICATION_VIEW')) {
      return this.accessControl.getApplicationScopeWhere(user);
    }
    return licenseAssignmentWhere(user.userId, user.organizationId);
  }

  private async userHas(user: AuthUser, code: string): Promise<boolean> {
    return (await loadAccessProfile(this.prisma, user)).permissions.includes(code);
  }

  /** Capability check. Uses the permissions service when it is injected, otherwise the access profile. */
  private async hasCapability(user: AuthUser, organizationId: string, code: string): Promise<boolean> {
    if (this.userPermissions) return this.userPermissions.hasPermission(user.userId, organizationId, code);
    if (typeof this.prisma.user?.findFirst !== 'function') return false;
    return this.userHas({ ...user, organizationId }, code);
  }

  private async canActAsFinalApprover(orgId: string, user: AuthUser): Promise<boolean> {
    const roles = user.roleCodes ?? [];
    if (roles.includes('ADMINISTRATOR')) return true;
    if (roles.some((role) => (FINAL_APPROVER_ROLES as readonly string[]).includes(role))) return true;
    if (this.userPermissions) {
      return userHoldsAnyPermission(this.userPermissions, user.userId, orgId, FINAL_APPROVAL_PERM_CODES);
    }
    for (const code of FINAL_APPROVAL_PERM_CODES) {
      if (await this.hasCapability(user, orgId, code)) return true;
    }
    return false;
  }

  private async primaryRecruiterId(hiringCase: {
    applicationId: string;
    application?: { primaryRecruiterId?: string | null } | null;
  }): Promise<string | null> {
    if (hiringCase.application && Object.prototype.hasOwnProperty.call(hiringCase.application, 'primaryRecruiterId')) {
      return hiringCase.application.primaryRecruiterId ?? null;
    }
    if (typeof this.prisma.application?.findUnique !== 'function') return null;
    const application = await this.prisma.application.findUnique({
      where: { id: hiringCase.applicationId },
      select: { primaryRecruiterId: true },
    });
    return application?.primaryRecruiterId ?? null;
  }

  /** Active users who hold a final-approver role or one of the final-approval permissions. */
  private async findFinalApprovers(orgId: string): Promise<Array<{ id: string }>> {
    if (typeof this.prisma.user?.findMany !== 'function') return [];
    return this.prisma.user.findMany({
      where: {
        organizationId: orgId,
        status: 'Active',
        userRoles: {
          some: {
            role: {
              status: 'Active',
              OR: [
                { code: { in: [...FINAL_APPROVER_ROLES] } },
                { permissions: { some: { permission: { code: { in: [...FINAL_APPROVAL_PERM_CODES] }, status: 'Active' } } } },
              ],
            },
          },
        },
      },
      select: { id: true },
    });
  }

  /** Normal visibility OR, for LICENSE_CHECK holders, their data scope. */
  private withLicense(visibility: Prisma.ApplicationWhereInput | undefined, license: Prisma.ApplicationWhereInput | null) {
    if (!visibility) return undefined;
    return license ? { OR: [visibility, license] } : visibility;
  }

  /** True when LICENSE_CHECK is the caller's only hiring access (no APPLICATION_VIEW / approval permissions, not oversight). */
  private async isLicenseOnly(user?: AuthUser): Promise<boolean> {
    if (!user) return false;
    const profile = await loadAccessProfile(this.prisma, user);
    if (profile.isOversight || !profile.permissions.includes('LICENSE_CHECK')) return false;
    return !['APPLICATION_VIEW', 'APPROVE_OFFERS', 'FINAL_HIRING_APPROVAL'].some((c) => profile.permissions.includes(c));
  }

  /** Final approval does not open the rest of the file. Oversight and file owners are unchanged. */
  private async isFinalApproverOnly(user?: AuthUser): Promise<boolean> {
    if (!user) return false;
    const profile = await loadAccessProfile(this.prisma, user);
    if (profile.isOversight || !profile.permissions.includes('FINAL_HIRING_APPROVAL')) return false;
    return !['APPLICATION_VIEW', 'CANDIDATE_VIEW', 'LICENSE_CHECK', 'APPROVE_OFFERS'].some((c) => profile.permissions.includes(c));
  }

  async createHiringCase(organizationId: string, dto: CreateHiringCaseDto, user: AuthUser) {
    const offerFile = await this.prisma.offer.findFirst({ where: { id: dto.offerId, organizationId }, select: { applicationId: true } });
    if (offerFile && this.accessControl) await this.accessControl.assertApplicationAccess(user, offerFile.applicationId);
    const visibility = await this.applicationVisibility(user);
    const offer = await this.prisma.offer.findFirst({
      where: { id: dto.offerId, organizationId, ...(visibility ? { application: visibility } : {}) },
      include: {
        application: { include: { vacancy: { include: { position: { select: { metadata: true } } } } } },
        // Meeting notes 2026-11-25 (item 4): the accepted version's start date becomes the expected joining date.
        versions: { where: { status: 'Accepted' }, orderBy: { versionNumber: 'desc' }, take: 1, select: { proposedJoiningDate: true } },
      },
    });

    if (!offer) {
      throw new NotFoundException('Offer not found');
    }

    if (offer.status !== 'Accepted') {
      throw new BadRequestException('Offer must be Accepted to create a hiring case');
    }

    const existingCase = await this.prisma.hiringCase.findFirst({
      where: { applicationId: offer.applicationId, organizationId },
    });

    if (existingCase) {
      return existingCase;
    }

    const snapshot = snapshotForNewCase(offer.application.vacancy.position?.metadata);
    const acceptedVersion = offer.versions[0] ?? null;
    const hiringCase = await this.prisma.$transaction(async (tx) => {
      const verified = await tx.joiningCheck.findMany({ where: { applicationId: offer.applicationId, verified: true } });
      const created = await tx.hiringCase.create({
        data: {
          organizationId,
          applicationId: offer.applicationId,
          offerId: offer.id,
          status: 'Pending Compliance',
          ownerUserId: user.userId,
          // Meeting notes 2026-11-25 (item 4): expected joining date from the accepted offer.
          plannedJoiningDate: acceptedVersion?.proposedJoiningDate ?? null,
          requirementSnapshot: snapshot as unknown as Prisma.InputJsonValue,
          complianceRequirements: {
            create: compliancePlan(snapshot).map((item) => {
              const checkType = joiningTypeForRequirement(item);
              const row = checkType ? verified.find((check) => check.type === checkType) : undefined;
              return {
                ...item,
                status: row ? 'Verified' : 'Pending',
                ...(row?.verifiedAt ? { verifiedAt: row.verifiedAt } : {}),
                ...(row?.verifiedById ? { verifiedById: row.verifiedById } : {}),
                ...(row?.expiryDate ? { expiryDate: row.expiryDate } : {}),
                ...(row?.documentId ? { documentId: row.documentId } : {}),
              };
            }),
          },
          approvals: {
            create: [{ roleCode: 'FINAL_HIRING_APPROVER', status: 'Pending' }],
          },
        },
      });

      await tx.application.update({
        where: { id: offer.applicationId },
        data: { stage: 'Pre-Hire' },
      });

      await tx.applicationStatusHistory.create({
        data: {
          applicationId: offer.applicationId,
          fromStage: offer.application.stage,
          toStage: 'Pre-Hire',
          changedById: user.userId,
          reason: 'Hiring case created',
        },
      });

      return created;
    });

    this.auditService.log({
      organizationId,
      actorUserId: user.userId,
      action: 'Create Hiring Case',
      entityType: 'HiringCase',
      entityId: hiringCase.id,
      result: 'Success',
    });

    return hiringCase;
  }

  async getMetrics(organizationId: string, user?: AuthUser) {
    const visibility = await this.applicationVisibility(user);
    const counts = await this.prisma.hiringCase.groupBy({
      by: ['status'],
      where: { organizationId, ...(visibility ? { application: visibility } : {}) },
      _count: { _all: true },
    });

    return counts.reduce((acc, curr) => {
      acc[curr.status] = curr._count._all;
      return acc;
    }, {} as Record<string, number>);
  }

  async listHiringCases(organizationId: string, status?: string, user?: AuthUser, applicationId?: string) {
    const visibility = this.withLicense(await this.applicationVisibility(user), await this.licenseScope(user));
    const cases = await this.prisma.hiringCase.findMany({
      where: { organizationId, ...(status ? { status } : {}), ...(applicationId ? { applicationId } : {}), ...(visibility ? { application: visibility } : {}) },
      include: {
        application: {
          include: { candidate: true, vacancy: { include: { position: true, branch: true } } }
        },
        complianceRequirements: {
          include: { verifier: true },
        },
      },
      orderBy: { createdAt: 'desc' }
    });

    if (await this.isLicenseOnly(user)) return cases.map(licenseView);
    if (await this.isFinalApproverOnly(user)) return cases.map((c) => finalApproverView(c));
    // Meeting notes 2026-11-25 (item 6): targets status = the NewJoinerTargets task
    // created when the case reached Joined (Open/In Progress → Pending, Completed → Done).
    const targetsTasks = await this.prisma.task.findMany({
      where: { organizationId, type: 'NewJoinerTargets', entityType: 'HiringCase', entityId: { in: cases.map((c) => c.id) } },
      select: { entityId: true, status: true },
    });
    const targetsStatus = new Map<string, 'Pending' | 'Done'>();
    for (const task of targetsTasks) {
      if (!task.entityId) continue;
      targetsStatus.set(task.entityId, task.status === 'Completed' ? 'Done' : 'Pending');
    }
    const readinessMap =
      this.readiness && cases.length > 0
        ? await this.readiness.computeBatchForApplications(
            organizationId,
            cases.map((c) => c.applicationId),
          )
        : null;
    return cases.map(c => {
      const totalItems = c.complianceRequirements.length;
      const completedItems = c.complianceRequirements.filter(
        req => req.status === 'Verified' || req.status === 'Not Required'
      ).length;
      const appReadiness = readinessMap?.get(c.applicationId);

      return {
        id: c.id,
        organizationId: c.organizationId,
        applicationId: c.applicationId,
        offerId: c.offerId,
        status: c.status,
        plannedJoiningDate: c.plannedJoiningDate?.toISOString() ?? null,
        actualJoiningDate: c.actualJoiningDate?.toISOString() ?? null,
        // Meeting notes 2026-11-25 (item 6): reporting cycle recorded at Joined.
        reportingCycle: c.reportingCycle ?? null,
        newJoinerTargetsStatus: targetsStatus.get(c.id) ?? null,
        ownerUserId: c.ownerUserId,
        candidateName: `${c.application.candidate.firstName} ${c.application.candidate.lastName}`,
        positionTitle: c.application.vacancy.position.title,
        branchName: c.application.vacancy.branch.name,
        approvedHeadcount: c.application.vacancy.approvedHeadcount,
        joinedHeadcount: c.application.vacancy.joinedHeadcount,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
        completedItems,
        totalItems,
        readinessSummary: appReadiness && this.readiness ? this.readiness.toLightweight(appReadiness) : null,
        complianceRequirements: c.complianceRequirements.map(req => ({
          ...req,
          verifiedBy: req.verifier ? req.verifier.displayName : null,
          verifiedAt: req.verifiedAt?.toISOString() ?? null,
          expiryDate: req.expiryDate?.toISOString() ?? null,
          createdAt: req.createdAt.toISOString(),
          updatedAt: req.updatedAt.toISOString(),
        })),
      };
    });
  }

  async getHiringCase(organizationId: string, id: string, user?: AuthUser) {
    const visibility = this.withLicense(await this.applicationReadVisibility(user), await this.licenseScope(user));
    const hiringCase = await this.prisma.hiringCase.findFirst({
      where: { id, organizationId, ...(visibility ? { application: visibility } : {}) },
      include: {
        complianceRequirements: { include: { verifier: true, owner: true } },
        approvals: { include: { approver: true } },
        postponements: { include: { postponedBy: true }, orderBy: { createdAt: 'desc' } },
        application: {
          include: {
            candidate: true,
            primaryRecruiter: { select: { displayName: true } },
            vacancy: { include: { position: true, branch: true, primaryRecruiter: { select: { displayName: true } } } },
          },
        },
      },
    });

    if (!hiringCase) {
      throw new NotFoundException('Hiring case not found');
    }
    const assessmentInterviews = typeof this.prisma.interview?.findMany === 'function'
      ? await this.prisma.interview.findMany({
        where: { applicationId: hiringCase.applicationId, ...preHireAssessmentQuery.where },
        select: preHireAssessmentQuery.select,
      })
      : undefined;
    const assessmentRequired = assessmentInterviews !== undefined
      ? await isPreHireAssessmentRequired(this.prisma, organizationId, {
        positionMetadata: hiringCase.application.vacancy.position?.metadata,
        complianceRequirements: hiringCase.complianceRequirements,
        assessmentInterviews,
      })
      : true;
    if (await this.isLicenseOnly(user)) return licenseView(hiringCase);
    if (await this.isFinalApproverOnly(user)) return finalApproverView(hiringCase, assessmentInterviews, assessmentRequired);
    const seeSalary = user ? await this.userHas(user, 'VIEW_CURRENT_SALARY') : false;

    // Meeting notes 2026-11-25 (item 6): targets status for this case.
    const targetsTask = await this.prisma.task.findFirst({
      where: { organizationId, type: 'NewJoinerTargets', entityType: 'HiringCase', entityId: hiringCase.id },
      select: { status: true },
      orderBy: { createdAt: 'desc' },
    });

    const outstandingActions = buildOutstandingActions(hiringCase, assessmentInterviews, assessmentRequired);
    const readiness = this.readiness
      ? await this.readiness.evaluateForApplication(organizationId, hiringCase.applicationId)
      : null;

    return {
      ...hiringCase,
      createdAt: hiringCase.createdAt.toISOString(),
      updatedAt: hiringCase.updatedAt.toISOString(),
      candidateName: `${hiringCase.application.candidate.firstName} ${hiringCase.application.candidate.lastName}`,
      positionTitle: hiringCase.application.vacancy.position.title,
      branchName: hiringCase.application.vacancy.branch.name,
      approvedHeadcount: hiringCase.application.vacancy.approvedHeadcount,
      joinedHeadcount: hiringCase.application.vacancy.joinedHeadcount,
      plannedJoiningDate: hiringCase.plannedJoiningDate?.toISOString() ?? null,
      actualJoiningDate: hiringCase.actualJoiningDate?.toISOString() ?? null,
      // Meeting notes 2026-11-25 (item 6): reporting cycle recorded at Joined.
      reportingCycle: hiringCase.reportingCycle ?? null,
      newJoinerTargetsStatus: targetsTask ? (targetsTask.status === 'Completed' ? 'Done' : 'Pending') : null,
      outstandingActions,
      readiness,
      readinessSummary: readiness && this.readiness ? this.readiness.toLightweight(readiness) : null,
      postponements: ((hiringCase as { postponements?: Array<{ id: string; previousDate: Date | null; newDate: Date; reason: string | null; postponedBy?: { displayName: string } | null; createdAt: Date }> }).postponements ?? []).map((p) => ({
        id: p.id,
        previousDate: p.previousDate?.toISOString() ?? null,
        newDate: p.newDate.toISOString(),
        reason: p.reason ?? null,
        postponedByName: p.postponedBy?.displayName ?? null,
        createdAt: p.createdAt.toISOString(),
      })),
      complianceRequirements: hiringCase.complianceRequirements.map(req => ({
         ...req,
         ownerName: (req as { owner?: { displayName: string } | null }).owner?.displayName ?? null,
         expiryDate: req.expiryDate?.toISOString() ?? null,
         verifiedAt: req.verifiedAt?.toISOString() ?? null,
      })),
      approvals: hiringCase.approvals.map(app => ({
        ...app,
        decidedAt: app.decidedAt?.toISOString() ?? null,
        approverName: app.approver ? app.approver.displayName : null,
      })),
      application: seeSalary ? hiringCase.application : omitCandidateSalary(hiringCase.application),
    };
  }

  async updateCompliance(organizationId: string, caseId: string, reqId: string, dto: UpdateComplianceDto, user: AuthUser) {
    const license = await this.licenseScope(user);
    const visibility = this.withLicense(await this.applicationVisibility(user), license);
    const requirement = await this.prisma.complianceRequirement.findFirst({
      where: { id: reqId, hiringCaseId: caseId, hiringCase: { organizationId, ...(visibility ? { application: visibility } : {}) } },
      include: { hiringCase: { select: { applicationId: true } } },
    });

    if (!requirement) {
      throw new NotFoundException('Compliance requirement not found');
    }
    // LICENSE_CHECK alone only verifies license requirements; other items stay with CANDIDATE_EDIT.
    if (license && requirement.type !== 'License' && !(await this.userHas(user, 'CANDIDATE_EDIT'))) {
      throw new ForbiddenException({ code: 'LICENSE_CHECK_SCOPE', message: 'LICENSE_CHECK only covers license requirements.' });
    }

    const data: Prisma.ComplianceRequirementUpdateInput = {
      status: dto.status,
      ...(dto.expiryDate !== undefined ? { expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : null } : {}),
      ...(dto.verificationNote !== undefined ? { verificationNote: dto.verificationNote?.trim() || null } : {}),
      ...(dto.ownerUserId !== undefined ? (dto.ownerUserId ? { owner: { connect: { id: dto.ownerUserId } } } : { owner: { disconnect: true } }) : {}),
    };

    if (dto.status === 'Verified') {
      data.verifiedAt = new Date();
      data.verifier = { connect: { id: user.userId } };
    }

    const applicationId = requirement.hiringCase.applicationId;
    let invalidated = false;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.complianceRequirement.update({ where: { id: reqId }, data });
      const checkType = joiningTypeForRequirement(requirement);
      if (checkType) {
        const verified = dto.status === 'Verified';
        const expiryDate = dto.expiryDate ? new Date(dto.expiryDate) : null;
        await tx.joiningCheck.upsert({
          where: { applicationId_type: { applicationId, type: checkType } },
          create: { applicationId, type: checkType, verified, verifiedById: verified ? user.userId : null, verifiedAt: verified ? new Date() : null, expiryDate },
          update: { verified, verifiedById: verified ? user.userId : null, verifiedAt: verified ? new Date() : null, expiryDate },
        });
      }
      invalidated = await invalidateStaleApproval(tx, applicationId);
      return row;
    });
    if (invalidated) {
      this.auditService.log({ organizationId, actorUserId: user.userId, action: 'HIRING_APPROVAL_INVALIDATED', entityType: 'HiringCase', entityId: caseId, result: 'Success', reason: 'Compliance changed after final approval.' });
    }

    this.auditService.log({
      organizationId,
      actorUserId: user.userId,
      action: 'Update Compliance',
      entityType: 'ComplianceRequirement',
      entityId: reqId,
      result: 'Success',
    });

    return updated;
  }

  async submitForFinalApproval(organizationId: string, caseId: string, user: AuthUser) {
    const visibility = await this.applicationVisibility(user);
    const hiringCase = await this.prisma.hiringCase.findFirst({
      where: { id: caseId, organizationId, ...(visibility ? { application: visibility } : {}) },
      include: {
        complianceRequirements: true,
        application: { include: { joiningChecks: true, vacancy: { include: { position: { select: { metadata: true } } } } } },
      },
    });

    if (!hiringCase) throw new NotFoundException('Hiring case not found');

    if (hiringCase.status !== 'Pending Compliance' && hiringCase.status !== 'In Progress') {
      throw new BadRequestException('Hiring case is not pending compliance');
    }

    // Unit mocks omit the application. A loaded file uses the job snapshot instead of the legacy checklist.
    const application = hiringCase.application as typeof hiringCase.application | undefined;
    const joiningChecks = application?.joiningChecks;
    if (joiningChecks) {
      const snapshot = resolveSnapshot(hiringCase.requirementSnapshot, application?.vacancy?.position?.metadata);
      const absent = snapshot.checks.filter((type) => !joiningChecks.some((check) => check.type === type && check.verified === true));
      if (absent.length) {
        throw new ConflictException({
          code: 'GATE_JOINING_CHECKS_INCOMPLETE',
          message: `Joined needs the job's required checks verified. Missing: ${absent.map((type) => JOINING_CHECK_LABELS[type]).join(', ')}.`,
          missing: absent,
          gate: 'joining-checks',
        });
      }
      if (snapshot.checks.includes('SCFHS_LICENCE')) {
        const licence = joiningChecks.find((check) => check.type === 'SCFHS_LICENCE');
        if (snapshot.profile === 'clinical' && !licence?.expiryDate) {
          throw new ConflictException({
            code: 'LICENCE_EXPIRY_REQUIRED',
            message: 'A clinical hire needs a valid SCFHS licence expiry before joining.',
            missing: ['SCFHS licence expiry'],
            gate: 'licence-expiry',
          });
        }
        if (licence?.expiryDate && new Date(licence.expiryDate).toISOString().slice(0, 10) < new Date().toISOString().slice(0, 10)) {
          throw new ConflictException({
            code: 'LICENCE_EXPIRED',
            message: 'The required SCFHS licence is expired. Renew it before final approval.',
            missing: ['SCFHS licence expiry'],
            gate: 'licence-expiry',
          });
        }
      }
    } else {
      const allVerified = hiringCase.complianceRequirements
        .filter(req => req.isRequired)
        .every(req => req.status === 'Verified' || req.status === 'Not Required');

      if (!allVerified) {
        throw new BadRequestException('Not all required compliance checks are verified');
      }
    }

    if (typeof this.prisma.interview?.findMany === 'function') {
      const assessmentInterviews = await this.prisma.interview.findMany({
        where: { applicationId: hiringCase.applicationId, ...preHireAssessmentQuery.where },
        select: preHireAssessmentQuery.select,
      });
      const assessmentRequired = await isPreHireAssessmentRequired(this.prisma, organizationId, {
        positionMetadata: application?.vacancy?.position?.metadata,
        complianceRequirements: hiringCase.complianceRequirements,
        assessmentInterviews,
      });
      const assessmentBlock = checkPreHireAssessmentBlock(
        panelAssessmentFacts(assessmentInterviews),
        assessmentRequired,
      );
      if (assessmentBlock) {
        throwJoiningDecision(assessmentBlock);
      }
    }

    // Ticket 16: resolve the submitter's active reporting manager when available and
    // perform the status update + approval task creation atomically in one transaction.
    let assignedManagerId: string | null = null;
    if (typeof this.prisma.user?.findFirst === 'function') {
      const submitter = await this.prisma.user.findFirst({
        where: { id: user.userId, organizationId },
        select: { managerId: true },
      });
      const candidateManagerId = submitter?.managerId ?? null;
      if (candidateManagerId && candidateManagerId !== user.userId) {
        const activeMgr = await this.prisma.user.findFirst({
          where: { id: candidateManagerId, organizationId, status: 'Active' },
          select: { id: true },
        });
        if (activeMgr) assignedManagerId = activeMgr.id;
      }
    }

    const updated = typeof this.prisma.$transaction === 'function'
      ? await this.prisma.$transaction(async (tx) => {
          const row = await tx.hiringCase.update({
            where: { id: caseId },
            data: { status: 'Pending Final Approval', submittedById: user.userId },
          });
          if (tx.hiringCaseApproval) {
            const pending = await tx.hiringCaseApproval.findFirst({ where: { hiringCaseId: caseId, status: 'Pending' } });
            if (!pending) {
              await tx.hiringCaseApproval.create({
                data: {
                  hiringCaseId: caseId,
                  roleCode: 'FINAL_HIRING_APPROVER',
                  status: 'Pending',
                  ...(assignedManagerId ? { approverUserId: assignedManagerId } : {}),
                },
              });
            } else if (assignedManagerId && !pending.approverUserId) {
              await tx.hiringCaseApproval.update({
                where: { id: pending.id },
                data: { approverUserId: assignedManagerId },
              });
            }
          }
          if (tx.task?.create && assignedManagerId) {
            await tx.task.create({
              data: {
                organizationId,
                assigneeUserId: assignedManagerId,
                createdById: user.userId,
                type: 'FinalApprovalReview',
                title: `Final hiring approval: case ${caseId}`,
                description: `Review Pre-Hire assessment & compliance before authorizing joining: /hires/${caseId}`,
                priority: 'High',
                status: 'Open',
                entityType: 'HiringCase',
                entityId: caseId,
              },
            });
          }
          return row;
        })
      : await (async () => {
          const row = await this.prisma.hiringCase.update({
            where: { id: caseId },
            data: { status: 'Pending Final Approval', submittedById: user.userId },
          });
          const approvalStore = this.prisma.hiringCaseApproval;
          if (approvalStore) {
            const pending = await approvalStore.findFirst({ where: { hiringCaseId: caseId, status: 'Pending' } });
            if (!pending) {
              await approvalStore.create({
                data: {
                  hiringCaseId: caseId,
                  roleCode: 'FINAL_HIRING_APPROVER',
                  status: 'Pending',
                  ...(assignedManagerId ? { approverUserId: assignedManagerId } : {}),
                },
              });
            }
          }
          if (this.prisma.task?.create && assignedManagerId) {
            await this.prisma.task.create({
              data: {
                organizationId,
                assigneeUserId: assignedManagerId,
                createdById: user.userId,
                type: 'FinalApprovalReview',
                title: `Final hiring approval: case ${caseId}`,
                description: `Review Pre-Hire assessment & compliance before authorizing joining: /hires/${caseId}`,
                priority: 'High',
                status: 'Open',
                entityType: 'HiringCase',
                entityId: caseId,
              },
            });
          }
          return row;
        })();

    await this.findFinalApprovers(organizationId);

    await this.auditService.log({
      organizationId,
      actorUserId: user.userId,
      action: 'Submit Hiring Case For Final Approval',
      entityType: 'HiringCase',
      entityId: caseId,
      result: 'Success',
    });

    return { success: true, status: updated.status };
  }

  async getFinalApprovalInbox(organizationId: string, user?: AuthUser) {
    const visibility = await this.applicationReadVisibility(user);
    const cases = await this.prisma.hiringCase.findMany({
      where: { organizationId, status: 'Pending Final Approval', ...(visibility ? { application: visibility } : {}) },
      include: {
        complianceRequirements: { include: { owner: true } },
        application: {
          include: {
            candidate: true,
            primaryRecruiter: { select: { displayName: true } },
            vacancy: { include: { position: true, branch: true, primaryRecruiter: { select: { displayName: true } } } },
          },
        },
        approvals: { where: { status: 'Pending' }, include: { approver: { select: { displayName: true } } } },
      }
    });

    const roles = user?.roleCodes ?? [];
    const teamScoped = Boolean(user) && !roles.includes('ADMINISTRATOR') && !roles.includes('FINAL_HIRING_APPROVER');
    const teamIds = teamScoped && user
      ? await reportingLineUserIds(this.prisma, organizationId, user.userId)
      : null;
    const visible = cases.filter((hiringCase) => {
      // Ticket 16: never show self-submitted or self-owned cases in the final approval inbox.
      if (
        user &&
        (hiringCase.submittedById === user.userId ||
          hiringCase.ownerUserId === user.userId ||
          hiringCase.application.primaryRecruiterId === user.userId)
      ) {
        return false;
      }
      if (teamIds === null) return true;
      const named = hiringCase.approvals.some((approval) => approval.approverUserId === user?.userId);
      return named || (hiringCase.application.primaryRecruiterId !== null && teamIds.includes(hiringCase.application.primaryRecruiterId));
    });

    const readinessMap =
      this.readiness && visible.length > 0
        ? await this.readiness.computeBatchForApplications(
            organizationId,
            visible.map((c) => c.applicationId),
          )
        : null;

    return visible.map(c => {
      const appReadiness = readinessMap?.get(c.applicationId);
      return {
        id: c.id,
        applicationId: c.applicationId,
        candidateName: `${c.application.candidate.firstName} ${c.application.candidate.lastName}`,
        positionTitle: c.application.vacancy.position.title,
        branchName: c.application.vacancy.branch.name,
        status: c.status,
        // Meeting notes 2026-11-25 (item 4): approvers see the expected joining date.
        plannedJoiningDate: c.plannedJoiningDate ? c.plannedJoiningDate.toISOString() : null,
        outstandingActions: buildOutstandingActions(c),
        readinessSummary: appReadiness && this.readiness ? this.readiness.toLightweight(appReadiness) : null,
      };
    });
  }

  async decideFinalApproval(organizationId: string, caseId: string, dto: FinalApprovalDto, user: AuthUser) {
    const visibility = await this.applicationReadVisibility(user);
    const hiringCase = await this.prisma.hiringCase.findFirst({
      where: { id: caseId, organizationId, ...(visibility ? { application: visibility } : {}) },
      include: { approvals: true }
    });

    if (!hiringCase) throw new NotFoundException('Hiring case not found');
    if (hiringCase.status !== 'Pending Final Approval') {
      throw new BadRequestException('Hiring case is not pending final approval');
    }

    const approval = hiringCase.approvals.find(
      (a) => a.roleCode === 'FINAL_HIRING_APPROVER' && a.status === 'Pending',
    );
    if (!approval) throw new BadRequestException('No pending final approval found');

    // Ticket 16: prevent self-approval even for multi-role users or ADMINISTRATOR.
    const caseRecruiterId = await this.primaryRecruiterId(hiringCase as {
      applicationId: string;
      application?: { primaryRecruiterId?: string | null } | null;
    });
    if (
      hiringCase.submittedById === user.userId ||
      hiringCase.ownerUserId === user.userId ||
      (caseRecruiterId && caseRecruiterId === user.userId)
    ) {
      throw new ForbiddenException({
        code: 'SELF_APPROVAL_FORBIDDEN',
        message: 'You cannot decide final hiring approval for a case you submitted or own.',
      });
    }

    let isAuthorized =
      approval.approverUserId === user.userId ||
      user.roleCodes.includes(approval.roleCode) ||
      user.roleCodes.includes('ADMINISTRATOR');
    if (!isAuthorized && approval.roleCode === 'FINAL_HIRING_APPROVER') {
      isAuthorized = await this.canActAsFinalApprover(organizationId, user);
    }
    if (!isAuthorized) {
      throw new ForbiddenException('Not authorized to decide this approval');
    }

    const holdsStepRole = user.roleCodes.includes(approval.roleCode);
    if (approval.approverUserId !== user.userId && !user.roleCodes.includes('ADMINISTRATOR') && !holdsStepRole) {
      const teamIds = await reportingLineUserIds(this.prisma, organizationId, user.userId);
      if (teamIds !== null) {
        if (!caseRecruiterId || !teamIds.includes(caseRecruiterId)) {
          throw new ForbiddenException('This approval is outside your reporting line');
        }
      }
    }

    const status = dto.decision === 'Approve' ? 'Approved' : 'Rejected';
    if (dto.decision === 'Approve' && typeof this.prisma.interview?.findMany === 'function') {
      const assessmentInterviews = await this.prisma.interview.findMany({
        where: { applicationId: hiringCase.applicationId, ...preHireAssessmentQuery.where },
        select: preHireAssessmentQuery.select,
      });
      const appMeta = typeof this.prisma.application?.findFirst === 'function'
        ? await this.prisma.application.findFirst({
            where: { id: hiringCase.applicationId, organizationId },
            select: {
              vacancy: { select: { position: { select: { metadata: true } } } },
              hiringCase: { select: { complianceRequirements: { select: { type: true, name: true, isRequired: true } } } },
            },
          })
        : null;
      const assessmentRequired = await isPreHireAssessmentRequired(this.prisma, organizationId, {
        positionMetadata: appMeta?.vacancy?.position?.metadata,
        complianceRequirements: appMeta?.hiringCase?.complianceRequirements,
        assessmentInterviews,
      });
      const assessmentBlock = checkPreHireAssessmentBlock(
        panelAssessmentFacts(assessmentInterviews),
        assessmentRequired,
      );
      if (assessmentBlock) {
        throwJoiningDecision(assessmentBlock);
      }
    }

    const fingerprint = dto.decision === 'Approve'
      ? await currentCaseFingerprint(this.prisma, hiringCase.applicationId, organizationId)
      : null;
    await this.prisma.$transaction(async (tx) => {
      await lockVacancyLifecycleByApplication(tx, organizationId, hiringCase.applicationId);
      if (dto.decision === 'Approve') {
        const lockedApp = await tx.application.findFirst({
          where: { id: hiringCase.applicationId, organizationId },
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
        if (!lockedApp) throw new NotFoundException('Application not found.');
        if (lockedApp.vacancy?.vacancyRequest?.status === 'Cancelled') {
          throw new ConflictException({
            code: 'REQUISITION_CANCELLED',
            message: 'This requisition is cancelled; final hiring approval cannot proceed.',
          });
        }
        if (lockedApp.vacancy?.status === 'Closed') {
          throw new ConflictException({
            code: 'JOB_NOT_EDITABLE',
            message: 'This job is closed; final hiring approval cannot proceed.',
          });
        }
        if (CLOSED_APPLICATION_STAGES.includes(lockedApp.stage)) {
          throw new ConflictException({
            code: 'FILE_CLOSED',
            message: `This file is ${lockedApp.stage} (closed); final hiring approval cannot proceed.`,
          });
        }
      }
      if (typeof tx.hiringCaseApproval?.updateMany === 'function') {
        const claimed = await tx.hiringCaseApproval.updateMany({
          where: { id: approval.id, status: 'Pending' },
          data: {
            status,
            comment: dto.comment,
            approverUserId: user.userId,
            decidedAt: new Date(),
            decisionFingerprint: fingerprint,
            invalidatedAt: null,
          },
        });
        if (claimed.count !== 1) {
          throw new ConflictException({
            code: 'APPROVAL_ALREADY_DECIDED',
            message: 'This final hiring approval has already been decided.',
          });
        }
      } else {
        await tx.hiringCaseApproval.update({
          where: { id: approval.id },
          data: {
            status,
            comment: dto.comment,
            approverUserId: user.userId,
            decidedAt: new Date(),
            decisionFingerprint: fingerprint,
            invalidatedAt: null,
          },
        });
      }

      if (typeof tx.hiringCase?.updateMany === 'function') {
        const caseClaimed = await tx.hiringCase.updateMany({
          where: { id: caseId, status: 'Pending Final Approval' },
          data: {
            status: dto.decision === 'Approve' ? 'Awaiting Joining' : 'Withdrawn',
            approvalFingerprint: fingerprint,
          },
        });
        if (caseClaimed.count !== 1) {
          throw new ConflictException({
            code: 'APPROVAL_ALREADY_DECIDED',
            message: 'This final hiring approval has already been decided.',
          });
        }
      } else {
        await tx.hiringCase.update({
          where: { id: caseId },
          data: {
            status: dto.decision === 'Approve' ? 'Awaiting Joining' : 'Withdrawn',
            approvalFingerprint: fingerprint,
          },
        });
      }
      if (typeof tx.task?.updateMany === 'function') {
        await tx.task.updateMany({
          where: { organizationId, entityType: 'HiringCase', entityId: caseId, type: 'FinalApprovalReview', status: 'Open' },
          data: { status: 'Completed', completedAt: new Date(), completedById: user.userId },
        });
      }
    });

    await this.auditService.log({
      organizationId,
      actorUserId: user.userId,
      action: 'Decide Hiring Case Final Approval',
      entityType: 'HiringCaseApproval',
      entityId: approval.id,
      result: 'Success',
      reason: dto.comment,
    });

    return { success: true };
  }

  async confirmJoining(
    organizationId: string,
    caseId: string,
    dto: JoiningUpdateDto,
    user: AuthUser,
    opts?: { requirePostponeReason?: boolean },
  ) {
    const visibility = await this.applicationVisibility(user);
    const hiringCase = await this.prisma.hiringCase.findFirst({
      where: { id: caseId, organizationId, ...(visibility ? { application: visibility } : {}) },
      include: { application: { include: { vacancy: true } } },
    });

    if (!hiringCase) throw new NotFoundException({ code: 'WRONG_ORGANIZATION', message: 'Hiring case not found.' });

    const profile = await loadAccessProfile(this.prisma, user);
    const actor = { userId: profile.userId, organizationId: profile.organizationId, permissions: profile.permissions };
    if (!profile.permissions.includes(RECORD_ACTUAL_JOINING)) {
      throw new ForbiddenException({ code: 'JOINING_PERMISSION_REQUIRED', message: 'Recording actual joining needs the RECORD_ACTUAL_JOINING permission. Final hiring approval does not include it.' });
    }
    if (profile.organizationId !== organizationId) {
      throw new NotFoundException({ code: 'WRONG_ORGANIZATION', message: 'Hiring case not found.' });
    }
    if (!isResponsibleRecruiter(user.userId, {
      caseOwnerId: hiringCase.ownerUserId,
      primaryRecruiterId: hiringCase.application.primaryRecruiterId,
      vacancyPrimaryRecruiterId: hiringCase.application.vacancy.primaryRecruiterId,
    })) {
      throw new ForbiddenException({ code: 'JOINING_NOT_OWNER', message: 'Only the responsible recruiter can record actual joining.' });
    }
    if (hiringCase.status === 'Joined' || hiringCase.application.stage === 'Joined') {
      if (dto.status === 'Postponed' || dto.status === 'No-show') {
        throw new ConflictException({
          code: 'JOINING_ALREADY_RECORDED',
          message: 'This candidate has already joined and cannot be postponed or marked as no-show.',
        });
      }
      return { success: true, alreadyJoined: true };
    }

    const joiningDate = dto.actualJoiningDate ? new Date(dto.actualJoiningDate) : null;
    if (dto.status === 'No-show') {
      if (['No-show', 'Withdrawn'].includes(hiringCase.status)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: `Hiring case is already ${hiringCase.status} and cannot be marked as No-show.`,
        });
      }
      const noShowReason = (dto.reason ?? dto.notes)?.trim() || 'Candidate did not join (No-show)';
      await this.prisma.$transaction(async (tx) => {
        if (typeof tx.hiringCase?.updateMany === 'function') {
          const claimed = await tx.hiringCase.updateMany({
            where: { id: caseId, status: { notIn: ['Joined', 'No-show', 'Withdrawn'] } },
            data: {
              status: 'No-show',
              ...(joiningDate ? { actualJoiningDate: joiningDate } : {}),
            },
          });
          if (claimed.count !== 1) {
            throw new ConflictException({
              code: 'CONFLICT',
              message: 'Hiring case status changed concurrently.',
            });
          }
        } else {
          await tx.hiringCase.update({
            where: { id: caseId },
            data: {
              status: 'No-show',
              ...(joiningDate ? { actualJoiningDate: joiningDate } : {}),
            },
          });
        }

        if (typeof tx.application?.updateMany === 'function') {
          await tx.application.updateMany({
            where: { id: hiringCase.applicationId, organizationId, stage: { not: 'Joined' } },
            data: {
              stage: 'Rejected',
              rejectionReason: noShowReason.slice(0, 200),
              version: { increment: 1 },
            },
          });
        }
        if (typeof tx.applicationStatusHistory?.create === 'function') {
          await tx.applicationStatusHistory.create({
            data: {
              applicationId: hiringCase.applicationId,
              fromStage: hiringCase.application.stage,
              toStage: 'Rejected',
              changedById: user.userId,
              reason: `Joining no-show: ${noShowReason}`,
            },
          });
        }
        if (typeof tx.applicationNote?.create === 'function') {
          await tx.applicationNote.create({
            data: {
              organizationId,
              applicationId: hiringCase.applicationId,
              authorId: user.userId,
              content: `[Pre-Hire No-show] ${noShowReason}`,
            },
          });
        }
        if (typeof tx.hiringCaseApproval?.updateMany === 'function') {
          await tx.hiringCaseApproval.updateMany({
            where: { hiringCaseId: caseId, status: 'Pending' },
            data: { status: 'Rejected', invalidatedAt: new Date(), comment: `Closed due to joining no-show: ${noShowReason}` },
          });
        }
        await dismissClosedApplicationTasks(tx, organizationId, hiringCase.applicationId, caseId);
      });

      await this.auditService.log({
        organizationId,
        actorUserId: user.userId,
        action: 'HIRING_JOINING_NO_SHOW',
        entityType: 'HiringCase',
        entityId: caseId,
        result: 'Success',
        reason: noShowReason,
        afterData: { status: 'No-show', reason: noShowReason },
      });

      return { success: true, alreadyJoined: false, status: 'No-show' };
    }

    if (!['Awaiting Joining', 'Postponed'].includes(hiringCase.status)) {
      throw new ConflictException({ code: 'FINAL_APPROVAL_REQUIRED', message: 'Joined needs a current final hiring approval. Offer approval does not replace it.', missing: ['final hiring approval'], gate: 'final-approval' });
    }

    if (dto.status === 'Postponed') {
      const postponeReason = (dto.reason ?? dto.notes)?.trim() ?? '';
      if ((opts?.requirePostponeReason || dto.reason !== undefined || dto.notes !== undefined) && !postponeReason) {
        throw new BadRequestException({
          code: 'POSTPONE_REASON_REQUIRED',
          field: 'reason',
          message: 'A reason is required to postpone joining.',
        });
      }
      const nextPlannedDate = dto.plannedJoiningDate ? new Date(dto.plannedJoiningDate) : null;
      if (dto.plannedJoiningDate && (!nextPlannedDate || Number.isNaN(nextPlannedDate.getTime()))) {
        throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'plannedJoiningDate', message: 'plannedJoiningDate must be a valid date.' });
      }
      await this.prisma.$transaction(async (tx) => {
        if (typeof tx.hiringCase?.updateMany === 'function') {
          const claimed = await tx.hiringCase.updateMany({
            where: { id: caseId, status: { not: 'Joined' } },
            data: {
              status: 'Postponed',
              ...(joiningDate ? { actualJoiningDate: joiningDate } : {}),
              ...(dto.plannedJoiningDate !== undefined ? { plannedJoiningDate: nextPlannedDate } : {}),
            },
          });
          if (claimed.count !== 1) {
            throw new ConflictException({
              code: 'JOINING_ALREADY_RECORDED',
              message: 'This candidate has already joined and cannot be postponed.',
            });
          }
        } else {
          await tx.hiringCase.update({
            where: { id: caseId },
            data: {
              status: 'Postponed',
              ...(joiningDate ? { actualJoiningDate: joiningDate } : {}),
              // Meeting notes 2026-11-25 (item 4): the expected joining date is editable on the case.
              ...(dto.plannedJoiningDate !== undefined ? { plannedJoiningDate: nextPlannedDate } : {}),
            },
          });
        }
        if (typeof (tx as { joiningPostponement?: { create?: unknown } }).joiningPostponement?.create === 'function') {
          await (tx as unknown as { joiningPostponement: { create(args: unknown): Promise<unknown> } }).joiningPostponement.create({
            data: {
              organizationId,
              hiringCaseId: caseId,
              previousDate: hiringCase.plannedJoiningDate ?? null,
              newDate: nextPlannedDate ?? hiringCase.plannedJoiningDate ?? new Date(),
              reason: postponeReason || 'Joining postponed',
              postponedById: user.userId,
            },
          });
        }
      });

      await this.auditService.log({
        organizationId,
        actorUserId: user.userId,
        action: 'HIRING_JOINING_POSTPONED',
        entityType: 'HiringCase',
        entityId: caseId,
        result: 'Success',
        reason: postponeReason || 'Joining postponed',
        afterData: {
          status: 'Postponed',
          plannedJoiningDate: nextPlannedDate?.toISOString() ?? hiringCase.plannedJoiningDate?.toISOString() ?? null,
        },
      });

      return { success: true, alreadyJoined: false, status: 'Postponed' };
    }

    await assertCanMarkJoined(this.prisma, { applicationId: hiringCase.applicationId, actor, actualJoiningDate: joiningDate, enforceActor: true, enforceRecord: true });

    const plannedDate = dto.plannedJoiningDate !== undefined
      ? (dto.plannedJoiningDate ? new Date(dto.plannedJoiningDate) : null)
      : undefined;

    const outcome = await this.prisma.$transaction(async (tx) => {
      return executeJoiningTransition(tx as unknown as JoiningExecutionTx, {
        organizationId,
        applicationId: hiringCase.applicationId,
        hiringCaseId: caseId,
        hiringCaseOwnerId: hiringCase.ownerUserId,
        vacancyId: hiringCase.application.vacancyId,
        vacancyRequestId: hiringCase.application.vacancy.vacancyRequestId,
        candidateId: hiringCase.application.candidateId,
        fromStage: hiringCase.application.stage,
        actor,
        actorUserId: user.userId,
        actualJoiningDate: joiningDate,
        ...(plannedDate !== undefined ? { plannedJoiningDate: plannedDate } : {}),
        reason: dto.reason ?? dto.notes,
      });
    });

    if (outcome.status !== 'joined') {
      throw new ConflictException({
        code: 'JOINING_ALREADY_RECORDED',
        message: 'Joining has already been recorded for this hiring case.',
      });
    }

    await this.auditService.log({
      organizationId,
      actorUserId: user.userId,
      action: 'Confirm Joining',
      entityType: 'HiringCase',
      entityId: caseId,
      result: 'Success',
      afterData: {
        status: 'Joined',
        actualJoiningDate: joiningDate?.toISOString() ?? null,
      },
    });

    return { success: true, alreadyJoined: false };
  }

  /**
   * Meeting notes 2026-11-25 (item 4): edit only the expected joining date.
   * The responsible recruiter (case owner / primary recruiter / vacancy owner)
   * or an oversight admin may change it; a joined case keeps its actual date.
   */
  async updatePlannedJoiningDate(
    organizationId: string,
    caseId: string,
    dto: UpdatePlannedJoiningDateDto,
    user: AuthUser,
  ) {
    const visibility = await this.applicationVisibility(user);
    const hiringCase = await this.prisma.hiringCase.findFirst({
      where: { id: caseId, organizationId, ...(visibility ? { application: visibility } : {}) },
      include: { application: { include: { vacancy: true } } },
    });
    if (!hiringCase) throw new NotFoundException({ code: 'WRONG_ORGANIZATION', message: 'Hiring case not found.' });
    const profile = await loadAccessProfile(this.prisma, user);
    const responsible = isResponsibleRecruiter(user.userId, {
      caseOwnerId: hiringCase.ownerUserId,
      primaryRecruiterId: hiringCase.application.primaryRecruiterId,
      vacancyPrimaryRecruiterId: hiringCase.application.vacancy.primaryRecruiterId,
    });
    if (!profile.isOversight && !responsible) {
      throw new ForbiddenException({ code: 'JOINING_NOT_OWNER', message: 'Only the responsible recruiter can change the expected joining date.' });
    }
    if (hiringCase.status === 'Joined' || hiringCase.application?.stage === 'Joined') {
      throw new ConflictException({ code: 'JOINING_ALREADY_RECORDED', message: 'This candidate already joined; the expected date can no longer be changed.' });
    }
    const nextDate = dto.plannedJoiningDate ? new Date(dto.plannedJoiningDate) : null;
    if (typeof this.prisma.hiringCase?.updateMany === 'function') {
      const updatedCount = await this.prisma.hiringCase.updateMany({
        where: { id: caseId, status: { not: 'Joined' } },
        data: { plannedJoiningDate: nextDate },
      });
      if (updatedCount.count !== 1) {
        throw new ConflictException({ code: 'JOINING_ALREADY_RECORDED', message: 'This candidate already joined; the expected date can no longer be changed.' });
      }
      await this.auditService.log({
        organizationId,
        actorUserId: user.userId,
        action: 'HIRING_PLANNED_JOINING_UPDATE',
        entityType: 'HiringCase',
        entityId: caseId,
        result: 'Success',
        afterData: { plannedJoiningDate: nextDate?.toISOString() ?? null },
      });
      return { success: true, plannedJoiningDate: nextDate?.toISOString() ?? null };
    }
    const updated = await this.prisma.hiringCase.update({
      where: { id: caseId },
      data: { plannedJoiningDate: nextDate },
    });
    return { success: true, plannedJoiningDate: updated.plannedJoiningDate?.toISOString() ?? null };
  }

  /**
   * Ticket 05: Joining forecast for this month and next month in branch/org timezone
   * (fallback Africa/Cairo). Deduplicates strictly once per applicationId, distinguishes
   * verified signed contracts from pending signatures, and excludes actual joiners and
   * withdrawn/declined/rejected applications.
   */
  async getJoiningForecast(
    organizationId: string,
    user: AuthUser,
    opts: { branchId?: string; asOf?: string } = {},
  ) {
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId }, select: { timezone: true },
    });
    const branch = opts.branchId ? await this.prisma.branch.findFirstOrThrow({
      where: { id: opts.branchId, organizationId }, select: { timezone: true },
    }) : null;
    const timezone = branch?.timezone ?? organization.timezone;
    const referenceDate = opts.asOf && !Number.isNaN(new Date(opts.asOf).getTime())
      ? new Date(opts.asOf)
      : new Date();

    const formatYmdInTz = (date: Date, tz: string): string => {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(date);
      const y = parts.find((p) => p.type === 'year')?.value ?? String(date.getUTCFullYear());
      const m = parts.find((p) => p.type === 'month')?.value ?? String(date.getUTCMonth() + 1).padStart(2, '0');
      const d = parts.find((p) => p.type === 'day')?.value ?? String(date.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    };

    const refYmd = formatYmdInTz(referenceDate, timezone);
    const [refYear = referenceDate.getUTCFullYear(), refMonth = referenceDate.getUTCMonth() + 1] = refYmd.split('-').map(Number);
    const thisMonthKey = `${String(refYear).padStart(4, '0')}-${String(refMonth).padStart(2, '0')}`;
    const nextYear = refMonth === 12 ? refYear + 1 : refYear;
    const nextMonthNum = refMonth === 12 ? 1 : refMonth + 1;
    const nextMonthKey = `${String(nextYear).padStart(4, '0')}-${String(nextMonthNum).padStart(2, '0')}`;

    const visibility = await this.applicationVisibility(user);
    const appScope: Prisma.ApplicationWhereInput = {
      AND: [
        { organizationId, stage: { notIn: ['Joined', 'Rejected', 'Withdrawn'] } },
        ...(visibility ? [visibility] : []),
        ...(opts.branchId ? [{ vacancy: { branchId: opts.branchId } }] : []),
      ],
    };

    const [activeCases, activeOffers] = await Promise.all([
      this.prisma.hiringCase.findMany({
        where: {
          organizationId,
          status: { notIn: ['Joined', 'Cancelled', 'No-show', 'Withdrawn'] },
          application: appScope,
        },
        include: {
          complianceRequirements: {
            select: { type: true, name: true, status: true },
          },
          offer: {
            include: {
              versions: {
                orderBy: { versionNumber: 'desc' },
                take: 1,
                select: { proposedJoiningDate: true, status: true },
              },
            },
          },
          application: {
            include: {
              candidate: { select: { firstName: true, lastName: true } },
              primaryRecruiter: { select: { displayName: true } },
              joiningChecks: { select: { type: true, verified: true } },
              vacancy: {
                include: {
                  position: { select: { title: true } },
                  branch: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.offer.findMany({
        where: {
          organizationId,
          status: { in: ['Sent', 'Accepted'] },
          application: appScope,
        },
        include: {
          versions: {
            orderBy: { versionNumber: 'desc' },
            take: 1,
            select: { proposedJoiningDate: true, status: true },
          },
          application: {
            include: {
              candidate: { select: { firstName: true, lastName: true } },
              primaryRecruiter: { select: { displayName: true } },
              joiningChecks: { select: { type: true, verified: true } },
              hiringCase: { select: { id: true, status: true, plannedJoiningDate: true } },
              vacancy: {
                include: {
                  position: { select: { title: true } },
                  branch: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
      }),
    ]);

    type ForecastItem = {
      applicationId: string;
      hiringCaseId: string | null;
      offerId: string | null;
      candidateName: string;
      positionTitle: string;
      branchId: string | null;
      branchName: string;
      expectedJoiningDate: string;
      monthKey: string;
      contractSigned: boolean;
      stage: string;
      offerStatus: string | null;
      ownerName: string;
    };

    const byApplication = new Map<string, ForecastItem>();

    // 1. Authoritative active hiring cases take precedence per applicationId
    for (const hc of activeCases) {
      const rawDate = hc.plannedJoiningDate ?? hc.offer?.versions?.[0]?.proposedJoiningDate ?? null;
      if (!rawDate) continue;
      const dateObj = rawDate instanceof Date ? rawDate : new Date(rawDate);
      if (Number.isNaN(dateObj.getTime())) continue;
      const ymd = formatYmdInTz(dateObj, timezone);
      const monthKey = ymd.slice(0, 7);
      if (monthKey !== thisMonthKey && monthKey !== nextMonthKey) continue;

      const verifiedCheck = (hc.application.joiningChecks ?? []).some(
        (chk) => chk.type === 'CONTRACT' && chk.verified === true,
      );
      const verifiedCompliance = (hc.complianceRequirements ?? []).some(
        (req) => (req.type === 'Contract' || /contract/i.test(req.name)) && req.status === 'Verified',
      );
      const contractSigned = verifiedCheck || verifiedCompliance;

      byApplication.set(hc.applicationId, {
        applicationId: hc.applicationId,
        hiringCaseId: hc.id,
        offerId: hc.offerId,
        candidateName: `${hc.application.candidate.firstName} ${hc.application.candidate.lastName}`.trim(),
        positionTitle: hc.application.vacancy.position?.title ?? '',
        branchId: hc.application.vacancy.branch?.id ?? null,
        branchName: hc.application.vacancy.branch?.name ?? '',
        expectedJoiningDate: ymd,
        monthKey,
        contractSigned,
        stage: hc.application.stage,
        offerStatus: hc.offer?.status ?? null,
        ownerName: hc.application.primaryRecruiter?.displayName ?? 'Unassigned',
      });
    }

    // 2. Sent/Accepted offers without an already-recorded hiring case entry
    for (const offer of activeOffers) {
      if (byApplication.has(offer.applicationId)) continue;
      // If a hiringCase exists in a terminal/excluded state, never forecast from the offer
      const hcStatus = offer.application.hiringCase?.status ?? null;
      if (hcStatus && ['Joined', 'Cancelled', 'No-show', 'Withdrawn'].includes(hcStatus)) continue;

      const rawDate = offer.application.hiringCase?.plannedJoiningDate ?? offer.versions?.[0]?.proposedJoiningDate ?? null;
      if (!rawDate) continue;
      const dateObj = rawDate instanceof Date ? rawDate : new Date(rawDate);
      if (Number.isNaN(dateObj.getTime())) continue;
      const ymd = formatYmdInTz(dateObj, timezone);
      const monthKey = ymd.slice(0, 7);
      if (monthKey !== thisMonthKey && monthKey !== nextMonthKey) continue;

      const contractSigned = (offer.application.joiningChecks ?? []).some(
        (chk) => chk.type === 'CONTRACT' && chk.verified === true,
      );

      byApplication.set(offer.applicationId, {
        applicationId: offer.applicationId,
        hiringCaseId: offer.application.hiringCase?.id ?? null,
        offerId: offer.id,
        candidateName: `${offer.application.candidate.firstName} ${offer.application.candidate.lastName}`.trim(),
        positionTitle: offer.application.vacancy.position?.title ?? '',
        branchId: offer.application.vacancy.branch?.id ?? null,
        branchName: offer.application.vacancy.branch?.name ?? '',
        expectedJoiningDate: ymd,
        monthKey,
        contractSigned,
        stage: offer.application.stage,
        offerStatus: offer.status,
        ownerName: offer.application.primaryRecruiter?.displayName ?? 'Unassigned',
      });
    }

    const sortRows = (rows: ForecastItem[]) =>
      rows.sort((a, b) => a.expectedJoiningDate.localeCompare(b.expectedJoiningDate) || a.candidateName.localeCompare(b.candidateName));

    const buildBucket = (month: string) => {
      const items = sortRows([...byApplication.values()].filter((r) => r.monthKey === month));
      const signed = items.filter((r) => r.contractSigned).length;
      return {
        month,
        total: items.length,
        signed,
        pendingSignature: items.length - signed,
        items,
      };
    };

    return {
      timezone,
      asOf: refYmd,
      thisMonth: buildBucket(thisMonthKey),
      nextMonth: buildBucket(nextMonthKey),
    };
  }
}

/** FINAL-2: what a LICENSE_CHECK-only caller sees of a hiring case. */
type CaseForLicense = {
  id: string;
  applicationId: string;
  status: string;
  application: { candidate: { firstName: string; lastName: string }; vacancy: { position: { title: string }; branch: { name: string } } };
  complianceRequirements: Array<{ id: string; type: string; name: string; status: string; isRequired: boolean; expiryDate: Date | string | null; verifiedAt: Date | string | null; documentId: string | null }>;
};
export function licenseView(c: CaseForLicense) {
  const iso = (d: Date | string | null) => (d instanceof Date ? d.toISOString() : d);
  return {
    id: c.id,
    status: c.status,
    candidateName: `${c.application.candidate.firstName} ${c.application.candidate.lastName}`,
    positionTitle: c.application.vacancy.position.title,
    branchName: c.application.vacancy.branch.name,
    complianceRequirements: c.complianceRequirements
      .filter((r) => r.type === 'License')
      .map((r) => ({ id: r.id, type: r.type, name: r.name, status: r.status, isRequired: r.isRequired, documentId: r.documentId, expiryDate: iso(r.expiryDate), verifiedAt: iso(r.verifiedAt) })),
  };
}

/**
 * Adds the SCFHS licence item when the accepted-case snapshot requires it.
 * A null snapshot keeps the historical licence. An explicit technical snapshot does not.
 * Idempotent: no-op when the case already has a licence item.
 */
export async function ensureLicenseRequirement(
  tx: Pick<Prisma.TransactionClient, 'complianceRequirement'> & {
    hiringCase?: { findFirst(args: unknown): Promise<{ requirementSnapshot: unknown } | null> };
  },
  hiringCaseId: string,
): Promise<void> {
  if (typeof tx.hiringCase?.findFirst === 'function') {
    const hiringCase = await tx.hiringCase.findFirst({ where: { id: hiringCaseId }, select: { requirementSnapshot: true } });
    const snapshot = parseSnapshot(hiringCase?.requirementSnapshot);
    if (snapshot && !snapshot.checks.includes('SCFHS_LICENCE')) return;
  }
  const existing = await tx.complianceRequirement.findFirst({ where: { hiringCaseId, type: 'License' }, select: { id: true } });
  if (existing) return;
  await tx.complianceRequirement.create({ data: { hiringCaseId, type: 'License', name: JOINING_CHECK_LABELS.SCFHS_LICENCE, isRequired: true, status: 'Pending' } });
}

/** Licence specialists without file access see only assigned licence work. */
export function licenseAssignmentWhere(userId: string, organizationId: string): Prisma.ApplicationWhereInput {
  return {
    organizationId,
    OR: [
      { vacancy: { assignments: { some: { userId, isActive: true, roleCode: { in: ['LICENSE_SPECIALIST', 'LICENSE_CHECK'] } } } } },
      { hiringCase: { is: { complianceRequirements: { some: { type: 'License', verifiedById: userId } } } } },
    ],
  };
}

export function buildOutstandingActions(
  c: {
    status: string;
    complianceRequirements?: Array<{
      type?: string;
      name: string;
      status: string;
      isRequired: boolean;
      expiryDate?: Date | string | null;
      owner?: { displayName: string } | null;
    }>;
    approvals?: Array<{
      roleCode: string;
      status: string;
      approver?: { displayName: string } | null;
    }>;
    application?: {
      primaryRecruiter?: { displayName: string } | null;
      vacancy?: { primaryRecruiter?: { displayName: string } | null } | null;
    };
  },
  assessmentInterviews?: Array<{
    title: string;
    status: string;
    attendees?: Array<{ userId: string }>;
    scorecards?: Array<{ interviewerId: string }>;
  }>,
  assessmentRequired = true,
): OutstandingHiringAction[] {
  const out: OutstandingHiringAction[] = [];
  const recruiterOwner = c.application?.primaryRecruiter?.displayName
    ?? c.application?.vacancy?.primaryRecruiter?.displayName
    ?? 'Responsible recruiter';

  if (assessmentInterviews !== undefined) {
    const active = assessmentInterviews.filter((i) => i.status !== 'Cancelled' && i.status !== 'No-show');
    if (active.length === 0) {
      if (assessmentRequired) {
        out.push({ item: 'Pre-Hire assessment interview', status: 'Pending', ownerName: recruiterOwner, ownerRole: 'Recruiter' });
      }
    } else {
      for (const iv of active) {
        const submitted = new Set((iv.scorecards ?? []).map((s) => s.interviewerId));
        const expected = iv.attendees?.length ?? 0;
        if (iv.status !== 'Completed' || expected === 0 || submitted.size < expected) {
          out.push({
            item: `Panel scorecards for "${iv.title}" (${submitted.size}/${expected || 1})`,
            status: 'Pending',
            ownerName: 'Assessment panel',
            ownerRole: 'Interviewer',
          });
        }
      }
    }
  }

  for (const req of c.complianceRequirements ?? []) {
    if (!req.isRequired) continue;
    const ownerName = req.owner?.displayName ?? recruiterOwner;
    if (req.status !== 'Verified' && req.status !== 'Not Required') {
      out.push({ item: req.name, status: req.status, ownerName, ownerRole: 'Recruiter / Compliance' });
    } else if (req.type !== 'Check' && req.expiryDate && new Date(req.expiryDate).getTime() < Date.now()) {
      out.push({ item: `${req.name} (expired)`, status: 'Expired', ownerName, ownerRole: 'Recruiter / Compliance' });
    }
  }

  const pendingApprovals = (c.approvals ?? []).filter((a) => a.status === 'Pending');
  if (c.status === 'Pending Final Approval' || pendingApprovals.length > 0) {
    for (const app of pendingApprovals) {
      out.push({
        item: `Final hiring approval (${app.roleCode})`,
        status: 'Pending',
        ownerName: app.approver?.displayName ?? 'Final hiring approver',
        ownerRole: app.roleCode,
      });
    }
  }

  if (c.status === 'Awaiting Joining' || c.status === 'Postponed') {
    out.push({ item: 'Record actual joining', status: c.status, ownerName: recruiterOwner, ownerRole: 'Recruiter' });
  }
  return out;
}

type ApproverCase = {
  id: string;
  applicationId?: string;
  status: string;
  complianceRequirements?: Array<{
    type?: string;
    name: string;
    status: string;
    isRequired: boolean;
    expiryDate?: Date | string | null;
    owner?: { displayName: string } | null;
  }>;
  application: {
    candidate: { firstName: string; lastName: string };
    primaryRecruiter?: { displayName: string } | null;
    vacancy: { position: { title: string }; branch: { name: string }; primaryRecruiter?: { displayName: string } | null };
  };
  approvals?: Array<{ id: string; roleCode: string; status: string; comment?: string | null; decidedAt?: Date | string | null; invalidatedAt?: Date | string | null; approver?: { displayName: string } | null }>;
};

export function finalApproverView(
  c: ApproverCase,
  assessmentInterviews?: Array<{
    title: string;
    status: string;
    attendees?: Array<{ userId: string }>;
    scorecards?: Array<{ interviewerId: string }>;
  }>,
  assessmentRequired = true,
) {
  const iso = (d: Date | string | null | undefined) => (d instanceof Date ? d.toISOString() : d ?? null);
  return {
    id: c.id,
    ...(c.applicationId ? { applicationId: c.applicationId } : {}),
    status: c.status,
    candidateName: `${c.application.candidate.firstName} ${c.application.candidate.lastName}`,
    positionTitle: c.application.vacancy.position.title,
    branchName: c.application.vacancy.branch.name,
    ...(c.complianceRequirements !== undefined || assessmentInterviews !== undefined
      ? { outstandingActions: buildOutstandingActions(c, assessmentInterviews, assessmentRequired) }
      : {}),
    approvals: (c.approvals ?? []).map((approval) => ({
      id: approval.id,
      roleCode: approval.roleCode,
      status: approval.status,
      comment: approval.comment ?? null,
      decidedAt: iso(approval.decidedAt),
      invalidatedAt: iso(approval.invalidatedAt),
    })),
  };
}

function omitCandidateSalary<T extends { candidate?: Record<string, unknown> | null }>(application: T): T {
  if (!application.candidate) return application;
  const { currentSalary: _current, expectedSalary: _expected, salaryCurrency: _currency, ...candidate } = application.candidate;
  return { ...application, candidate };
}
