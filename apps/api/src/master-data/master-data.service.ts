import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type {
  CreateOrganizationDto,
  CreateBranchDto,
  CreatePositionDto
} from './master-data.dto';
import type {
  OrganizationDetail,
  BranchRecord,
  PositionRecord
} from '@recruitflow/contracts';
import { Prisma } from '@recruitflow/database';
import type { MasterDataCategory, MasterDataValueRecord } from '@recruitflow/contracts';
import { REASON_CATEGORIES } from './reason-lists';
import { catalogKey, normalizeBranchCity, normalizeCatalogText, uniqueCatalogNames } from './catalog-normalization';
import { enrichScreeningOutcomeMetadata } from './screening-outcomes';
import { resolveScreeningOutcomeBehavior } from '@recruitflow/validation';

const CATALOG_CATEGORIES = new Set<MasterDataCategory>([
  'departments',
  'skills',
  'candidate-sources',
  'interview-types',
  'nationalities',
  'screening-methods',
  'screening-outcomes',
  'screening-next-actions',
  ...(['grades', ...REASON_CATEGORIES] as unknown as MasterDataCategory[]),
]);
/** C3: every reason list (hold, close, rejection, reassign) is deactivate-only (history rows quote them). */
const DEACTIVATE_ONLY = new Set<string>(REASON_CATEGORIES);
const SUPPORTED_CATALOGS = new Set(['branches', 'job-titles', ...CATALOG_CATEGORIES]);

type MasterDataBatchRow = {
  id?: string;
  code?: string | null;
  name: string;
  city?: string | null;
  country?: string | null;
  timezone?: string | null;
  metadata?: Record<string, unknown> | null;
  status?: string;
  expectedVersion?: number;
};

@Injectable()
export class MasterDataService {
  constructor(private prisma: PrismaService) {}

  // ─── Organization ──────────────────────────────────────────────

  async listOrganizations(organizationId: string): Promise<OrganizationDetail[]> {
    return this.prisma.organization.findMany({
      where: { id: organizationId },
      orderBy: { code: 'asc' },
    });
  }

  async getOrganization(id: string): Promise<OrganizationDetail | null> {
    return this.prisma.organization.findUnique({ where: { id } });
  }

  async createOrganization(data: CreateOrganizationDto): Promise<OrganizationDetail> {
    return this.prisma.organization.create({
      data: {
        code: data.code,
        name: data.name,
        status: 'Active',
      },
    });
  }

  // ─── Branch ────────────────────────────────────────────────────

  async listBranches(organizationId: string): Promise<BranchRecord[]> {
    const records = await this.prisma.branch.findMany({
      where: { organizationId },
      orderBy: { code: 'asc' },
    });
    return records.map(r => ({ ...r, city: normalizeBranchCity(r.city), createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() }));
  }

  async listCatalog(organizationId: string, category: string) {
    this.assertCatalog(category);
    if (category === 'branches') {
      const branches = await this.prisma.branch.findMany({ where: { organizationId }, orderBy: { code: 'asc' } });
      return branches.map((branch) => ({
        id: branch.id,
        organizationId: branch.organizationId,
        category,
        code: branch.code,
        name: branch.name,
        country: branch.country,
        city: normalizeBranchCity(branch.city),
        timezone: branch.timezone ?? null,
        metadata: { country: branch.country, timezone: branch.timezone ?? null },
        status: branch.status,
        version: branch.version,
        createdAt: branch.createdAt.toISOString(),
        updatedAt: branch.updatedAt.toISOString(),
      }));
    }
    if (category === 'job-titles') {
      const positions = await this.prisma.position.findMany({ where: { organizationId }, orderBy: { code: 'asc' } });
      return positions.map((position) => {
        const metadata = ((position.metadata as Record<string, unknown> | null) ?? {});
        return {
        id: position.id,
        organizationId,
        category,
        code: position.code,
        name: position.title,
        metadata: {
          ...metadata,
          description: position.description,
        },
        status: position.status,
        version: position.version,
        createdAt: position.createdAt.toISOString(),
        updatedAt: position.updatedAt.toISOString(),
        };
      });
    }
    const records = await this.prisma.masterDataValue.findMany({ where: { organizationId, category }, orderBy: [{ status: 'asc' }, { name: 'asc' }] });
    return records.map((record): MasterDataValueRecord => ({
      id: record.id,
      organizationId: record.organizationId,
      category: record.category as MasterDataCategory,
      code: record.code,
      name: record.name,
      metadata:
        category === 'screening-outcomes'
          ? enrichScreeningOutcomeMetadata(record)
          : (record.metadata as Record<string, unknown> | null),
      status: record.status,
      version: record.version,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    }));
  }

