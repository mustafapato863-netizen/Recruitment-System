import { Injectable } from '@nestjs/common';
import type { Prisma } from '@recruitflow/database';
import {
  compliancePlan,
  joiningTypeForRequirement,
  snapshotForNewCase,
} from './joining-policy';

type ProvisionTx = Pick<
  Prisma.TransactionClient,
  'application' | 'hiringCase' | 'hiringCaseApproval' | 'joiningCheck' | 'offer'
>;

@Injectable()
export class HiringCaseProvisioner {
  /**
   * Idempotently create a HiringCase (with RequirementSnapshot, ComplianceRequirements,
   * and initial FINAL_HIRING_APPROVER approval) when an offer is Accepted.
   * Runs inside the caller's transaction so Offer acceptance and HiringCase provisioning are atomic.
   */
  async ensureForAcceptedOffer(
    tx: ProvisionTx,
    applicationId: string,
    actorId: string | null,
  ) {
    const existing = await tx.hiringCase.findFirst({
      where: { applicationId },
      include: { approvals: true, complianceRequirements: true },
    });

    const acceptedOffer = await tx.offer.findFirst({
      where: { applicationId, status: 'Accepted' },
      orderBy: { createdAt: 'desc' },
      include: {
        versions: {
          where: { status: 'Accepted' },
          orderBy: { versionNumber: 'desc' },
          take: 1,
          select: { id: true, proposedJoiningDate: true },
        },
      },
    });
    const proposedJoiningDate = acceptedOffer?.versions[0]?.proposedJoiningDate ?? null;

    if (existing) {
      if (existing.approvals.length === 0) {
        await tx.hiringCaseApproval.create({
          data: {
            hiringCaseId: existing.id,
            roleCode: 'FINAL_HIRING_APPROVER',
            status: 'Pending',
          },
        });
      }
      if (!existing.plannedJoiningDate && proposedJoiningDate) {
        return tx.hiringCase.update({
          where: { id: existing.id },
          data: { plannedJoiningDate: proposedJoiningDate },
          include: { approvals: true, complianceRequirements: true },
        });
      }
      return existing;
    }

    const application = await tx.application.findUnique({
      where: { id: applicationId },
      select: {
        id: true,
        organizationId: true,
        primaryRecruiterId: true,
        vacancy: {
          select: {
            primaryRecruiterId: true,
            position: { select: { metadata: true } },
          },
        },
      },
    });
    if (!application || !acceptedOffer) {
      return null;
    }

    const snapshot = snapshotForNewCase(application.vacancy?.position?.metadata);
    const verified = await tx.joiningCheck.findMany({
      where: { applicationId, verified: true },
    });

    return tx.hiringCase.create({
      data: {
        organizationId: application.organizationId,
        applicationId,
        offerId: acceptedOffer.id,
        status: 'Pending Compliance',
        ownerUserId:
          application.primaryRecruiterId ??
          application.vacancy?.primaryRecruiterId ??
          actorId ??
          null,
        plannedJoiningDate: proposedJoiningDate,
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
      include: { approvals: true, complianceRequirements: true },
    });
  }
}
