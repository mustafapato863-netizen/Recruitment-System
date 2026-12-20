import { resolveCandidateNationality } from './candidate-nationality';
import { contactKeys } from './contact-keys';
import { linkCandidateSkills, syncCandidateSkills } from '../matching/skill-links';
import { uniqueCatalogNames } from '../master-data/catalog-normalization';
import {
  ConflictException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as XLSX from 'xlsx';
import { Prisma } from '@recruitflow/database';
import type { AuthUser, Candidate, CandidateMetrics, PaginatedResult } from '@recruitflow/contracts';
import { PrismaService } from '../database/prisma.service';
import { AccessControlService } from '../access-control/access-control.service';
import { exportFailed } from '../common/errors/api-error';
/* DocumentStorageService is a runtime Nest dependency and must remain a value import. */
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { DocumentStorageService } from '../documents/document-storage.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import {
  ANONYMIZE_REASON_DESCRIPTION,
  type CandidateQueryDto,
  type CreateCandidateDto,
  type UpdateCandidateDto,
} from './candidates.dto';

export const ANONYMIZED_FIRST_NAME = 'Anonymized';
export const ANONYMIZED_LAST_NAME = 'candidate';
export const ANONYMIZED_TEXT = '[Anonymized]';

export interface AnonymizeCandidateOptions {
  confirmed?: boolean | undefined;
  confirmationPhrase?: string | undefined;
}

export interface DocumentCleanupSummary {
  total: number;
  pending: number;
  completed: number;
  failed: number;
  lastError: string | null;
}

export type CandidateWithAnonymization = Candidate & {
  anonymizedAt?: string | null;
  documentCleanup?: DocumentCleanupSummary;
};