  async saveCatalogBatch(organizationId: string, category: string, rows: MasterDataBatchRow[]) {
    this.assertCatalog(category);
    if (rows.length > 250) throw new BadRequestException('Master Data saves are limited to 250 rows per batch.');
    const saved = await this.prisma.$transaction(async (tx) => {
      // Serialize catalog writes so two administrators cannot create values
      // that differ only by case or invisible whitespace at the same time.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`master-data:${organizationId}:${category}`}))`;
      const branchValues = category === 'branches'
        ? await tx.branch.findMany({ where: { organizationId }, select: { id: true, code: true, name: true } })
        : [];
      const positionValues = category === 'job-titles'
        ? await tx.position.findMany({ where: { organizationId }, select: { id: true, code: true, title: true } })
        : [];
      const existingValues = category !== 'branches' && category !== 'job-titles'
        ? await tx.masterDataValue.findMany({ where: { organizationId, category }, select: { id: true, code: true, name: true } })
        : [];
      const results: unknown[] = [];
      for (const row of rows) {
        const name = normalizeCatalogText(row.name);
        if (!name) throw new BadRequestException('Every Master Data row needs a name.');
        let status = row.status?.trim() || 'Active';
        if (!['Active', 'Inactive', 'Archived'].includes(status)) throw new BadRequestException(`Invalid status for ${name}.`);
        // B2R-7: 'Archived' is the single deactivated-skill status (B2-21); the batch maps Inactive -> Archived.
        if (category === 'skills' && status === 'Inactive') status = 'Archived';
        if (category === 'branches') {
          const duplicate = branchValues.find((value) =>
            value.id !== row.id &&
            ((Boolean(row.code?.trim()) && value.code === row.code?.trim()) || catalogKey(value.name) === catalogKey(name)),
          );
          if (duplicate) throw new ConflictException(`Branch code or name already exists in this organization.`);
          if (row.id) {
            const nextTz = typeof row.timezone === 'string'
              ? row.timezone.trim() || null
              : typeof row.metadata?.timezone === 'string'
                ? row.metadata.timezone.trim() || null
                : undefined;
            const result = await tx.branch.updateMany({ where: { id: row.id, organizationId, ...(row.expectedVersion === undefined ? {} : { version: row.expectedVersion }) }, data: {
              ...(row.code?.trim() ? { code: row.code.trim() } : {}),
              name,
              ...(row.country !== undefined ? { country: this.normalizeBranchCountry(row.country) } : {}),
              ...(row.city !== undefined ? { city: normalizeBranchCity(row.city) } : {}),
              ...(nextTz !== undefined ? { timezone: nextTz } : {}),
              status,
              version: { increment: 1 },
            } });
            if (result.count !== 1) throw new ConflictException(`Branch ${name} changed since it was loaded. Reload before saving.`);
            const savedBranch = await tx.branch.findUniqueOrThrow({ where: { id: row.id } });
            const idx = branchValues.findIndex((b) => b.id === savedBranch.id);
            if (idx >= 0) branchValues[idx] = { id: savedBranch.id, code: savedBranch.code, name: savedBranch.name };
            results.push(savedBranch);
          } else {
            const country = this.normalizeBranchCountry(row.country);
            const city = normalizeBranchCity(row.city);
            const nextTz = typeof row.timezone === 'string'
              ? row.timezone.trim() || undefined
              : typeof row.metadata?.timezone === 'string'
                ? row.metadata.timezone.trim() || undefined
                : undefined;
            const createdBranch = await this.createBranchInTransaction(tx, organizationId, {
              ...(row.code?.trim() ? { code: row.code.trim() } : {}),
              name,
              country,
              ...(city ? { city } : {}),
              ...(nextTz ? { timezone: nextTz } : {}),
            });
            branchValues.push({ id: createdBranch.id, code: createdBranch.code, name: createdBranch.name });
            results.push(createdBranch);
          }
        } else if (category === 'job-titles') {
          const positionMetadata = row.metadata ?? {};
          const duplicate = positionValues.find((value) =>
            value.id !== row.id &&
            ((Boolean(row.code?.trim()) && value.code === row.code?.trim()) || catalogKey(value.title) === catalogKey(name)),
          );
          if (duplicate) throw new ConflictException(`Job title code or name already exists in this organization.`);
          if (row.id) {
            const result = await tx.position.updateMany({ where: { id: row.id, organizationId, ...(row.expectedVersion === undefined ? {} : { version: row.expectedVersion }) }, data: {
              ...(row.code?.trim() ? { code: row.code.trim() } : {}),
              title: name,
              ...(typeof row.metadata?.description === 'string' ? { description: row.metadata.description.trim() || null } : {}),
              ...(row.metadata ? { metadata: positionMetadata as Prisma.InputJsonValue } : {}),
              status,
              version: { increment: 1 },
            } });
            if (result.count !== 1) throw new ConflictException(`Job title ${name} changed since it was loaded. Reload before saving.`);
            const savedPosition = await tx.position.findUniqueOrThrow({ where: { id: row.id } });
            const idx = positionValues.findIndex((p) => p.id === savedPosition.id);
            if (idx >= 0) positionValues[idx] = { id: savedPosition.id, code: savedPosition.code, title: savedPosition.title };
            results.push(savedPosition);
          } else {
            const createdPosition = await this.createPositionInTransaction(tx, organizationId, {
              ...(row.code?.trim() ? { code: row.code.trim() } : {}),
              title: name,
              ...(typeof row.metadata?.description === 'string' ? { description: row.metadata.description } : {}),
              ...(row.metadata ? { metadata: positionMetadata } : {}),
            });
            positionValues.push({ id: createdPosition.id, code: createdPosition.code, title: createdPosition.title });
            results.push(createdPosition);
          }
        } else {
          const existing = row.id ? await tx.masterDataValue.findFirst({ where: { id: row.id, organizationId, category } }) : null;
          const duplicate = existingValues.find((value) =>
            value.id !== row.id &&
            ((Boolean(row.code?.trim()) && value.code === row.code?.trim()) || catalogKey(value.name) === catalogKey(name)),
          );
          if (duplicate) throw new ConflictException(`${category} code or name already exists in this organization.`);
          if (row.id) {
            if (!existing || (row.expectedVersion !== undefined && existing.version !== row.expectedVersion)) throw new ConflictException(`${name} changed since it was loaded. Reload before saving.`);
            // R8: preserve canonical semantic code and behaviorCode for screening-outcomes when display labels are renamed.
            let nextCode = row.code !== undefined ? row.code?.trim() || null : undefined;
            let nextMetadata = row.metadata;
            if (category === 'screening-outcomes') {
              const canonicalBehavior = resolveScreeningOutcomeBehavior(existing);
              if (existing.code && canonicalBehavior && (nextCode === undefined || nextCode === null)) {
                nextCode = existing.code;
              }
              const baseMeta =
                (nextMetadata !== undefined ? nextMetadata : (existing.metadata as Record<string, unknown> | null)) ?? {};
              const behavior = resolveScreeningOutcomeBehavior({
                code: nextCode ?? existing.code,
                name,
                metadata: baseMeta,
              }) ?? canonicalBehavior;
              if (behavior) {
                nextMetadata = { ...baseMeta, behaviorCode: (baseMeta as Record<string, unknown>).behaviorCode ?? behavior };
              }
            }
            const savedValue = await tx.masterDataValue.update({ where: { id: row.id }, data: {
              ...(nextCode !== undefined ? { code: nextCode } : {}),
              name,
              ...(nextMetadata !== undefined ? { metadata: nextMetadata == null ? Prisma.JsonNull : nextMetadata as Prisma.InputJsonValue } : {}),
              status,
              version: { increment: 1 },
            } });
            const idx = existingValues.findIndex((v) => v.id === savedValue.id);
            if (idx >= 0) existingValues[idx] = { id: savedValue.id, code: savedValue.code, name: savedValue.name };
            results.push(savedValue);
          } else {
            let createMetadata = row.metadata;
            if (category === 'screening-outcomes') {
              const behavior = resolveScreeningOutcomeBehavior({
                code: row.code?.trim() || null,
                name,
                metadata: row.metadata,
              });
              if (behavior) {
                createMetadata = { ...(row.metadata ?? {}), behaviorCode: (row.metadata as Record<string, unknown> | null)?.behaviorCode ?? behavior };
              }
            }
            const createdValue = await tx.masterDataValue.create({ data: {
              organizationId,
              category,
              code: row.code?.trim() || null,
              name,
              metadata: createMetadata == null ? Prisma.JsonNull : createMetadata as Prisma.InputJsonValue,
              status,
            } });
            existingValues.push({ id: createdValue.id, code: createdValue.code, name: createdValue.name });
            results.push(createdValue);
          }
        }
      }
      return results;
    }).catch((error: unknown) => {
      if (error instanceof ConflictException || error instanceof BadRequestException) throw error;
      throw new ConflictException('Master Data could not be saved because one or more rows conflict with existing values.');
    });
    return { saved: saved.length, data: await this.listCatalog(organizationId, category) };
  }

