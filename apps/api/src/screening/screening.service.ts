import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@recruitflow/database';
import type { ScreeningDraft, ScreeningLog, ScreeningOutcome } from '@recruitflow/contracts';
import {
  isScreeningOutcomeReadyForInterview,
  resolveScreeningOutcomeBehavior,
  type ScreeningOutcomeBehavior,
} from '@recruitflow/validation';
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
const DEFAULT_SCREENING_OUTCOMES = ['Passed', 'Failed', 'On Hold', 'Information Requested'] as const;
const APPLICATION_FOLLOW_UP_TASK_TYPE = 'ApplicationFollowUp';
const DUPLICATE_GUARD_WINDOW_MS = 15_000;
const SUPPORTED_CURRENCIES = new Set(['AED', 'EGP', 'EGY', 'SAR', 'USD']);

function isPrismaUniqueError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 'P2002'
  );
}

function normalizeCurrency(raw: string | null | undefined): string {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!upper) return '';
  if (upper === 'EGY' || upper === 'EGP') return 'EGP';
  if (upper === 'SAR' || upper === 'USD' || upper === 'AED') return upper;
  return '';
}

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
    const app = await this.prisma.application.findFirst({
      where: { AND: [visibility, { id: dto.applicationId }] },
      include: {
        candidate: { select: { firstName: true, lastName: true } },
        vacancy: {
          select: {
            vacancyCode: true,
            position: { select: { title: true, metadata: true } },
            vacancyRequest: {
              select: { budgetMin: true, budgetMax: true, budgetCurrency: true, budgetPeriod: true },
            },
          },
        },
      },
    });

    if (!app || app.organizationId !== organizationId) {
      throw new NotFoundException(`Application ${dto.applicationId} was not found.`);
    }

    const fields: Record<string, string[]> = {};
    const rawCurrencyInput = typeof dto.salaryCurrency === 'string' ? dto.salaryCurrency.trim().toUpperCase() : '';
    if (rawCurrencyInput && !SUPPORTED_CURRENCIES.has(rawCurrencyInput)) {
      fields.salaryCurrency = ['Currency must be AED, EGP, SAR, or USD.'];
    }
    const normalizedCurrency = normalizeCurrency(rawCurrencyInput);

    const rawPeriodInput = typeof dto.salaryPeriod === 'string' ? dto.salaryPeriod.trim() : dto.salaryPeriod;
    if (rawPeriodInput !== undefined && rawPeriodInput !== null && rawPeriodInput !== '' && rawPeriodInput !== 'Monthly' && rawPeriodInput !== 'Annual') {
      fields.salaryPeriod = ['Salary period must be Monthly or Annual.'];
    }
    const normalizedPeriod = rawPeriodInput === 'Annual' || rawPeriodInput === 'Monthly' ? rawPeriodInput : null;

    if (dto.expectedSalary !== undefined && dto.expectedSalary !== null && (!Number.isFinite(dto.expectedSalary) || dto.expectedSalary < 0)) {
      fields.expectedSalary = ['Expected salary must be a valid non-negative number.'];
    }
    if (dto.currentSalary !== undefined && dto.currentSalary !== null && (!Number.isFinite(dto.currentSalary) || dto.currentSalary < 0)) {
      fields.currentSalary = ['Current salary must be a valid non-negative number.'];
    }

    const screenedAt = dto.screenedAt ? new Date(dto.screenedAt) : undefined;
    if (screenedAt && Number.isNaN(screenedAt.getTime())) {
      fields.screenedAt = ['Invalid screening date.'];
    }

    let parsedFollowUpDate: Date | null = null;
    if (dto.followUpDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.followUpDate) || Number.isNaN(Date.parse(`${dto.followUpDate}T00:00:00Z`))) {
        fields.followUpDate = ['Follow-up date must be in YYYY-MM-DD format.'];
      } else {
        parsedFollowUpDate = new Date(`${dto.followUpDate}T00:00:00Z`);
      }
    }

    const resolvedOutcome = await this.resolveScreeningOutcome(organizationId, dto.outcome);

    if (dto.advanceToInterview === true) {
      if (!isScreeningOutcomeReadyForInterview(resolvedOutcome.behaviorCode)) {
        fields.outcome = ['Screening outcome must pass before advancing to Interview.'];
      }
      if (!dto.notes?.trim()) {
        fields.notes = ['Save a screening note before advancing to Interview.'];
      }
      if (dto.expectedSalary === undefined || dto.expectedSalary === null || !Number.isFinite(dto.expectedSalary) || dto.expectedSalary <= 0) {
        fields.expectedSalary = ['Expected salary greater than 0 is required before advancing to Interview.'];
      }
      if (!normalizedCurrency) {
        fields.salaryCurrency = ['Choose the salary currency explicitly (AED, EGP, SAR, or USD).'];
      }
      if (!normalizedPeriod) {
        fields.salaryPeriod = ['Choose the salary period explicitly (Monthly or Annual).'];
      }
    }

    const infoNoteText = (dto.infoRequestNote?.trim() || dto.notes?.trim() || '').slice(0, 500);
    if (resolvedOutcome.behaviorCode === 'INFO_REQUESTED' && !infoNoteText) {
      fields.infoRequestNote = ['Specify what information is requested from the candidate.'];
    }

    if (Object.keys(fields).length > 0) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Please correct the highlighted fields.',
        fields,
        field: Object.keys(fields)[0],
      });
    }

    const posMeta = app.vacancy?.position?.metadata as Record<string, unknown> | null | undefined;
    const enforceRange = dto.enforceSalaryRange === true || posMeta?.enforceScreeningSalaryRange === true;
    const reqBudget = app.vacancy?.vacancyRequest;
    if (
      enforceRange &&
      dto.expectedSalary !== undefined &&
      dto.expectedSalary !== null &&
      dto.expectedSalary > 0 &&
      reqBudget &&
      reqBudget.budgetMin != null &&
      reqBudget.budgetMax != null &&
      reqBudget.budgetMax > 0
    ) {
      const budgetCurrency = reqBudget.budgetCurrency?.trim().toUpperCase() || null;
      if (budgetCurrency && normalizedCurrency && budgetCurrency !== normalizedCurrency) {
        throw new BadRequestException({
          statusCode: 400,
          code: 'SCREENING_SALARY_OUT_OF_RANGE',
          message: `Expected salary currency (${normalizedCurrency}) must match vacancy budget currency (${budgetCurrency}).`,
          fields: {
            salaryCurrency: [`Expected salary currency (${normalizedCurrency}) must match vacancy budget currency (${budgetCurrency}).`],
          },
          field: 'salaryCurrency',
        });
      }
      const budgetPeriod = reqBudget.budgetPeriod === 'Annual' ? 'Annual' : reqBudget.budgetPeriod === 'Monthly' ? 'Monthly' : null;
      let comparableSalary = dto.expectedSalary;
      if (budgetPeriod && normalizedPeriod && budgetPeriod !== normalizedPeriod) {
        comparableSalary = budgetPeriod === 'Annual' ? dto.expectedSalary * 12 : dto.expectedSalary / 12;
      }
      if (comparableSalary < reqBudget.budgetMin || comparableSalary > reqBudget.budgetMax) {
        const rangeLabel = `${budgetCurrency ?? normalizedCurrency} ${reqBudget.budgetMin}–${reqBudget.budgetMax} ${budgetPeriod ?? normalizedPeriod ?? ''}`.trim();
        throw new BadRequestException({
          statusCode: 400,
          code: 'SCREENING_SALARY_OUT_OF_RANGE',
          message: `Expected salary falls outside the configured vacancy salary range (${rangeLabel}).`,
          fields: {
            expectedSalary: [`Expected salary falls outside the configured vacancy salary range (${rangeLabel}).`],
          },
          field: 'expectedSalary',
        });
      }
    }

    const idempotencyKey = blankToNull(dto.idempotencyKey);
    const trimmedNotes = dto.notes?.trim() ?? null;
    const methodVal = blankToNull(dto.method);
    const evidenceSourceVal = blankToNull(dto.evidenceSource);
    const nextStepVal = blankToNull(dto.nextStep);
    const now = new Date();

    const runInTx = async <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
      if (typeof this.prisma.$transaction === 'function') {
        return this.prisma.$transaction((tx) => fn(tx));
      }
      return fn(this.prisma as unknown as Prisma.TransactionClient);
    };

    const retireDraft = async (tx: Prisma.TransactionClient) => {
      if (tx.screeningDraft?.updateMany) {
        await tx.screeningDraft.updateMany({
          where: { organizationId, userId: screenerId, applicationId: dto.applicationId, outcome: { not: DISCARDED_DRAFT } },
          data: { outcome: DISCARDED_DRAFT },
        });
      }
    };

    let created: Prisma.ScreeningLogGetPayload<{ include: { screener: true } }>;
    try {
      created = await runInTx(async (tx) => {
        if (idempotencyKey && typeof tx.screeningLog?.findFirst === 'function') {
          const existing = await tx.screeningLog.findFirst({
            where: { organizationId, applicationId: dto.applicationId, idempotencyKey },
            include: { screener: true },
          });
          if (existing) {
            await retireDraft(tx);
            return existing;
          }
        } else if (!idempotencyKey && typeof tx.screeningLog?.findFirst === 'function') {
          const windowStart = new Date(now.getTime() - DUPLICATE_GUARD_WINDOW_MS);
          const recentDuplicate = await tx.screeningLog.findFirst({
            where: {
              organizationId,
              applicationId: dto.applicationId,
              screenerId,
              outcome: resolvedOutcome.storedName,
              notes: trimmedNotes,
              expectedSalary: dto.expectedSalary ?? null,
              salaryCurrency: normalizedCurrency,
              salaryPeriod: normalizedPeriod,
              method: methodVal,
              evidenceSource: evidenceSourceVal,
              nextStep: nextStepVal,
              createdAt: { gte: windowStart },
            },
            include: { screener: true },
            orderBy: { createdAt: 'desc' },
          });
          if (recentDuplicate) {
            await retireDraft(tx);
            return recentDuplicate;
          }
        }

        const log = await tx.screeningLog.create({
          data: {
            organizationId,
            applicationId: dto.applicationId,
            screenerId,
            outcome: resolvedOutcome.storedName,
            notes: trimmedNotes,
            noticePeriodDays: dto.noticePeriodDays ?? null,
            // Ticket 11: expectedSalary is always stored when recorded during screening (required before Interview).
            // currentSalary remains gated by VIEW_CURRENT_SALARY.
            expectedSalary: dto.expectedSalary ?? null,
            currentSalary: options.viewSalary ? (dto.currentSalary ?? null) : null,
            salaryCurrency: normalizedCurrency,
            salaryPeriod: normalizedPeriod,
            method: methodVal,
            evidenceSource: evidenceSourceVal,
            nextStep: nextStepVal,
            ...(idempotencyKey ? { idempotencyKey } : {}),
            ...(screenedAt ? { screenedAt } : {}),
          },
          include: { screener: true },
        });

        // A saved screen replaces only this user's draft atomically inside the same transaction.
        await retireDraft(tx);

        if (resolvedOutcome.behaviorCode === 'INFO_REQUESTED') {
          if (typeof tx.application?.update === 'function') {
            await tx.application.update({
              where: { id: dto.applicationId },
              data: {
                infoRequestedAt: now,
                infoRequestNote: infoNoteText,
                ...(parsedFollowUpDate ? { followUpDate: parsedFollowUpDate } : {}),
              },
            });
          }
          if (typeof tx.applicationNote?.create === 'function') {
            await tx.applicationNote.create({
              data: {
                organizationId,
                applicationId: dto.applicationId,
                authorId: screenerId,
                content: `[Information Requested] ${infoNoteText}`,
              },
            });
          }
          if (typeof tx.task?.findFirst === 'function') {
            const candName = app.candidate ? `${app.candidate.firstName ?? ''} ${app.candidate.lastName ?? ''}`.trim() : '';
            const jobTitle = app.vacancy?.position?.title ?? app.vacancy?.vacancyCode ?? '';
            const title = candName && jobTitle
              ? `Information requested: ${candName} · ${jobTitle}`
              : candName
                ? `Information requested: ${candName}`
                : 'Follow up on candidate information request';
            const assigneeUserId = app.primaryRecruiterId ?? app.taskOwnerId ?? screenerId;
            const dueAt = parsedFollowUpDate ?? new Date(now.getTime() + 3 * 86_400_000);
            const existingTask = await tx.task.findFirst({
              where: {
                organizationId,
                entityType: 'Application',
                entityId: dto.applicationId,
                type: APPLICATION_FOLLOW_UP_TASK_TYPE,
                status: { in: ['Open', 'In Progress'] },
              },
              orderBy: { createdAt: 'desc' },
            });
            if (existingTask && typeof tx.task?.update === 'function') {
              await tx.task.update({
                where: { id: existingTask.id },
                data: {
                  title,
                  description: infoNoteText,
                  dueAt,
                  assigneeUserId,
                  updatedAt: now,
                },
              });
            } else if (typeof tx.task?.create === 'function') {
              await tx.task.create({
                data: {
                  organizationId,
                  createdById: screenerId,
                  assigneeUserId,
                  type: APPLICATION_FOLLOW_UP_TASK_TYPE,
                  title,
                  description: infoNoteText,
                  priority: 'Normal',
                  status: 'Open',
                  dueAt,
                  entityType: 'Application',
                  entityId: dto.applicationId,
                },
              });
            }
          }
        } else if (
          resolvedOutcome.behaviorCode === 'PASSED' &&
          (app as { infoRequestedAt?: Date | null }).infoRequestedAt != null
        ) {
          if (typeof tx.application?.update === 'function') {
            await tx.application.update({
              where: { id: dto.applicationId },
              data: { infoRequestedAt: null, infoRequestNote: null },
            });
          }
          if (typeof tx.task?.updateMany === 'function') {
            await tx.task.updateMany({
              where: {
                organizationId,
                entityType: 'Application',
                entityId: dto.applicationId,
                type: APPLICATION_FOLLOW_UP_TASK_TYPE,
                status: { in: ['Open', 'In Progress'] },
              },
              data: { status: 'Completed', completedAt: now, completedById: screenerId, updatedAt: now },
            });
          }
        }

        return log;
      });
    } catch (err: unknown) {
      if (isPrismaUniqueError(err) && idempotencyKey && typeof this.prisma.screeningLog?.findFirst === 'function') {
        const existing = await this.prisma.screeningLog.findFirst({
          where: { organizationId, applicationId: dto.applicationId, idempotencyKey },
          include: { screener: true },
        });
        if (existing) {
          await retireDraft(this.prisma as unknown as Prisma.TransactionClient);
          return this.toScreeningLog(existing, options);
        }
        throw new ConflictException({
          code: 'DUPLICATE_SCREENING_SUBMISSION',
          message: 'This screening submission was already recorded.',
        });
      }
      throw err;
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
      outcome: resolvedOutcome.storedName,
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

  private async resolveScreeningOutcome(
    organizationId: string,
    rawOutcome: string,
  ): Promise<{ storedName: string; behaviorCode: ScreeningOutcomeBehavior | null }> {
    const trimmed = typeof rawOutcome === 'string' ? rawOutcome.trim() : '';
    if (!trimmed || trimmed === DISCARDED_DRAFT) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'outcome',
        fields: { outcome: ['Choose a valid screening outcome.'] },
        message: 'Choose a valid screening outcome.',
      });
    }
    const inputBehavior = resolveScreeningOutcomeBehavior(trimmed);
    const masterData = (this.prisma as unknown as {
      masterDataValue?: {
        findMany?: (args: {
          where: { organizationId: string; category: string; status: string };
          select: { name: true; code: true; metadata: true };
        }) => Promise<Array<{ name: string; code: string | null; metadata?: unknown }>>;
      };
    }).masterDataValue;
    if (!masterData?.findMany) {
      return { storedName: trimmed, behaviorCode: inputBehavior };
    }
    const configured = await masterData.findMany({
      where: { organizationId, category: 'screening-outcomes', status: 'Active' },
      select: { name: true, code: true, metadata: true },
    });
    const lowered = trimmed.toLowerCase();
    if (configured.length > 0) {
      const matched =
        configured.find(
          (item) =>
            item.name.trim().toLowerCase() === lowered ||
            (item.code && item.code.trim().toLowerCase() === lowered),
        ) ??
        (inputBehavior
          ? configured.find((item) => resolveScreeningOutcomeBehavior(item) === inputBehavior)
          : undefined);
      if (!matched) {
        throw new BadRequestException({
          code: 'SCREENING_OUTCOME_INVALID',
          field: 'outcome',
          fields: { outcome: [`"${trimmed}" is not an active screening outcome.`] },
          message: `"${trimmed}" is not an active screening outcome.`,
        });
      }
      return {
        storedName: matched.name.trim(),
        behaviorCode: resolveScreeningOutcomeBehavior(matched),
      };
    }
    const fallbackMatch = DEFAULT_SCREENING_OUTCOMES.find((item) => item.toLowerCase() === lowered);
    if (fallbackMatch) {
      return {
        storedName: fallbackMatch,
        behaviorCode: resolveScreeningOutcomeBehavior(fallbackMatch),
      };
    }
    if (inputBehavior) {
      const canonicalByBehavior: Record<ScreeningOutcomeBehavior, string> = {
        PASSED: 'Passed',
        FAILED: 'Failed',
        INFO_REQUESTED: 'Information Requested',
        HOLD: 'On Hold',
      };
      return {
        storedName: canonicalByBehavior[inputBehavior],
        behaviorCode: inputBehavior,
      };
    }
    throw new BadRequestException({
      code: 'SCREENING_OUTCOME_INVALID',
      field: 'outcome',
      fields: { outcome: [`"${trimmed}" is not an active screening outcome.`] },
      message: `"${trimmed}" is not an active screening outcome.`,
    });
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