@Injectable()
export class CandidatesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() private readonly documentStorage?: DocumentStorageService,
    @Optional() @Inject(AccessControlService) private readonly accessControl?: AccessControlService,
  ) {}

  private async visibilityWhere(organizationId: string, user?: AuthUser): Promise<Prisma.CandidateWhereInput> {
    if (!user || !this.accessControl || user.roleCodes.includes('ADMINISTRATOR')) {
      return { organizationId };
    }
    const isManagerSeat = user.roleCodes.some((code) =>
      code === 'HIRING_MANAGER' || code === 'TALENT_MANAGER' || code === 'HR_MANAGER',
    );
    const scopeReader = this.accessControl as {
      getUserEffectiveScope?: (
        organizationId: string,
        userId: string,
        roleCodes: string[],
      ) => Promise<{ dataScope?: string } | null | undefined>;
    };
    const scope = typeof scopeReader.getUserEffectiveScope === 'function'
      ? await scopeReader.getUserEffectiveScope(organizationId, user.userId, user.roleCodes)
      : undefined;
    // Ticket 14: non-admin managers are always scoped to their team / reporting-tree applications
    // and candidates they created, never the whole organization bank.
    if (!isManagerSeat && scope?.dataScope === 'ALL') {
      return { organizationId: user.organizationId };
    }
    const applicationVisibility = await this.accessControl.getApplicationVisibilityWhere(user);
    return {
      organizationId: user.organizationId,
      OR: [
        { createdById: user.userId },
        { applications: { some: applicationVisibility } },
      ],
    };
  }

  async exportExcel(
    organizationId: string,
    query: CandidateQueryDto,
    disclosure: { viewPii: boolean },
    user?: AuthUser,
  ): Promise<Buffer> {
    try {
      const where: Prisma.CandidateWhereInput = await this.visibilityWhere(organizationId, user);

      if (query.status) {
        where.status = query.status;
      }
      if (query.source) {
        where.source = query.source;
      }
      if (query.search?.trim()) {
        const term = query.search.trim();
        const searchOr: Prisma.CandidateWhereInput[] = [
            { firstName: { contains: term, mode: 'insensitive' } },
            { lastName: { contains: term, mode: 'insensitive' } },
            ...(disclosure.viewPii ? [{ email: { contains: term, mode: 'insensitive' as const } }] : []),
          { currentTitle: { contains: term, mode: 'insensitive' } },
            { candidateCode: { contains: term, mode: 'insensitive' } },
            { currentCompany: { contains: term, mode: 'insensitive' } },
          ];
        const searchClause: Prisma.CandidateWhereInput = { OR: searchOr };
        if (where.OR) {
          where.AND = [
            ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
            searchClause,
          ];
        } else {
          where.OR = searchOr;
        }
      }

      const candidates = await this.prisma.candidate.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 10000,
      });

      const headers = [
        'Candidate Code',
        'First Name',
        'Last Name',
        'Email',
        'Phone',
        'Current Title',
        'Current Company',
        'Location',
        'Experience (Years)',
        'Skills',
        'Source',
        'Status',
        'Consent Status',
        'Consent Captured At (UTC)',
        'Created At (UTC)',
      ];

      const rows = candidates.map((c) => [
        c.candidateCode,
        c.firstName,
        c.lastName,
        c.anonymizedAt ? '' : disclosure.viewPii ? c.email : maskEmail(c.email),
        c.anonymizedAt ? '' : disclosure.viewPii ? (c.phone ?? '') : maskPhone(c.phone),
        c.currentTitle ?? '',
        c.currentCompany ?? '',
        c.location ?? '',
        c.experienceYears ?? '',
        Array.isArray(c.skills) ? c.skills.join(', ') : '',
        c.source ?? '',
        c.status,
        c.consentStatus,
        c.consentCapturedAt ? c.consentCapturedAt.toISOString() : '',
        c.createdAt.toISOString(),
      ]);

      const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, 'Candidates');
      return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw exportFailed('Unable to export candidates workbook.');
    }
  }

  async listCandidates(
    organizationId: string,
    query: CandidateQueryDto,
    disclosure: { viewPii: boolean },
    user?: AuthUser,
  ): Promise<PaginatedResult<Candidate>> {
    const page = Number(query.page) > 0 ? Number(query.page) : 1;
    const pageSize = Number(query.pageSize) > 0 ? Number(query.pageSize) : 20;
    const skip = (page - 1) * pageSize;

    const where: Prisma.CandidateWhereInput = await this.visibilityWhere(organizationId, user);

    if (query.status) {
      where.status = query.status;
    } else {
      // B2: archived candidates drop out of default lists and pickers.
      where.status = { not: 'Archived' };
    }
    if (query.source) {
      where.source = query.source;
    }
    // Meeting notes 2026-11-25 (item 2): filter candidates by nationality.
    if (query.nationality) {
      where.nationality = query.nationality;
    }
    if (query.search?.trim()) {
      const term = query.search.trim();
      const searchOr: Prisma.CandidateWhereInput[] = [
          { firstName: { contains: term, mode: 'insensitive' } },
          { lastName: { contains: term, mode: 'insensitive' } },
          ...(disclosure.viewPii ? [{ email: { contains: term, mode: 'insensitive' as const } }] : []),
          { currentTitle: { contains: term, mode: 'insensitive' } },
          { candidateCode: { contains: term, mode: 'insensitive' } },
          { currentCompany: { contains: term, mode: 'insensitive' } },
        ];
      const searchClause: Prisma.CandidateWhereInput = { OR: searchOr };
      if (where.OR) {
        where.AND = [
          ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
          searchClause,
        ];
      } else {
        where.OR = searchOr;
      }
    }

    const [total, items] = await Promise.all([
      this.prisma.candidate.count({ where }),
      this.prisma.candidate.findMany({
        where,
        include: {
          documents: {
            where: {
              deletedAt: null,
              documentType: { in: ['CV', 'Resume'] },
              scanStatus: 'Clean',
              storageProvider: { notIn: ['metadata-only', 'anonymized'] },
              NOT: { storageKey: { startsWith: 'metadata-only/' } },
            },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, fileName: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
    ]);

    return {
      data: items.map((c) => this.toCandidate(c, disclosure)),
      total,
      page,
      pageSize,
    };
  }

  async getMetrics(organizationId: string, user?: AuthUser): Promise<CandidateMetrics> {
    const visibility = await this.visibilityWhere(organizationId, user);
    const directOrReferral: Prisma.CandidateWhereInput = {
      OR: [
        { source: { contains: 'direct', mode: 'insensitive' } },
        { source: { contains: 'referral', mode: 'insensitive' } },
        { source: { contains: 'career', mode: 'insensitive' } },
      ],
    };
    const [totalCandidates, activeInPipeline, talentPool, disqualified, directReferral] = await Promise.all([
      this.prisma.candidate.count({ where: visibility }),
      this.prisma.candidate.count({
        where: {
          AND: [visibility, {
            applications: {
              some: {
                organizationId,
                stage: { in: ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire'] },
              },
            },
          }],
        },
      }),
      this.prisma.candidate.count({
        where: {
          AND: [visibility, {
            talentPoolMemberships: {
              some: {
                talentPool: { organizationId, status: 'Active' },
                removedAt: null,
                consentStatus: 'Active',
                eligibility: 'Eligible',
              },
            },
          }],
        },
      }),
      this.prisma.candidate.count({ where: { AND: [visibility, { status: 'Blacklisted' }] } }),
      this.prisma.candidate.count({ where: { AND: [visibility, directOrReferral] } }),
    ]);

    return {
      totalCandidates,
      activeInPipeline,
      talentPool,
      disqualified,
      directReferralPercentage: totalCandidates > 0
        ? Math.round((directReferral / totalCandidates) * 1000) / 10
        : null,
    };
  }

  async getCandidate(
    organizationId: string,
    id: string,
    disclosure: { viewPii: boolean },
    user?: AuthUser,
  ): Promise<CandidateWithAnonymization> {
    const visibility = await this.visibilityWhere(organizationId, user);
    const candidate = await this.prisma.candidate.findFirst({
      where: { AND: [visibility, { id }] },
    });

    if (!candidate || candidate.organizationId !== organizationId) {
      throw new NotFoundException(`Candidate ${id} was not found.`);
    }

    let documentCleanup: DocumentCleanupSummary | undefined;
    if (candidate.anonymizedAt && typeof this.prisma.candidateDocument?.findMany === 'function') {
      const docs = await this.prisma.candidateDocument.findMany({
        where: { organizationId, candidateId: id },
        select: { cleanupStatus: true, cleanupLastError: true },
      });
      documentCleanup = summarizeDocumentCleanup(docs);
    }

    return this.toCandidate(candidate, disclosure, documentCleanup);
  }

  /** Return visible duplicate suggestions without merging or mutating identities. */
  async findDuplicateSuggestions(
    organizationId: string,
    query: { email?: string; phone?: string },
    user?: AuthUser,
    disclosure: { viewPii: boolean } = { viewPii: false },
  ): Promise<Candidate[]> {
    const email = query.email?.trim().toLowerCase();
    const phone = normalizePhone(query.phone);
    if (!email && !phone) return [];
    const visibility = await this.visibilityWhere(organizationId, user);
    const candidates = await this.prisma.candidate.findMany({
      where: {
        AND: [visibility, {
          OR: [
            ...(email ? [{ email: email }] : []),
            ...(phone ? [{ phone: { not: null } }] : []),
          ],
        }],
      },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    });
    return candidates
      .filter((candidate) => (email && candidate.email?.toLowerCase() === email) || (phone && normalizePhone(candidate.phone) === phone))
      .map((candidate) => this.toCandidate(candidate, disclosure));
  }

  async createCandidate(
    organizationId: string,
    dto: CreateCandidateDto,
    createdById?: string,
  ): Promise<Candidate> {
    const created = await this.createCandidateRecord(organizationId, dto, createdById);
    return this.toCandidate(created, { viewPii: true });
  }

  private async createCandidateRecord(
    organizationId: string,
    dto: CreateCandidateDto,
    createdById?: string,
  ): Promise<Prisma.CandidateGetPayload<{}>> {
    const email = dto.email?.trim().toLowerCase() || null;
    const phone = normalizePhone(dto.phone);
    const keys = contactKeys(email, phone);
    if (!keys.emailNormalized && !keys.phoneNormalized) {
      throw new BadRequestException('Provide at least one valid contact method: email or phone.');
    }
    const existing = await this.findExistingByContact(organizationId, email, phone);

    if (existing) {
      // B2-12: say who it is (id + code only, no contact details) so the client can link that person instead.
      throw new ConflictException({ code: 'CANDIDATE_EXISTS', message: 'A candidate with the same email or phone already exists in your organization. Link that person instead.', details: { candidateId: existing.id, candidateCode: existing.candidateCode } });
    }

    const source = dto.source?.trim() ?? null;
    const isReferral = Boolean(source && /\breferral\b/i.test(source));
    const referrerName = isReferral ? (dto.referrerName?.trim() || null) : null;
    if (isReferral && (!referrerName || referrerName.length < 2)) {
      throw new BadRequestException({ code: 'REFERRER_REQUIRED', field: 'referrerName', message: 'Referrer name is required when source is Referral.' });
    }

    const candidateCode = await this.nextCandidateCode();
    let created: Prisma.CandidateGetPayload<{}>;
    try {
      created = await this.prisma.candidate.create({
        data: {
          organizationId,
          createdById: createdById ?? null,
          candidateCode,
          firstName: dto.firstName.trim(),
          lastName: dto.lastName.trim(),
          email,
          phone,
          ...keys,
          currentTitle: dto.currentTitle?.trim() ?? null,
          currentCompany: dto.currentCompany?.trim() ?? null,
          summary: dto.summary?.trim() ?? null,
          source,
          referrerName,
          status: 'Active',
          skills: uniqueCatalogNames(dto.skills ?? []),
          experienceYears: dto.experienceYears ?? null,
          location: dto.location?.trim() ?? null,
          // Meeting notes 2026-11-25 (item 2): nationality is validated against the catalog and worldwide list.
          nationality: dto.nationality ? await resolveCandidateNationality(this.prisma, organizationId, dto.nationality) : null,
          certifications: dto.certifications ?? [],
          languages: dto.languages ?? [],
          availability: dto.availability?.trim() ?? null,
          ...(dto.metadata !== undefined && dto.metadata !== null
            ? { metadata: dto.metadata as Prisma.InputJsonValue }
            : {}),
        },
      });
    } catch (error) {
      // Ticket 09: simultaneous uploads creating the same normalized contact map cleanly to 409 CANDIDATE_EXISTS.
      const errCode = (error as { code?: string } | null)?.code;
      if (errCode === 'P2002') {
        const raced = await this.findExistingByContact(organizationId, email, phone);
        if (!raced) throw error;
        throw new ConflictException({
          code: 'CANDIDATE_EXISTS',
          message: 'A candidate with the same email or phone already exists in your organization. Link that person instead.',
          details: { candidateId: raced.id, candidateCode: raced.candidateCode },
        });
      }
      throw error;
    }
    if (created.skills.length > 0) await linkCandidateSkills(this.prisma, organizationId, created.id, created.skills);

    return created;
  }

  async updateCandidate(
    organizationId: string,
    id: string,
    dto: UpdateCandidateDto,
    user?: AuthUser,
  ): Promise<Candidate> {
    const visibility = await this.visibilityWhere(organizationId, user);
    const candidate = await this.prisma.candidate.findFirst({ where: { AND: [visibility, { id }] } });
    if (!candidate || candidate.organizationId !== organizationId) {
      throw new NotFoundException(`Candidate ${id} was not found.`);
    }
    if (candidate.anonymizedAt) {
      throw new ConflictException({ code: 'CONFLICT', message: 'This candidate has been anonymized and cannot be modified.' });
    }

    const nextEmail = dto.email === undefined ? candidate.email : dto.email?.trim().toLowerCase() || null;
    const nextPhone = dto.phone === undefined ? normalizePhone(candidate.phone) : normalizePhone(dto.phone);
    const keys = contactKeys(nextEmail, nextPhone);
    if (!keys.emailNormalized && !keys.phoneNormalized && (dto.phone !== undefined || dto.email !== undefined)) {
      throw new BadRequestException('Provide at least one valid contact method: email or phone.');
    }
    if (dto.email !== undefined || dto.phone !== undefined) {
      const existing = await this.findExistingByContact(organizationId, nextEmail, nextPhone, id);
      if (existing) {
        throw new ConflictException('A candidate with the same email or phone already exists in your organization.');
      }
    }

    const dataToUpdate: Prisma.CandidateUpdateInput = {};
    if (dto.firstName) dataToUpdate.firstName = dto.firstName.trim();
    if (dto.lastName) dataToUpdate.lastName = dto.lastName.trim();
    if (dto.email !== undefined) dataToUpdate.email = nextEmail;
    if (dto.phone !== undefined) dataToUpdate.phone = nextPhone;
    if (dto.email !== undefined || dto.phone !== undefined) Object.assign(dataToUpdate, keys);
    if (dto.currentTitle !== undefined) dataToUpdate.currentTitle = dto.currentTitle?.trim() ?? null;
    if (dto.currentCompany !== undefined) dataToUpdate.currentCompany = dto.currentCompany?.trim() ?? null;
    if (dto.summary !== undefined) dataToUpdate.summary = dto.summary?.trim() ?? null;
    if (dto.source !== undefined || dto.referrerName !== undefined) {
      const nextSource = dto.source !== undefined ? (dto.source?.trim() ?? null) : candidate.source;
      const isReferral = Boolean(nextSource && /\breferral\b/i.test(nextSource));
      const nextReferrer = isReferral
        ? (dto.referrerName !== undefined ? (dto.referrerName?.trim() || null) : candidate.referrerName)
        : null;
      if (isReferral && (!nextReferrer || nextReferrer.length < 2)) {
        throw new BadRequestException({ code: 'REFERRER_REQUIRED', field: 'referrerName', message: 'Referrer name is required when source is Referral.' });
      }
      if (dto.source !== undefined) dataToUpdate.source = nextSource;
      dataToUpdate.referrerName = nextReferrer;
    }
    if (dto.status) dataToUpdate.status = dto.status;
    const cleanedSkills = dto.skills !== undefined ? uniqueCatalogNames(dto.skills) : undefined;
    if (cleanedSkills !== undefined) dataToUpdate.skills = cleanedSkills;
    if (dto.experienceYears !== undefined) dataToUpdate.experienceYears = dto.experienceYears;
    if (dto.location !== undefined) dataToUpdate.location = dto.location?.trim() ?? null;
    // Meeting notes 2026-11-25 (item 2): nationality is validated against the catalog and worldwide list.
    if (dto.nationality !== undefined) dataToUpdate.nationality = dto.nationality ? await resolveCandidateNationality(this.prisma, organizationId, dto.nationality) : null;
    if (dto.certifications !== undefined) dataToUpdate.certifications = dto.certifications;
    if (dto.languages !== undefined) dataToUpdate.languages = dto.languages;
    if (dto.availability !== undefined) dataToUpdate.availability = dto.availability?.trim() ?? null;
    if (dto.metadata !== undefined) {
      dataToUpdate.metadata = dto.metadata !== null ? (dto.metadata as Prisma.InputJsonValue) : Prisma.DbNull;
    }

    let updated: Prisma.CandidateGetPayload<{}>;
    try {
      updated = await this.prisma.candidate.update({
        where: { id },
        data: dataToUpdate,
      });
    } catch (error) {
      const errCode = (error as { code?: string } | null)?.code;
      if (errCode === 'P2002') {
        const raced = await this.findExistingByContact(organizationId, nextEmail, nextPhone, id);
        if (!raced) throw error;
        throw new ConflictException({
          code: 'CANDIDATE_EXISTS',
          message: 'A candidate with the same email or phone already exists in your organization. Link that person instead.',
          details: { candidateId: raced.id, candidateCode: raced.candidateCode },
        });
      }
      throw error;
    }
    if (cleanedSkills !== undefined) await syncCandidateSkills(this.prisma, organizationId, id, cleanedSkills);

    return this.toCandidate(updated, { viewPii: true });
  }

  /**
   * B2 (v2 §3): no delete for anyone, including Admin. DELETE /candidates/:id
   * archives the candidate: the row, applications and history stay, and the
   * candidate drops out of default lists and pickers.
   */
  async archiveCandidate(organizationId: string, id: string): Promise<{ id: string; deactivated: true; status: 'Archived' }> {
    const candidate = await this.prisma.candidate.findFirst({ where: { id, organizationId }, select: { id: true, status: true, anonymizedAt: true } });
    if (!candidate) throw new NotFoundException(`Candidate ${id} was not found.`);
    if (candidate.anonymizedAt) {
      throw new ConflictException({ code: 'CONFLICT', message: 'This candidate has been anonymized and cannot be modified.' });
    }
    if (candidate.status !== 'Archived') {
      await this.prisma.candidate.update({ where: { id }, data: { status: 'Archived' } });
    }
    return { id, deactivated: true, status: 'Archived' };
  }

  async recordOutreach(
    organizationId: string,
    candidateId: string,
    dto: { vacancyId?: string | null; channel: string; note?: string | null },
    actor: AuthUser,
  ) {
    const candidate = await this.prisma.candidate.findFirst({
      where: { id: candidateId, organizationId },
      select: { id: true, anonymizedAt: true },
    });
    if (!candidate) throw new NotFoundException(`Candidate ${candidateId} was not found.`);
    if (candidate.anonymizedAt) {
      throw new ConflictException({ code: 'CONFLICT', message: 'This candidate has been anonymized and cannot be contacted.' });
    }
    if (dto.vacancyId) {
      const vacancy = await this.prisma.vacancy.findFirst({
        where: { id: dto.vacancyId, organizationId },
        select: { id: true },
      });
      if (!vacancy) throw new NotFoundException(`Vacancy ${dto.vacancyId} was not found.`);
    }
    const created = await this.prisma.candidateOutreach.create({
      data: {
        organizationId,
        candidateId,
        vacancyId: dto.vacancyId ?? null,
        channel: dto.channel.trim(),
        note: dto.note?.trim() || null,
        invitedById: actor.userId,
      },
    });
    return {
      id: created.id,
      candidateId: created.candidateId,
      vacancyId: created.vacancyId,
      channel: created.channel,
      note: created.note,
      invitedById: created.invitedById,
      invitedAt: created.invitedAt.toISOString(),
    };
  }

  /** Anonymize is for the Administrator role only, whatever permissions a custom role holds. */
  async assertAdministrator(organizationId: string, userId: string): Promise<void> {
    const admin = await this.prisma.user.findFirst({
      where: { id: userId, organizationId, status: 'Active', userRoles: { some: { role: { code: 'ADMINISTRATOR', status: 'Active' } } } },
      select: { id: true },
    });
    if (!admin) throw new ForbiddenException({ code: 'ADMIN_ONLY', message: 'Only an administrator can anonymize a candidate.' });
  }

  /**
   * B2 legal erasure. Irreversibly replaces the candidate's personal data with
   * placeholders across the candidate and all linked records, tracks and removes
   * stored file bytes, and writes a PII-free audit entry. Rows, ids, statuses,
   * dates and non-PII history are kept so reports still count. Idempotent.
   */
  async anonymizeCandidate(
    organizationId: string,
    id: string,
    reason: string,
    actor: AuthUser,
    options?: AnonymizeCandidateOptions,
  ): Promise<{ id: string; status: 'anonymized' | 'already_anonymized'; anonymizedAt: string }> {
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 10 || trimmedReason.length > 1000) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'reason',
        message: ANONYMIZE_REASON_DESCRIPTION,
      });
    }
    if (options?.confirmed === false) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'confirmed',
        message: 'Explicit confirmation is required to anonymize a candidate.',
      });
    }
    if (options?.confirmationPhrase !== undefined && options.confirmationPhrase.trim() !== 'ANONYMIZE') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'confirmationPhrase',
        message: 'Type ANONYMIZE to confirm candidate anonymization.',
      });
    }

    const candidate = await this.prisma.candidate.findFirst({
      where: { id, organizationId },
      select: {
        id: true,
        candidateCode: true,
        email: true,
        emailNormalized: true,
        phone: true,
        phoneNormalized: true,
        firstName: true,
        lastName: true,
        anonymizedAt: true,
        applications: {
          select: {
            id: true,
            stage: true,
            rejectionReason: true,
            hiringCase: { select: { id: true, status: true } },
            interviews: { select: { id: true } },
            offers: { select: { id: true, versions: { select: { id: true } } } },
          },
        },
        documents: {
          select: {
            id: true,
            storageKey: true,
            storageProvider: true,
            deletedAt: true,
            deletedById: true,
            retentionExpiresAt: true,
            consentStatus: true,
          },
        },
      },
    });
    if (!candidate) throw new NotFoundException(`Candidate ${id} was not found.`);
    if (candidate.anonymizedAt) {
      await this.cleanupAnonymizedDocuments(organizationId, id);
      return { id, status: 'already_anonymized', anonymizedAt: candidate.anonymizedAt.toISOString() };
    }

    if (containsCandidatePii(trimmedReason, candidate)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'reason',
        message: 'Do not include personal data (name, email, or phone) in the anonymization reason.',
      });
    }

    const now = new Date();
    const applications = candidate.applications ?? [];
    const docs = candidate.documents ?? [];
    const isJoinedHire = applications.some(
      (app) => app.stage === 'Joined' || app.hiringCase?.status === 'Joined',
    );
    const hasActiveStatutoryRetention = docs.some(
      (doc) => !doc.deletedAt && doc.retentionExpiresAt != null && doc.retentionExpiresAt > now && doc.consentStatus !== 'Withdrawn',
    );
    const hasExplicitErasureConfirmation =
      options?.confirmed === true && options?.confirmationPhrase?.trim() === 'ANONYMIZE';
    if (isJoinedHire && hasActiveStatutoryRetention && !hasExplicitErasureConfirmation) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'This joined candidate has documents under an active retention period. Confirm explicit legal erasure to proceed.',
      });
    }

    const applicationIds = applications.map((application) => application.id);
    const preloadedInterviewIds = applications.flatMap((a) => (a.interviews ?? []).map((i) => i.id));
    const preloadedOfferIds = applications.flatMap((a) => (a.offers ?? []).map((o) => o.id));
    const preloadedHiringCaseIds = applications.flatMap((a) => (a.hiringCase ? [a.hiringCase.id] : []));

    const fullName = `${candidate.firstName} ${candidate.lastName}`.trim();
    const textNeedles = Array.from(new Set([
      ...(fullName.length > 3 ? [fullName] : []),
      ...(candidate.email ? [candidate.email] : []),
      ...(candidate.emailNormalized && candidate.emailNormalized !== candidate.email ? [candidate.emailNormalized] : []),
      ...(candidate.phone && candidate.phone.trim().length >= 6 ? [candidate.phone.trim()] : []),
      ...(candidate.phoneNormalized && candidate.phoneNormalized !== candidate.phone ? [candidate.phoneNormalized] : []),
    ]));

    const counts: Record<string, number> = {};

    await this.prisma.$transaction(async (tx) => {
      await tx.candidate.update({
        where: { id },
        data: {
          firstName: ANONYMIZED_FIRST_NAME,
          lastName: ANONYMIZED_LAST_NAME,
          email: null,
          emailNormalized: null,
          phone: null,
          phoneNormalized: null,
          currentTitle: null,
          currentCompany: null,
          summary: null,
          location: null,
          source: null,
          referrerName: null,
          nationality: null,
          availability: null,
          consentStatus: 'Withdrawn',
          consentCapturedAt: null,
          consentSource: null,
          metadata: Prisma.DbNull,
          status: 'Archived',
          anonymizedAt: now,
        },
      });

      const storedDocs = docs.filter(
        (doc) => doc.storageKey && !doc.storageKey.startsWith('metadata-only/') && doc.storageKey !== 'anonymized',
      );
      const nonStoredDocIds = docs
        .filter((doc) => !storedDocs.some((stored) => stored.id === doc.id))
        .map((doc) => doc.id);

      let docCount = 0;
      for (const doc of storedDocs) {
        await tx.candidateDocument.update({
          where: { id: doc.id },
          data: {
            fileName: 'anonymized-document',
            fileSize: 0,
            sha256: null,
            extractionText: null,
            parsedProfile: Prisma.DbNull,
            scanMessage: null,
            storageProvider: 'anonymized',
            storageKey: 'anonymized',
            deletedAt: doc.deletedAt ?? now,
            deletedById: doc.deletedById ?? actor.userId,
            anonymizedAt: now,
            consentStatus: 'Withdrawn',
            retentionExpiresAt: null,
            cleanupStatus: 'Pending',
            pendingCleanupStorageKey: doc.storageKey,
            cleanupAttempts: 0,
            cleanupLastError: null,
            cleanedUpAt: null,
          },
        });
        docCount++;
      }
      if (nonStoredDocIds.length) {
        docCount += (await tx.candidateDocument.updateMany({
          where: { id: { in: nonStoredDocIds }, organizationId },
          data: {
            fileName: 'anonymized-document',
            fileSize: 0,
            sha256: null,
            extractionText: null,
            parsedProfile: Prisma.DbNull,
            scanMessage: null,
            storageProvider: 'anonymized',
            storageKey: 'anonymized',
            anonymizedAt: now,
            consentStatus: 'Withdrawn',
            retentionExpiresAt: null,
            cleanupStatus: 'Completed',
            pendingCleanupStorageKey: null,
            cleanupLastError: null,
            cleanedUpAt: now,
          },
        })).count;
        await tx.candidateDocument.updateMany({
          where: { id: { in: nonStoredDocIds }, organizationId, deletedAt: null },
          data: { deletedAt: now, deletedById: actor.userId },
        });
      }
      counts.documents = docCount;

      let txInterviewIds = preloadedInterviewIds;
      let txOfferIds = preloadedOfferIds;
      let txHiringCaseIds = preloadedHiringCaseIds;

      if (applicationIds.length) {
        counts.applications = (await tx.application.updateMany({
          where: { id: { in: applicationIds }, organizationId },
          data: { infoRequestNote: null, referrerName: null, atsBreakdown: Prisma.DbNull },
        })).count;

        const freeTextRejectionAppIds = applications
          .filter((app) => {
            const r = app.rejectionReason?.trim();
            if (!r) return false;
            if (/^other\s*:/i.test(r)) return true;
            return textNeedles.some((needle) => r.toLowerCase().includes(needle.toLowerCase()));
          })
          .map((app) => app.id);
        if (freeTextRejectionAppIds.length) {
          await tx.application.updateMany({
            where: { id: { in: freeTextRejectionAppIds }, organizationId },
            data: { rejectionReason: `Other: ${ANONYMIZED_TEXT}` },
          });
        }

        const statusHistoryOr: Prisma.ApplicationStatusHistoryWhereInput[] = [
          { reason: { startsWith: 'Other:', mode: 'insensitive' } },
          ...textNeedles.map((needle) => ({ reason: { contains: needle, mode: 'insensitive' as const } })),
        ];
        counts.applicationStatusHistory = (await tx.applicationStatusHistory.updateMany({
          where: { applicationId: { in: applicationIds }, OR: statusHistoryOr },
          data: { reason: ANONYMIZED_TEXT },
        })).count;

        counts.applicationNotes = (await tx.applicationNote.updateMany({
          where: { applicationId: { in: applicationIds } },
          data: { content: ANONYMIZED_TEXT },
        })).count;
        counts.screeningLogs = (await tx.screeningLog.updateMany({
          where: { applicationId: { in: applicationIds } },
          data: { notes: null, evidenceSource: null, nextStep: null },
        })).count;
        counts.screeningDrafts = (await tx.screeningDraft.deleteMany({
          where: { applicationId: { in: applicationIds } },
        })).count;

        const interviews = await tx.interview.findMany({ where: { applicationId: { in: applicationIds } }, select: { id: true } });
        txInterviewIds = Array.from(new Set([...txInterviewIds, ...interviews.map((interview) => interview.id)]));
        if (txInterviewIds.length) {
          counts.interviews = (await tx.interview.updateMany({
            where: { id: { in: txInterviewIds } },
            data: { title: 'Interview (anonymized candidate)', legacyInterviewerName: null },
          })).count;
          counts.scorecards = (await tx.interviewScorecard.updateMany({
            where: { interviewId: { in: txInterviewIds } },
            data: {
              strengths: null,
              concerns: null,
              notes: ANONYMIZED_TEXT,
              hrEvidence: null,
              hrComments: null,
              technicalNotes: null,
              developmentAreas: null,
              furtherValidationOther: null,
              revisionReason: null,
              decisionSummary: null,
            },
          })).count;
          counts.scorecardRatings = (await tx.interviewScorecardRating.updateMany({
            where: { scorecard: { interviewId: { in: txInterviewIds } } },
            data: { comment: null },
          })).count;
        }

        const offers = await tx.offer.findMany({ where: { applicationId: { in: applicationIds } }, select: { id: true } });
        txOfferIds = Array.from(new Set([...txOfferIds, ...offers.map((offer) => offer.id)]));
        if (txOfferIds.length) {
          counts.offerVersions = (await tx.offerVersion.updateMany({
            where: { offerId: { in: txOfferIds }, declineReason: { not: null } },
            data: { declineReason: ANONYMIZED_TEXT },
          })).count;
          counts.offerDecisions = (await tx.offerVersionDecision.updateMany({
            where: { offerVersion: { offerId: { in: txOfferIds } }, reason: { not: null } },
            data: { reason: ANONYMIZED_TEXT },
          })).count;
        }

        const hiringCases = await tx.hiringCase.findMany({ where: { applicationId: { in: applicationIds } }, select: { id: true } });
        txHiringCaseIds = Array.from(new Set([...txHiringCaseIds, ...hiringCases.map((hc) => hc.id)]));
        if (txHiringCaseIds.length) {
          counts.complianceRequirements = (await tx.complianceRequirement.updateMany({
            where: { hiringCaseId: { in: txHiringCaseIds }, verificationNote: { not: null } },
            data: { verificationNote: null },
          })).count;
          counts.joiningPostponements = (await tx.joiningPostponement.updateMany({
            where: { hiringCaseId: { in: txHiringCaseIds }, reason: { not: null } },
            data: { reason: ANONYMIZED_TEXT },
          })).count;
        }
      }

      counts.skillEvidence = (await tx.candidateSkillEvidence.updateMany({
        where: { candidateSkill: { candidateId: id, organizationId } },
        data: { snippet: null, sourceRef: null },
      })).count;
      counts.outreach = (await tx.candidateOutreach.updateMany({
        where: { candidateId: id, organizationId, note: { not: null } },
        data: { note: null },
      })).count;
      const unlinkedPools = (await tx.talentPoolCandidate.updateMany({
        where: { candidateId: id, talentPool: { organizationId }, removedAt: null },
        data: { removedAt: now, consentStatus: 'Withdrawn', consentExpiry: null, source: null },
      })).count;
      const withdrawnPools = (await tx.talentPoolCandidate.updateMany({
        where: { candidateId: id, talentPool: { organizationId }, removedAt: { not: null } },
        data: { consentStatus: 'Withdrawn', consentExpiry: null, source: null },
      })).count;
      counts.talentPoolMemberships = unlinkedPools + withdrawnPools;

      const linkedEntities: Array<{ entityType: string; entityId: { in: string[] } }> = [
        { entityType: 'Candidate', entityId: { in: [id] } },
        ...(applicationIds.length ? [{ entityType: 'Application', entityId: { in: applicationIds } }] : []),
        ...(txInterviewIds.length ? [{ entityType: 'Interview', entityId: { in: txInterviewIds } }] : []),
        ...(txOfferIds.length ? [{ entityType: 'Offer', entityId: { in: txOfferIds } }] : []),
        ...(txHiringCaseIds.length ? [{ entityType: 'HiringCase', entityId: { in: txHiringCaseIds } }] : []),
      ];

      counts.tasks = (await tx.task.updateMany({
        where: {
          organizationId,
          OR: [
            ...linkedEntities,
            ...textNeedles.flatMap((needle) => [
              { title: { contains: needle, mode: 'insensitive' as const } },
              { description: { contains: needle, mode: 'insensitive' as const } },
            ]),
          ],
        },
        data: { title: 'Task for anonymized candidate', description: null },
      })).count;

      counts.notifications = (await tx.notification.updateMany({
        where: {
          organizationId,
          OR: [
            ...linkedEntities,
            ...textNeedles.flatMap((needle) => [
              { title: { contains: needle, mode: 'insensitive' as const } },
              { message: { contains: needle, mode: 'insensitive' as const } },
            ]),
          ],
        },
        data: { title: 'Notification about an anonymized candidate', message: ANONYMIZED_TEXT },
      })).count;

      if (candidate.email) {
        counts.emailOutbox = (await tx.emailOutbox.updateMany({
          where: { organizationId, toEmail: { equals: candidate.email, mode: 'insensitive' } },
          data: { toEmail: 'anonymized@invalid.local', subject: ANONYMIZED_TEXT, payload: {} },
        })).count;
      }
      // Cached / indexed CV and candidate text (B2 fix c). Search is a live
      // query over these tables (no separate index), so scrubbing the source
      // rows also scrubs search. Extracted text and parsed CV JSON were
      // cleared above (candidate_documents.extractionText, parsedProfile, candidates.metadata);
      // the email outbox (worker queue) rows are cleared above and here.
      const importMatches: Prisma.CandidateImportRowWhereInput[] = [
        ...(candidate.email ? [{ email: { equals: candidate.email, mode: 'insensitive' as const } }] : []),
        ...(candidate.emailNormalized && candidate.emailNormalized !== candidate.email
          ? [{ email: { equals: candidate.emailNormalized, mode: 'insensitive' as const } }]
          : []),
        ...(candidate.phone ? [{ phone: candidate.phone }] : []),
        ...(candidate.phoneNormalized && candidate.phoneNormalized !== candidate.phone
          ? [{ phone: candidate.phoneNormalized }]
          : []),
      ];
      // Worker queue: any outbox payload that carries this candidate's id,
      // linked entity ids, email or full name (e.g. staff notifications).
      const needles = Array.from(new Set([
        id,
        ...applicationIds,
        ...txInterviewIds,
        ...txOfferIds,
        ...txHiringCaseIds,
        ...textNeedles,
      ]));
      let outboxPayloads = 0;
      for (const needle of needles) {
        outboxPayloads += await tx.$executeRaw`
          UPDATE "email_outbox" SET "payload" = '{}'::jsonb, "subject" = ${ANONYMIZED_TEXT}
          WHERE "organizationId" = ${organizationId}::uuid
            AND ("payload"::text ILIKE ${'%' + needle + '%'} OR "subject" ILIKE ${'%' + needle + '%'})`;
      }
      counts.emailOutboxPayloads = outboxPayloads;
      // Scrubbed messages must never be sent: park unsent ones as Dead.
      await tx.emailOutbox.updateMany({
        where: { organizationId, subject: ANONYMIZED_TEXT, status: { notIn: ['Sent', 'Dead'] } },
        data: { status: 'Dead', lastError: 'Suppressed: candidate anonymized' },
      });
      if (importMatches.length) {
        counts.importRows = (await tx.candidateImportRow.updateMany({
          where: { job: { organizationId }, OR: importMatches },
          data: { rawData: {}, firstName: null, lastName: null, email: null, phone: null, details: null },
        })).count;
      }
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: actor.userId,
          action: 'CANDIDATE_ANONYMIZE',
          entityType: 'Candidate',
          entityId: id,
          result: 'SUCCESS',
          reason: trimmedReason,
          afterData: { anonymizedAt: now.toISOString(), applications: applicationIds.length, ...counts },
        },
      });
    });

    // Database state is authoritative; then remove the stored bytes and update
    // cleanupStatus ('Completed' or 'Failed' for worker retry).
    await this.cleanupAnonymizedDocuments(organizationId, id);

    return { id, status: 'anonymized', anonymizedAt: now.toISOString() };
  }

  private async cleanupAnonymizedDocuments(organizationId: string, candidateId: string): Promise<void> {
    const storage = this.documentStorage;
    if (!storage || typeof this.prisma.candidateDocument?.findMany !== 'function') return;
    const pendingDocs = await this.prisma.candidateDocument.findMany({
      where: {
        organizationId,
        candidateId,
        cleanupStatus: { in: ['Pending', 'Failed'] },
        pendingCleanupStorageKey: { not: null },
      },
      select: { id: true, pendingCleanupStorageKey: true },
    });
    for (const doc of pendingDocs) {
      if (!doc.pendingCleanupStorageKey) continue;
      try {
        await storage.remove(doc.pendingCleanupStorageKey);
        await this.prisma.candidateDocument.updateMany({
          where: {
            id: doc.id,
            cleanupStatus: { in: ['Pending', 'Failed'] },
          },
          data: {
            cleanupStatus: 'Completed',
            pendingCleanupStorageKey: null,
            cleanupLastError: null,
            cleanedUpAt: new Date(),
            cleanupAttempts: { increment: 1 },
          },
        });
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000) || 'Document cleanup failed';
        await this.prisma.candidateDocument.updateMany({
          where: {
            id: doc.id,
            cleanupStatus: { in: ['Pending', 'Failed'] },
          },
          data: {
            cleanupStatus: 'Failed',
            cleanupLastError: message,
            cleanupAttempts: { increment: 1 },
          },
        });
      }
    }
  }

  private async nextCandidateCode(): Promise<string> {
    const year = new Date().getUTCFullYear();
    const seq = await this.prisma.codeSequence.upsert({
      where: { key: `CND:${year}` },
      create: { key: `CND:${year}`, lastIssued: 1 },
      update: { lastIssued: { increment: 1 } },
    });
    return `CND-${year}-${String(seq.lastIssued).padStart(3, '0')}`;
  }

  private async findExistingByContact(
    organizationId: string,
    email: string | null,
    phone: string | null,
    excludeId?: string,
  ): Promise<Prisma.CandidateGetPayload<{}> | null> {
    const baseWhere: Prisma.CandidateWhereInput = {
      organizationId,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    };
    const keys = contactKeys(email, phone);
    let emailMatch: Prisma.CandidateGetPayload<{}> | null = null;
    if (email) {
      emailMatch = await this.prisma.candidate.findFirst({
        where: {
          ...baseWhere,
          OR: [
            { email },
            ...(keys.emailNormalized ? [{ emailNormalized: keys.emailNormalized }] : []),
          ],
        },
      });
    }
    let phoneMatch: Prisma.CandidateGetPayload<{}> | null = null;
    if (phone) {
      if (keys.phoneNormalized) {
        phoneMatch = await this.prisma.candidate.findFirst({
          where: { ...baseWhere, phoneNormalized: keys.phoneNormalized },
        });
      }
      if (!phoneMatch && typeof this.prisma.candidate.findMany === 'function') {
        const phoneCandidates = await this.prisma.candidate.findMany({
          where: { ...baseWhere, phone: { not: null } },
          take: 1000,
        });
        phoneMatch = phoneCandidates.find((item) => normalizePhone(item.phone) === phone) ?? null;
      }
    }
    // Ticket 09: email matching person A while phone matches person B must trigger manual review (no auto-merge).
    if (emailMatch && phoneMatch && emailMatch.id !== phoneMatch.id) {
      throw new ConflictException({
        code: 'IDENTITY_CONFLICT',
        message: 'Email and phone match two different candidates in your organization. Manual review is required before linking.',
        details: {
          emailCandidateId: emailMatch.id,
          emailCandidateCode: emailMatch.candidateCode,
          phoneCandidateId: phoneMatch.id,
          phoneCandidateCode: phoneMatch.candidateCode,
        },
      });
    }
    return emailMatch ?? phoneMatch ?? null;
  }

  private toCandidate(
    record: Prisma.CandidateGetPayload<{}> & { documents?: Array<{ id: string; fileName: string }> },
    disclosure: { viewPii: boolean },
    documentCleanup?: DocumentCleanupSummary,
  ): CandidateWithAnonymization {
    const hasLoadedDocs = Array.isArray(record.documents);
    const latestCv = hasLoadedDocs ? record.documents?.[0] : undefined;
    const isAnonymized = Boolean(record.anonymizedAt);
    return {
      id: record.id,
      organizationId: record.organizationId,
      candidateCode: record.candidateCode,
      firstName: record.firstName,
      lastName: record.lastName,
      email: isAnonymized ? null : disclosure.viewPii ? record.email : maskEmail(record.email),
      phone: isAnonymized ? null : disclosure.viewPii ? record.phone : maskPhone(record.phone),
      currentTitle: record.currentTitle,
      currentCompany: record.currentCompany,
      summary: record.summary,
      source: record.source,
      referrerName: record.referrerName ?? null,
      status: record.status as Candidate['status'],
      consentStatus: record.consentStatus,
      consentCapturedAt: record.consentCapturedAt?.toISOString() ?? null,
      consentSource: record.consentSource,
      skills: record.skills,
      experienceYears: record.experienceYears,
      location: record.location,
      nationality: record.nationality ?? null,
      certifications: record.certifications,
      languages: record.languages,
      availability: record.availability,
      metadata: (record as { metadata?: Record<string, unknown> | null }).metadata ?? null,
      ...(hasLoadedDocs ? { latestCvDocumentId: latestCv?.id ?? null, latestCvFileName: latestCv?.fileName ?? null } : {}),
      ...(record.anonymizedAt ? { anonymizedAt: record.anonymizedAt.toISOString() } : {}),
      ...(documentCleanup ? { documentCleanup } : {}),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}

function summarizeDocumentCleanup(
  docs: Array<{ cleanupStatus: string; cleanupLastError: string | null }>,
): DocumentCleanupSummary {
  let pending = 0;
  let completed = 0;
  let failed = 0;
  let lastError: string | null = null;
  for (const doc of docs) {
    if (doc.cleanupStatus === 'Pending') pending++;
    else if (doc.cleanupStatus === 'Completed') completed++;
    else if (doc.cleanupStatus === 'Failed') {
      failed++;
      if (!lastError && doc.cleanupLastError) lastError = doc.cleanupLastError;
    }
  }
  return { total: docs.length, pending, completed, failed, lastError };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsCandidatePii(
  reason: string,
  candidate: {
    firstName: string;
    lastName: string;
    email: string | null;
    emailNormalized: string | null;
    phone: string | null;
    phoneNormalized: string | null;
  },
): boolean {
  const lower = reason.toLowerCase();
  const emails = [candidate.email, candidate.emailNormalized].filter((v): v is string => Boolean(v && v.trim()));
  for (const email of emails) {
    if (lower.includes(email.trim().toLowerCase())) return true;
  }
  const phones = [candidate.phone, candidate.phoneNormalized].filter((v): v is string => Boolean(v && v.trim().length >= 6));
  const reasonDigits = reason.replace(/\D/g, '');
  for (const phone of phones) {
    const trimmed = phone.trim();
    if (lower.includes(trimmed.toLowerCase())) return true;
    const phoneDigits = trimmed.replace(/\D/g, '');
    if (phoneDigits.length >= 7 && reasonDigits.includes(phoneDigits)) return true;
  }
  const first = candidate.firstName?.trim() ?? '';
  const last = candidate.lastName?.trim() ?? '';
  const fullName = `${first} ${last}`.trim();
  if (fullName.length > 3 && fullName.toLowerCase() !== 'anonymized candidate' && lower.includes(fullName.toLowerCase())) {
    return true;
  }
  for (const part of [first, last]) {
    if (part.length >= 3 && !['anonymized', 'candidate'].includes(part.toLowerCase())) {
      const wordMatch = new RegExp(`\\b${escapeRegExp(part)}\\b`, 'i');
      if (wordMatch.test(reason)) return true;
    }
  }
  return false;
}

function maskEmail(email: string | null): string {
  if (!email) return 'Not provided';
  const [localPart, domain] = email.split('@');
  if (!localPart || !domain) return 'restricted';
  const visible = localPart.slice(0, 1);
  return `${visible}${'•'.repeat(Math.max(1, localPart.length - 1))}@${domain}`;
}

function normalizePhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 ? digits : null;
}

function maskPhone(phone: string | null): string | null {
  if (!phone) return phone;
  const visible = phone.slice(-2);
  return `${'•'.repeat(Math.max(0, phone.length - 2))}${visible}`;
}