  /** C3: PATCH /master-data/catalog/:category/:id {status} — activate/deactivate one value (how reason lists are retired). */
  async setCatalogValueStatus(organizationId: string, category: string, id: string, status: string) {
    this.assertCatalog(category);
    if (category === 'branches' || category === 'job-titles') throw new BadRequestException('Use the batch save for branches and job titles.');
    if (!['Active', 'Inactive'].includes(status)) throw new BadRequestException({ code: 'VALIDATION_ERROR', message: "status must be 'Active' or 'Inactive'." });
    const value = await this.prisma.masterDataValue.findFirst({ where: { id, organizationId, category }, select: { id: true } });
    if (!value) throw new NotFoundException('Master Data value not found.');
    // B2R-7: a deactivated skill is 'Archived' (single status), whichever route deactivates it.
    const stored = category === 'skills' && status === 'Inactive' ? 'Archived' : status;
    const r = await this.prisma.masterDataValue.update({ where: { id }, data: { status: stored, version: { increment: 1 } } });
    return { id: r.id, category, name: r.name, status: r.status, version: r.version };
  }

  async deleteCatalogValue(organizationId: string, category: string, id: string): Promise<{ id: string; deactivated: true; status: 'Inactive' | 'Archived' }> {
    this.assertCatalog(category);

    if (DEACTIVATE_ONLY.has(category)) {
      const value = await this.prisma.masterDataValue.findFirst({ where: { id, organizationId, category }, select: { id: true } });
      if (!value) throw new NotFoundException('Master Data value not found.');
      await this.prisma.masterDataValue.update({ where: { id }, data: { status: 'Inactive', version: { increment: 1 } } });
      return { id, deactivated: true, status: 'Inactive' };
    }

    // B2: branches and job titles are backed by legacy entities; they archive too.
    if (category === 'branches') return this.deleteBranch(organizationId, id);
    if (category === 'job-titles') return this.deletePosition(organizationId, id);

    const record = await this.prisma.masterDataValue.findFirst({
      where: { id, organizationId, category },
      select: { id: true, name: true, code: true },
    });
    if (!record) throw new NotFoundException('Master Data value not found.');

    // B2 (v2 §3): no delete. Archive instead; archived values leave pickers
    // but stay on the records that reference them.
    await this.prisma.masterDataValue.update({ where: { id }, data: { status: 'Archived' } });
    return { id, deactivated: true, status: 'Archived' };
  }

