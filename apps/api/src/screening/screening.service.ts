import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@recruitflow/database';
import type { ScreeningDraft, ScreeningLog, ScreeningOutcome } from '@recruitflow/contracts';
import { PrismaService } from '../database/prisma.service';
// Runtime service import must remain a value import for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { AccessControlService } from '../access-control/access-control.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { CreateScreeningLogDto, UpsertScreeningDraftDto } from './screening.dto';
import type { AuthUser } from '@recruitflow/contracts';

// Drafts are private working records. Keep their contents when discarded, in line
// with the no-hard-delete policy; this reserved value is never returned as an outcome.
const DISCARDED_DRAFT = '__discarded__';
const DEFAULT_SCREENING_OUTCOMES = ['Passed', 'Failed', 'On Hold'] as const;

function blankToNull(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

const UNSTORABLE_DRAFT_KEY = /salary|document|token|secret/i;

function rejectUnstorableDraftKeys(body: object): void {
  const forbidden = Object.keys(body).filter((key) => UNSTORABLE_DRAFT_KEY.test(key));
  if (forbidden.length === 0) return;
  const fields = Object.fromEntries(forbidden.map((key) => [key, [`${key} cannot be stored on a screening draft.`]]));
  throw new BadRequestException({
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'Please correct the highlighted fields.',
    fields,
    field: forbidden[0],
  });
}

@Injectable()
export class ScreeningService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly accessControl: AccessControlService,
  ) {}

  async listScreeningLogs(
    organizationId: string,
    applicationId: string,
    options: { viewSalary: boolean } = { viewSalary: false },
    user?: AuthUser,
  ): Promise<ScreeningLog[]> {
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const app = await this.prisma.application.findFirst({ where: { AND: [visibility, { id: applicationId }] } });

    if (!app || app.organizationId !== organizationId) {
      throw new NotFoundException(`Application ${applicationId} was not found.`);
    }

    const logs = await this.prisma.screeningLog.findMany({
      where: { organizationId, applicationId },
      include: { screener: true },
      orderBy: { screenedAt: 'desc' },
    });

    return logs.map((log) => this.toScreeningLog(log, options));
  }

  async createScreeningLog(
    organizationId: string,
    screenerId: string,
    dto: CreateScreeningLogDto,
    options: { viewSalary: boolean } = { viewSalary: false },
    user?: AuthUser,
  ): Promise<ScreeningLog> {
    if (user) await this.accessControl.assertApplicationAccess(user, dto.applicationId);
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const app = await this.prisma.application.findFirst({ where: { AND: [visibility, { id: dto.applicationId }] } });

    if (!app || app.organizationId !== organizationId) {
      throw new NotFoundException(`Application ${dto.applicationId} was not found.`);
    }

    const rawCurrency = dto.salaryCurrency?.trim().toUpperCase();
    const normalizedCurrency =
      rawCurrency === 'EGP' || rawCurrency === 'EGY'
        ? 'EGP'
        : rawCurrency === 'SAR'
          ? 'SAR'
          : rawCurrency === 'USD'
            ? 'USD'
            : rawCurrency === 'AED'
              ? 'AED'
              : '';
    const normalizedPeriod = dto.salaryPeriod === 'Annual' || dto.salaryPeriod === 'Monthly' ? dto.salaryPeriod : null;
    const screenedAt = dto.screenedAt ? new Date(dto.screenedAt) : undefined;
    if (screenedAt && Number.isNaN(screenedAt.getTime())) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'screenedAt', message: 'Invalid screening date.' });
    }
    const resolvedOutcome = await this.resolveScreeningOutcome(organizationId, dto.outcome);

    const created = await this.prisma.screeningLog.create({
      data: {
        organizationId,
        applicationId: dto.applicationId,
        screenerId,
        outcome: resolvedOutcome,
        notes: dto.notes?.trim() ?? null,
        noticePeriodDays: dto.noticePeriodDays ?? null,
        // Ticket 11: expectedSalary is always stored when recorded during screening (required before Interview).
        // currentSalary remains gated by VIEW_CURRENT_SALARY.
        expectedSalary: dto.expectedSalary ?? null,
        currentSalary: options.viewSalary ? (dto.currentSalary ?? null) : null,
        salaryCurrency: normalizedCurrency,
        salaryPeriod: normalizedPeriod,
        method: blankToNull(dto.method),
        evidenceSource: blankToNull(dto.evidenceSource),
        nextStep: blankToNull(dto.nextStep),
        ...(screenedAt ? { screenedAt } : {}),
      },
      include: { screener: true },
    });

    // A saved screen replaces only this user's draft. The stage stays where it is.
    if (this.prisma.screeningDraft) {
      await this.prisma.screeningDraft.updateMany({
        where: { organizationId, userId: screenerId, applicationId: dto.applicationId, outcome: { not: DISCARDED_DRAFT } },
        data: { outcome: DISCARDED_DRAFT },
      });
    }

    return this.toScreeningLog(created, options);
  }

  async getScreeningDraft(
    organizationId: string,
    userId: string,
    applicationId: string,
    user?: AuthUser,
  ): Promise<ScreeningDraft | null> {
    await this.requireApplication(organizationId, applicationId, user);
    const row = await this.prisma.screeningDraft.findUnique({
      where: { organizationId_userId_applicationId: { organizationId, userId, applicationId } },
    });
    return row && row.outcome !== DISCARDED_DRAFT ? this.toScreeningDraft(row) : null;
  }

  async upsertScreeningDraft(
    organizationId: string,
    userId: string,
    applicationId: string,
    dto: UpsertScreeningDraftDto,
    user?: AuthUser,
  ): Promise<ScreeningDraft> {
    rejectUnstorableDraftKeys(dto);
    await this.requireApplication(organizationId, applicationId, user);
    const resolvedOutcome = await this.resolveScreeningOutcome(organizationId, dto.outcome);
    const data = {
      outcome: resolvedOutcome,
      notes: blankToNull(dto.notes),
      noticePeriodDays: dto.noticePeriodDays ?? null,
      method: blankToNull(dto.method),
      evidenceSource: blankToNull(dto.evidenceSource),
      nextStep: blankToNull(dto.nextStep),
      moveToInterview: dto.moveToInterview ?? true,
    };
    const saved = await this.prisma.screeningDraft.upsert({
      where: { organizationId_userId_applicationId: { organizationId, userId, applicationId } },
      create: { organizationId, userId, applicationId, ...data },
      update: data,
    });
    return this.toScreeningDraft(saved);
  }

  async deleteScreeningDraft(
    organizationId: string,
    userId: string,
    applicationId: string,
    user?: AuthUser,
  ): Promise<{ deleted: boolean }> {
    await this.requireApplication(organizationId, applicationId, user);
    const result = await this.prisma.screeningDraft.updateMany({
      where: { organizationId, userId, applicationId, outcome: { not: DISCARDED_DRAFT } },
      data: { outcome: DISCARDED_DRAFT },
    });
    return { deleted: result.count > 0 };
  }

  /**
   * Ticket 11: Authorized Screening page context.
   * Returns the vacancy's salary range (from its requisition) and the candidate's
   * latest recorded expected salary + range-fit evaluation without exposing currentSalary
   * or other candidates' offers.
   */
  async getScreeningContext(
    organizationId: string,
    applicationId: string,
    user?: AuthUser,
    options: { viewSalary?: boolean } = {},
  ): Promise<{
    applicationId: string;
    stage: string;
    version: number;
    candidateName: string;
    positionTitle: string;
    vacancySalaryRange: { min: number; max: number; currency: string | null; period: 'Monthly' | 'Annual' | null } | null;
    latestExpectedSalary: { amount: number; currency: string | null; period: 'Monthly' | 'Annual' | null } | null;
    latestCurrentSalary?: { amount: number; currency: string | null; period: 'Monthly' | 'Annual' | null } | null;
    salaryFit: 'below' | 'within' | 'above' | 'incomparable' | 'range-missing' | 'not-recorded';
  }> {
    if (user) await this.accessControl.assertApplicationAccess(user, applicationId);
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const app = await this.prisma.application.findFirst({
      where: { AND: [visibility, { id: applicationId, organizationId }] },
      include: {
        candidate: { select: { firstName: true, lastName: true } },
        vacancy: {
          select: {
            position: { select: { title: true } },
            vacancyRequest: {
              select: { budgetMin: true, budgetMax: true, budgetCurrency: true, budgetPeriod: true },
            },
          },
        },
        screeningLogs: {
          orderBy: { screenedAt: 'desc' },
          take: 10,
          select: { expectedSalary: true, currentSalary: true, salaryCurrency: true, salaryPeriod: true },
        },
      },
    });
    if (!app) throw new NotFoundException(`Application ${applicationId} was not found.`);

    const req = app.vacancy?.vacancyRequest;
    const reqPeriod = (req?.budgetPeriod === 'Annual' ? 'Annual' : req?.budgetPeriod === 'Monthly' ? 'Monthly' : null) as 'Monthly' | 'Annual' | null;
    const vacancySalaryRange =
      req && req.budgetMin != null && req.budgetMax != null
        ? {
            min: Number(req.budgetMin),
            max: Number(req.budgetMax),
            currency: req.budgetCurrency?.trim() || null,
            period: reqPeriod,
          }
        : null;

    const latestExpectedRow = app.screeningLogs?.find((l) => l.expectedSalary != null) ?? null;
    const latestExpectedSalary =
      latestExpectedRow && latestExpectedRow.expectedSalary != null
        ? {
            amount: Number(latestExpectedRow.expectedSalary),
            currency: latestExpectedRow.salaryCurrency?.trim() || null,
            period: (latestExpectedRow.salaryPeriod === 'Annual' ? 'Annual' : latestExpectedRow.salaryPeriod === 'Monthly' ? 'Monthly' : null) as 'Monthly' | 'Annual' | null,
          }
        : null;

    const latestCurrentRow = app.screeningLogs?.find((l) => l.currentSalary != null) ?? null;
    const latestCurrentSalary =
      options.viewSalary && latestCurrentRow && latestCurrentRow.currentSalary != null
        ? {
            amount: Number(latestCurrentRow.currentSalary),
            currency: latestCurrentRow.salaryCurrency?.trim() || null,
            period: (latestCurrentRow.salaryPeriod === 'Annual' ? 'Annual' : latestCurrentRow.salaryPeriod === 'Monthly' ? 'Monthly' : null) as 'Monthly' | 'Annual' | null,
          }
        : null;

    let salaryFit: 'below' | 'within' | 'above' | 'incomparable' | 'range-missing' | 'not-recorded' = 'not-recorded';
    if (latestExpectedSalary) {
      if (!vacancySalaryRange) {
        salaryFit = 'range-missing';
      } else if (
        !latestExpectedSalary.currency ||
        !latestExpectedSalary.period ||
        !vacancySalaryRange.currency ||
        !vacancySalaryRange.period ||
        latestExpectedSalary.currency.toUpperCase() !== vacancySalaryRange.currency.toUpperCase() ||
        latestExpectedSalary.period !== vacancySalaryRange.period
      ) {
        salaryFit = 'incomparable';
      } else if (latestExpectedSalary.amount < vacancySalaryRange.min) {
        salaryFit = 'below';
      } else if (latestExpectedSalary.amount > vacancySalaryRange.max) {
        salaryFit = 'above';
      } else {
        salaryFit = 'within';
      }
    }

    return {
      applicationId: app.id,
      stage: app.stage,
      version: app.version,
      candidateName: `${app.candidate?.firstName ?? ''} ${app.candidate?.lastName ?? ''}`.trim() || 'Candidate',
      positionTitle: app.vacancy?.position?.title ?? 'Vacancy',
      vacancySalaryRange,
      latestExpectedSalary,
      ...(options.viewSalary ? { latestCurrentSalary } : {}),
      salaryFit,
    };
  }

  private async resolveScreeningOutcome(organizationId: string, rawOutcome: string): Promise<string> {
    const trimmed = typeof rawOutcome === 'string' ? rawOutcome.trim() : '';
    if (!trimmed || trimmed === DISCARDED_DRAFT) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'outcome',
        message: 'Choose a valid screening outcome.',
      });
    }
    const masterData = (this.prisma as unknown as {
      masterDataValue?: {
        findMany?: (args: {
          where: { organizationId: string; category: string; status: string };
          select: { name: true; code: true };
        }) => Promise<Array<{ name: string; code: string | null }>>;
      };
    }).masterDataValue;
    if (!masterData?.findMany) return trimmed;
    const configured = await masterData.findMany({
      where: { organizationId, category: 'screening-outcomes', status: 'Active' },
      select: { name: true, code: true },
    });
    const lowered = trimmed.toLowerCase();
    if (configured.length > 0) {
      const matched = configured.find(
        (item) => item.name.trim().toLowerCase() === lowered || (item.code && item.code.trim().toLowerCase() === lowered),
      );
      if (!matched) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          field: 'outcome',
          message: `"${trimmed}" is not an active screening outcome.`,
        });
      }
      return matched.name.trim();
    }
    const fallbackMatch = DEFAULT_SCREENING_OUTCOMES.find((item) => item.toLowerCase() === lowered);
    if (!fallbackMatch) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'outcome',
        message: `"${trimmed}" is not an active screening outcome.`,
      });
    }
    return fallbackMatch;
  }

  private async requireApplication(organizationId: string, applicationId: string, user?: AuthUser): Promise<void> {
    if (user) await this.accessControl.assertApplicationAccess(user, applicationId);
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const app = await this.prisma.application.findFirst({ where: { AND: [visibility, { id: applicationId }] } });
    if (!app || app.organizationId !== organizationId) {
      throw new NotFoundException(`Application ${applicationId} was not found.`);
    }
  }

  private toScreeningLog(
    record: Prisma.ScreeningLogGetPayload<{ include: { screener: true } }>,
    options: { viewSalary: boolean },
  ): ScreeningLog {
    return {
      id: record.id,
      organizationId: record.organizationId,
      applicationId: record.applicationId,
      screenerId: record.screenerId,
      screenerName: record.screener?.displayName,
      outcome: record.outcome as ScreeningOutcome,
      notes: record.notes,
      noticePeriodDays: record.noticePeriodDays,
      // Compensation keys are omitted entirely (not null) for callers without
      // VIEW_CURRENT_SALARY (canSeeCurrentSalary, common/access/pay-visibility) so Employee payloads never carry the fields.
      ...(options.viewSalary
        ? {
            expectedSalary: record.expectedSalary !== null ? Number(record.expectedSalary) : null,
            currentSalary: record.currentSalary !== null ? Number(record.currentSalary) : null,
            salaryCurrency: record.salaryCurrency,
            salaryPeriod: record.salaryPeriod ?? null,
          }
        : {}),
      // How the person was screened, where the evidence came from, and the intended
      // next step are stored text. They are not pay and stay on the payload when salary is hidden.
      method: record.method ?? null,
      evidenceSource: record.evidenceSource ?? null,
      nextStep: record.nextStep ?? null,
      screenedAt: record.screenedAt.toISOString(),
      createdAt: record.createdAt.toISOString(),
    };
  }

  private toScreeningDraft(record: {
    id: string;
    organizationId: string;
    userId: string;
    applicationId: string;
    outcome: string;
    notes: string | null;
    noticePeriodDays: number | null;
    method: string | null;
    evidenceSource: string | null;
    nextStep: string | null;
    moveToInterview: boolean;
    createdAt: Date;
    updatedAt: Date;
  }): ScreeningDraft {
    return {
      id: record.id,
      organizationId: record.organizationId,
      userId: record.userId,
      applicationId: record.applicationId,
      outcome: record.outcome as ScreeningOutcome,
      notes: record.notes,
      noticePeriodDays: record.noticePeriodDays,
      method: record.method,
      evidenceSource: record.evidenceSource,
      nextStep: record.nextStep,
      moveToInterview: record.moveToInterview,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