  private async countCatalogValueReferences(
    organizationId: string,
    category: MasterDataCategory,
    id: string,
    name: string,
    code: string | null,
  ) {
    const values = [name, code].filter((value): value is string => Boolean(value?.trim()));
    const keys = new Set(values.map((value) => catalogKey(value)));

    if (category === 'departments') {
      const [vacancies, positions] = await Promise.all([
        values.length === 0 ? Promise.resolve(0) : this.prisma.vacancy.count({
          where: {
            organizationId,
            OR: values.map((value) => ({ department: { equals: value, mode: 'insensitive' as const } })),
          },
        }),
        this.prisma.position.findMany({ where: { organizationId }, select: { metadata: true } }),
      ]);
      const positionReferences = positions.filter((position) => {
        const metadata = position.metadata as Record<string, unknown> | null;
        return typeof metadata?.departmentId === 'string' && metadata.departmentId === id;
      }).length;
      return { total: vacancies + positionReferences, breakdown: { vacancies, jobTitles: positionReferences } };
    }

    if (category === 'skills') {
      const [vacancies, candidates] = await Promise.all([
        this.prisma.vacancy.findMany({ where: { organizationId }, select: { requiredSkills: true } }),
        this.prisma.candidate.findMany({ where: { organizationId }, select: { skills: true } }),
      ]);
      const vacancyReferences = vacancies.filter((vacancy) => vacancy.requiredSkills.some((skill) => keys.has(catalogKey(skill)))).length;
      const candidateReferences = candidates.filter((candidate) => candidate.skills.some((skill) => keys.has(catalogKey(skill)))).length;
      return { total: vacancyReferences + candidateReferences, breakdown: { vacancies: vacancyReferences, candidates: candidateReferences } };
    }

    if (category === 'candidate-sources') {
      const [candidates, applications] = await Promise.all([
        values.length === 0 ? Promise.resolve(0) : this.prisma.candidate.count({
          where: {
            organizationId,
            OR: values.map((value) => ({ source: { equals: value, mode: 'insensitive' as const } })),
          },
        }),
        values.length === 0 ? Promise.resolve(0) : this.prisma.application.count({
          where: {
            organizationId,
            OR: values.map((value) => ({ source: { equals: value, mode: 'insensitive' as const } })),
          },
        }),
      ]);
      return { total: candidates + applications, breakdown: { candidates, applications } };
    }

    const interviews = values.length === 0 ? 0 : await this.prisma.interview.count({
      where: {
        organizationId,
        OR: values.map((value) => ({ interviewType: { equals: value, mode: 'insensitive' as const } })),
      },
    });
    return { total: interviews, breakdown: { interviews } };
  }

  /**
   * Ensure vacancy skills are represented by the tenant Skills catalog.
   * The caller must invoke this inside its business transaction so the
   * vacancy and catalog stay consistent if either write fails.
   */
  async syncSkillsInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: string,
    values: readonly (string | null | undefined)[],
  ): Promise<string[]> {
    const names = uniqueCatalogNames(values);
    if (names.length === 0) return [];

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`master-data:${organizationId}:skills`}))`;
    const existing = await tx.masterDataValue.findMany({
      where: { organizationId, category: 'skills' },
      orderBy: { name: 'asc' },
    });
    const byKey = new Map(existing.map((record) => [catalogKey(record.name), record]));
    const canonical: string[] = [];

    for (const name of names) {
      const key = catalogKey(name);
      const current = byKey.get(key);
      if (current) {
        // B6: never reactivate a skill an admin deactivated; the job keeps the text
        // and suggestions report it under unmappedRequiredSkills.
        canonical.push(current.name);
        continue;
      }

      const created = await tx.masterDataValue.create({
        data: {
          id: randomUUID(),
          organizationId,
          category: 'skills',
          name,
          status: 'Active',
        },
      });
      byKey.set(key, created);
      canonical.push(created.name);
    }

    return canonical;
  }

  private assertCatalog(category: string): asserts category is 'branches' | 'job-titles' | MasterDataCategory {
    if (!SUPPORTED_CATALOGS.has(category)) throw new BadRequestException(`Unsupported Master Data category: ${category}.`);
  }

  async getBranch(organizationId: string, id: string): Promise<BranchRecord> {
    const r = await this.prisma.branch.findFirst({ where: { id, organizationId } });
    if (!r) throw new NotFoundException('Branch not found.');
    return { ...r, city: normalizeBranchCity(r.city), createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };
  }

  async createBranch(organizationId: string, data: CreateBranchDto): Promise<BranchRecord> {
    const r = await this.prisma.$transaction((tx) => this.createBranchInTransaction(tx, organizationId, data));
    return { ...r, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };
  }

  async archiveBranch(organizationId: string, id: string): Promise<BranchRecord> {
    const r = await this.prisma.branch.findFirst({ where: { id, organizationId } });
    if (!r) throw new NotFoundException('Branch not found.');
    if (r.status === 'Archived') throw new BadRequestException('Branch is already archived.');
    const updated = await this.prisma.branch.update({ where: { id }, data: { status: 'Archived', version: { increment: 1 } } });
    return { ...updated, city: normalizeBranchCity(updated.city), createdAt: updated.createdAt.toISOString(), updatedAt: updated.updatedAt.toISOString() };
  }

  async restoreBranch(organizationId: string, id: string): Promise<BranchRecord> {
    const r = await this.prisma.branch.findFirst({ where: { id, organizationId } });
    if (!r) throw new NotFoundException('Branch not found.');
    if (r.status === 'Active') throw new BadRequestException('Branch is already active.');
    const updated = await this.prisma.branch.update({ where: { id }, data: { status: 'Active', version: { increment: 1 } } });
    return { ...updated, city: normalizeBranchCity(updated.city), createdAt: updated.createdAt.toISOString(), updatedAt: updated.updatedAt.toISOString() };
  }

  /** B2 (v2 §3): DELETE archives; nothing is removed. Idempotent. */
  async deleteBranch(organizationId: string, id: string): Promise<{ id: string; deactivated: true; status: 'Archived' }> {
    const r = await this.prisma.branch.findFirst({ where: { id, organizationId } });
    if (!r) throw new NotFoundException('Branch not found.');
    if (r.status !== 'Archived') {
      await this.prisma.branch.update({ where: { id }, data: { status: 'Archived', version: { increment: 1 } } });
    }
    return { id, deactivated: true, status: 'Archived' };
  }

  private async countBranchReferences(id: string) {
    const [vacancyRequests, vacancies] = await Promise.all([
      this.prisma.vacancyRequest.count({ where: { branchId: id } }),
      this.prisma.vacancy.count({ where: { branchId: id } }),
    ]);
    return {
      total: vacancyRequests + vacancies,
      breakdown: { vacancyRequests, vacancies },
    };
  }

  // ─── Position ──────────────────────────────────────────────────

  async listPositions(organizationId: string): Promise<PositionRecord[]> {
    const records = await this.prisma.position.findMany({
      where: { organizationId },
      orderBy: { code: 'asc' },
    });
    return records.map(r => ({
      id: r.id,
      organizationId: r.organizationId,
      code: r.code,
      title: r.title,
      description: r.description,
      metadata: (r.metadata as Record<string, unknown> | null) ?? null,
      status: r.status,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async getPosition(organizationId: string, id: string): Promise<PositionRecord> {
    const r = await this.prisma.position.findFirst({ where: { id, organizationId } });
    if (!r) throw new NotFoundException('Position not found.');
    return {
      id: r.id,
      organizationId: r.organizationId,
      code: r.code,
      title: r.title,
      description: r.description,
      metadata: (r.metadata as Record<string, unknown> | null) ?? null,
      status: r.status,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async createPosition(organizationId: string, data: CreatePositionDto): Promise<PositionRecord> {
    const r = await this.prisma.$transaction((tx) => this.createPositionInTransaction(tx, organizationId, data));
    return {
      id: r.id,
      organizationId: r.organizationId,
      code: r.code,
      title: r.title,
      description: r.description,
      metadata: (r.metadata as Record<string, unknown> | null) ?? null,
      status: r.status,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async archivePosition(organizationId: string, id: string): Promise<PositionRecord> {
    const r = await this.prisma.position.findFirst({ where: { id, organizationId } });
    if (!r) throw new NotFoundException('Position not found.');
    if (r.status === 'Archived') throw new BadRequestException('Position is already archived.');
    const updated = await this.prisma.position.update({ where: { id }, data: { status: 'Archived', version: { increment: 1 } } });
    return {
      id: updated.id,
      organizationId: updated.organizationId,
      code: updated.code,
      title: updated.title,
      description: updated.description,
      metadata: (updated.metadata as Record<string, unknown> | null) ?? null,
      status: updated.status,
      version: updated.version,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async restorePosition(organizationId: string, id: string): Promise<PositionRecord> {
    const r = await this.prisma.position.findFirst({ where: { id, organizationId } });
    if (!r) throw new NotFoundException('Position not found.');
    if (r.status === 'Active') throw new BadRequestException('Position is already active.');
    const peers = await this.prisma.position.findMany({ where: { organizationId, id: { not: id } }, select: { id: true, title: true } });
    if (peers.some((p) => catalogKey(p.title) === catalogKey(r.title))) {
      throw new ConflictException('Another position with the same title already exists in this organization.');
    }
    const updated = await this.prisma.position.update({ where: { id }, data: { status: 'Active', version: { increment: 1 } } });
    return {
      id: updated.id,
      organizationId: updated.organizationId,
      code: updated.code,
      title: updated.title,
      description: updated.description,
      metadata: (updated.metadata as Record<string, unknown> | null) ?? null,
      status: updated.status,
      version: updated.version,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  /** B2 (v2 §3): DELETE archives; nothing is removed. Idempotent. */
  async deletePosition(organizationId: string, id: string): Promise<{ id: string; deactivated: true; status: 'Archived' }> {
    const r = await this.prisma.position.findFirst({ where: { id, organizationId } });
    if (!r) throw new NotFoundException('Position not found.');
    if (r.status !== 'Archived') {
      await this.prisma.position.update({ where: { id }, data: { status: 'Archived', version: { increment: 1 } } });
    }
    return { id, deactivated: true, status: 'Archived' };
  }

  private async countPositionReferences(id: string) {
    const [vacancyRequests, vacancies] = await Promise.all([
      this.prisma.vacancyRequest.count({ where: { positionId: id } }),
      this.prisma.vacancy.count({ where: { positionId: id } }),
    ]);
    return {
      total: vacancyRequests + vacancies,
      breakdown: { vacancyRequests, vacancies },
    };
  }

  // ─── Transactional Create Helpers (used by BulkImportService) ──

  async createBranchInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: string,
    data: CreateBranchDto,
  ) {
    const name = normalizeCatalogText(data.name);
    if (!name) throw new BadRequestException('Branch name is required.');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`master-data:${organizationId}:branch`}))`;
    const existing = await tx.branch.findMany({ where: { organizationId }, select: { id: true, name: true } });
    if (existing.some((item) => catalogKey(item.name) === catalogKey(name))) {
      throw new ConflictException('Branch code or name already exists in this organization.');
    }
    const country = this.normalizeBranchCountry(data.country);
    const code = await this.resolveCode(tx, organizationId, 'branch', 'BR', data.code);
    return tx.branch.create({
      data: {
        organizationId,
        code,
        name,
        country,
        city: normalizeBranchCity(data.city),
        timezone: data.timezone?.trim() || null,
        status: 'Active',
      },
    });
  }

  private normalizeBranchCountry(country?: string | null): 'EGY' | 'UAE' | 'SAU' {
    const normalized = country?.trim().toUpperCase() || 'EGY';
    if (normalized !== 'EGY' && normalized !== 'UAE' && normalized !== 'SAU') {
      throw new BadRequestException('Branch country must be EGY, UAE, or SAU.');
    }
    return normalized;
  }

  async createPositionInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: string,
    data: CreatePositionDto,
  ) {
    const title = normalizeCatalogText(data.title);
    if (!title) throw new BadRequestException('Position title is required.');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`master-data:${organizationId}:position`}))`;
    const existing = await tx.position.findMany({ where: { organizationId }, select: { id: true, title: true } });
    if (existing.some((item) => catalogKey(item.title) === catalogKey(title))) {
      throw new ConflictException('Position title already exists in this organization.');
    }
    const code = await this.resolveCode(tx, organizationId, 'position', 'POS', data.code);
    return tx.position.create({
      data: {
        organizationId,
        code,
        title,
        description: data.description?.trim() || null,
        ...(data.metadata ? { metadata: data.metadata as Prisma.InputJsonValue } : {}),
        status: 'Active',
      },
    });
  }

  // ─── Code Generation ───────────────────────────────────────────

  private async resolveCode(
    tx: Prisma.TransactionClient,
    organizationId: string,
    entityType: 'branch' | 'position',
    prefix: string,
    requestedCode?: string,
  ): Promise<string> {
    const explicitCode = requestedCode?.trim();
    const lockKey = `master-data:${organizationId}:${entityType}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

    if (explicitCode) {
      const duplicate = entityType === 'branch'
          ? await tx.branch.findFirst({ where: { organizationId, code: explicitCode }, select: { id: true } })
          : await tx.position.findFirst({ where: { organizationId, code: explicitCode }, select: { id: true } });
      if (duplicate) throw new ConflictException(`The code ${explicitCode} already exists in this organization.`);
      return explicitCode;
    }

    const records = entityType === 'branch'
        ? await tx.branch.findMany({ where: { organizationId }, select: { code: true } })
        : await tx.position.findMany({ where: { organizationId }, select: { code: true } });
    const highest = records.reduce((max, record) => {
      const match = record.code.match(/(\d+)$/);
      return Math.max(max, match ? Number(match[1]) : 0);
    }, 0);
    return `${prefix}-${String(highest + 1).padStart(4, '0')}`;
  }
}
