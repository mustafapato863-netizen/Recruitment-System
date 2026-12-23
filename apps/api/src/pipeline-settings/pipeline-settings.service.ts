import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { CreatePipelineTemplateDto, UpdatePipelineTemplateDto, CreatePipelineStageDto, UpdatePipelineStageDto, ReorderStagesDto } from './pipeline-settings.dto';
import type { PipelineTemplateItem, WorkflowBehaviorCode } from '@recruitflow/contracts';
import {
  MANDATORY_WORKFLOW_BEHAVIORS,
  WORKFLOW_BEHAVIOR_CODES,
  inferStageBehaviorCode,
  normalizeBehaviorCodeInput,
  validatePipelineStagesConfiguration,
  validateSlaDays,
} from '@recruitflow/validation';

const CANONICAL_PIPELINE_STAGES: ReadonlyArray<{
  name: string;
  stageType: string;
  behaviorCode: WorkflowBehaviorCode;
  sortOrder: number;
  required: boolean;
  isHiredStage: boolean;
}> = [
  { name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 0, required: true, isHiredStage: false },
  { name: 'Screening', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 1, required: true, isHiredStage: false },
  { name: 'Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 2, required: true, isHiredStage: false },
  { name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 3, required: true, isHiredStage: false },
  { name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 4, required: true, isHiredStage: false },
  { name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 5, required: true, isHiredStage: true },
  { name: 'Rejected', stageType: 'exit', behaviorCode: 'Rejected', sortOrder: 6, required: false, isHiredStage: false },
  { name: 'Withdrawn', stageType: 'exit', behaviorCode: 'Withdrawn', sortOrder: 7, required: false, isHiredStage: false },
];

@Injectable()
export class PipelineSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async listTemplates(organizationId: string): Promise<PipelineTemplateItem[]> {
    // B9 (v2 §11): one pipeline template. Only the default (else the oldest active) is listed;
    // extra legacy templates stay in the table but are hidden and can only be archived.
    const all = await this.prisma.pipelineTemplate.findMany({
      where: { organizationId, status: { not: 'Archived' } },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      select: { id: true },
      take: 1,
    });
    const templates = await this.prisma.pipelineTemplate.findMany({
      where: { organizationId, id: { in: all.map((t) => t.id) } },
      include: {
        _count: {
          select: { stages: { where: { status: { not: 'Archived' } } } }
        }
      }
    });

    // Pipeline templates are not related to vacancies in the current schema.
    // Return null so the UI can distinguish unavailable data from a real zero.
    return templates.map(t => ({
      id: t.id,
      name: t.name,
      isDefault: t.isDefault,
      status: t.status,
      stageCount: t._count.stages,
      vacancyCount: null,
    }));
  }

  async getTemplate(organizationId: string, id: string) {
    const template = await this.prisma.pipelineTemplate.findFirst({
      where: { id, organizationId, status: { not: 'Archived' } },
      include: {
        stages: {
          where: { status: { not: 'Archived' } },
          orderBy: { sortOrder: 'asc' }
        }
      }
    });

    if (!template) {
      throw new NotFoundException('Template not found');
    }

    if (template.stages.length === 0) {
      await this.prisma.pipelineStage.createMany({
        data: CANONICAL_PIPELINE_STAGES.map((stage) => ({
          templateId: template.id,
          ...stage,
          status: 'Active',
        })),
      });
      const hydrated = await this.prisma.pipelineTemplate.findFirst({
        where: { id, organizationId, status: { not: 'Archived' } },
        include: {
          stages: {
            where: { status: { not: 'Archived' } },
            orderBy: { sortOrder: 'asc' },
          },
        },
      });
      if (hydrated) return hydrated;
    }

    return template;
  }

  private async assertNoTemplate(organizationId: string) {
    if (await this.prisma.pipelineTemplate.count({ where: { organizationId, status: { not: 'Archived' } } })) {
      throw new ConflictException({ code: 'SINGLE_PIPELINE_TEMPLATE', message: 'There is one pipeline template. Edit its stages instead of adding another template.' });
    }
  }

  async createTemplate(organizationId: string, dto: CreatePipelineTemplateDto) {
    await this.assertNoTemplate(organizationId);
    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.pipelineTemplate.updateMany({ where: { organizationId, isDefault: true }, data: { isDefault: false } });
      }
      return tx.pipelineTemplate.create({
        data: {
          organizationId,
          name: dto.name.trim(),
          isDefault: dto.isDefault ?? false,
          status: 'Active',
          stages: {
            create: CANONICAL_PIPELINE_STAGES.map((stage) => ({ ...stage, status: 'Active' })),
          },
        },
      });
    });
  }

  async updateTemplate(organizationId: string, id: string, dto: UpdatePipelineTemplateDto) {
    const template = await this.prisma.pipelineTemplate.findFirst({ where: { id, organizationId, status: { not: 'Archived' } } });
    if (!template) throw new NotFoundException('Template not found');
    if (template.isDefault && dto.isDefault === false) {
      throw new ConflictException({ code: 'SINGLE_PIPELINE_TEMPLATE', message: 'The only pipeline template stays the default.' });
    }
    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.pipelineTemplate.updateMany({ where: { organizationId, id: { not: id }, isDefault: true }, data: { isDefault: false } });
      }
      return tx.pipelineTemplate.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          ...(dto.isDefault !== undefined && { isDefault: dto.isDefault }),
        },
      });
    });
  }

  async archiveTemplate(organizationId: string, id: string) {
    const template = await this.prisma.pipelineTemplate.findFirst({ where: { id, organizationId, status: { not: 'Archived' } } });
    if (!template) throw new NotFoundException('Template not found');
    if (template.isDefault) throw new ConflictException('The default template cannot be archived. Set another template as default first.');
    return this.prisma.pipelineTemplate.update({ where: { id }, data: { status: 'Archived', isDefault: false } });
  }

  async duplicateTemplate(organizationId: string, id: string) {
    await this.assertNoTemplate(organizationId);
    const template = await this.prisma.pipelineTemplate.findFirst({
      where: { id, organizationId, status: { not: 'Archived' } },
      include: { stages: { where: { status: { not: 'Archived' } } } }
    });

    if (!template) {
      throw new NotFoundException('Template not found');
    }

    return this.prisma.pipelineTemplate.create({
      data: {
        organizationId,
        name: `${template.name} (Copy)`,
        isDefault: false,
        status: 'Active',
        stages: {
          create: template.stages.map(stage => ({
            name: stage.name,
            stageType: stage.stageType,
            behaviorCode: stage.behaviorCode ?? inferStageBehaviorCode(stage),
            sortOrder: stage.sortOrder,
            slaDays: stage.slaDays,
            defaultOwner: stage.defaultOwner,
            entryGate: stage.entryGate,
            exitGate: stage.exitGate,
            required: stage.required,
            status: stage.status,
            // Phase C — Stage Automation
            emailTemplateId: stage.emailTemplateId,
            folded: stage.folded,
            isHiredStage: stage.isHiredStage,
            tooltip: stage.tooltip,
          }))
        }
      }
    });
  }

  async addStage(organizationId: string, templateId: string, dto: CreatePipelineStageDto) {
    const template = await this.prisma.pipelineTemplate.findFirst({
      where: { id: templateId, organizationId, status: { not: 'Archived' } }
    });
    if (!template) throw new NotFoundException('Template not found');

    const name = dto.name?.trim();
    if (!name) {
      throw new BadRequestException({
        code: 'INVALID_STAGE_CONFIG',
        message: 'Stage name is required.',
        fields: { name: ['Stage name is required.'] },
      });
    }
    const stageType = dto.stageType?.trim() || 'custom';

    if (dto.behaviorCode !== undefined && dto.behaviorCode !== null && dto.behaviorCode !== '') {
      const normalizedBehavior = normalizeBehaviorCodeInput(dto.behaviorCode);
      if (!normalizedBehavior) {
        throw new BadRequestException({
          code: 'INVALID_STAGE_CONFIG',
          message: `Unsupported behaviorCode "${dto.behaviorCode}".`,
          fields: {
            behaviorCode: [`Unsupported behaviorCode "${dto.behaviorCode}". Allowed values: ${WORKFLOW_BEHAVIOR_CODES.join(', ')}.`],
          },
        });
      }
    }

    const slaError = validateSlaDays(dto.slaDays);
    if (slaError) {
      throw new BadRequestException({
        code: 'INVALID_STAGE_CONFIG',
        message: slaError,
        fields: { slaDays: [slaError] },
      });
    }

    const activeStages = await this.prisma.pipelineStage.findMany({
      where: { templateId, status: { not: 'Archived' } },
      orderBy: { sortOrder: 'asc' },
    });

    if (activeStages.some((s) => s.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new ConflictException({
        code: 'DUPLICATE_STAGE_NAME',
        message: `Stage "${name}" already exists in this pipeline.`,
      });
    }

    const behaviorCode = dto.behaviorCode
      ? normalizeBehaviorCodeInput(dto.behaviorCode)!
      : inferStageBehaviorCode({ name, stageType, isHiredStage: dto.isHiredStage });
    const isHiredStage = dto.isHiredStage ?? behaviorCode === 'Joined';
    const isExitStage =
      behaviorCode === 'Rejected' ||
      behaviorCode === 'Withdrawn' ||
      stageType.toLowerCase() === 'exit' ||
      ['rejected', 'withdrawn', 'declined'].includes(stageType.toLowerCase());

    if ((isHiredStage || behaviorCode === 'Joined') && activeStages.some((s) => s.isHiredStage || inferStageBehaviorCode(s) === 'Joined')) {
      throw new BadRequestException({
        code: 'INVALID_STAGE_CONFIG',
        message: 'Only one terminal Joined stage is allowed in a pipeline.',
        fields: { behaviorCode: ['Only one terminal Joined stage is allowed in a pipeline.'] },
      });
    }

    let targetSort = dto.sortOrder;
    if (targetSort === undefined) {
      if (isExitStage) {
        targetSort = (activeStages[activeStages.length - 1]?.sortOrder ?? -1) + 1;
      } else {
        const firstExit = activeStages.find((s) => {
          const b = inferStageBehaviorCode(s);
          return s.stageType.toLowerCase() === 'exit' || b === 'Rejected' || b === 'Withdrawn';
        });
        targetSort = firstExit ? firstExit.sortOrder : ((activeStages[activeStages.length - 1]?.sortOrder ?? -1) + 1);
      }
    }

    const projected = [
      ...activeStages.map((s) => ({
        id: s.id,
        name: s.name,
        stageType: s.stageType,
        behaviorCode: s.behaviorCode,
        sortOrder: s.sortOrder >= targetSort! ? s.sortOrder + 1 : s.sortOrder,
        slaDays: s.slaDays,
        isHiredStage: s.isHiredStage,
        status: s.status,
      })),
      {
        name,
        stageType,
        behaviorCode,
        sortOrder: targetSort,
        slaDays: dto.slaDays ?? null,
        isHiredStage,
        status: 'Active',
      },
    ];
    const validation = validatePipelineStagesConfiguration(projected, { requireMandatoryStages: false });
    if (!validation.valid) {
      throw new BadRequestException({
        code: validation.code ?? 'INVALID_STAGE_CONFIG',
        message: validation.message ?? 'Invalid stage configuration.',
        fields: validation.fieldErrors,
      });
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.pipelineStage.updateMany({
        where: { templateId, status: { not: 'Archived' }, sortOrder: { gte: targetSort } },
        data: { sortOrder: { increment: 1 } },
      });

      return tx.pipelineStage.create({
        data: {
          templateId,
          name,
          stageType,
          behaviorCode,
          sortOrder: targetSort,
          status: 'Active',
          slaDays: dto.slaDays ?? null,
          defaultOwner: dto.defaultOwner ?? null,
          entryGate: dto.entryGate ?? null,
          exitGate: dto.exitGate ?? null,
          required: dto.required ?? false,
          // Phase C — Stage Automation
          emailTemplateId: dto.emailTemplateId ?? null,
          folded: dto.folded ?? false,
          isHiredStage,
          tooltip: dto.tooltip ?? null,
        }
      });
    });
  }

  async reorderStages(organizationId: string, templateId: string, dto: ReorderStagesDto) {
    const template = await this.prisma.pipelineTemplate.findFirst({
      where: { id: templateId, organizationId, status: { not: 'Archived' } }
    });
    if (!template) throw new NotFoundException('Template not found');

    const activeStages = await this.prisma.pipelineStage.findMany({
      where: { templateId, status: { not: 'Archived' } },
      orderBy: { sortOrder: 'asc' },
    });

    if (activeStages.length > 0) {
      const byId = new Map(activeStages.map((s) => [s.id, s]));
      const unknownId = dto.stageIds.find((id) => !byId.has(id));
      if (unknownId || dto.stageIds.length !== activeStages.length || new Set(dto.stageIds).size !== activeStages.length) {
        throw new BadRequestException({
          code: 'INVALID_STAGE_CONFIG',
          message: 'Reorder must include every active stage in the pipeline exactly once.',
          fields: { stageIds: ['Provide all active stage IDs in the desired order without duplicates.'] },
        });
      }
      const reordered = dto.stageIds.map((id, index) => {
        const s = byId.get(id)!;
        return {
          id: s.id,
          name: s.name,
          stageType: s.stageType,
          behaviorCode: s.behaviorCode,
          sortOrder: index,
          slaDays: s.slaDays,
          isHiredStage: s.isHiredStage,
          status: s.status,
        };
      });
      const validation = validatePipelineStagesConfiguration(reordered, { requireMandatoryStages: false });
      if (!validation.valid) {
        throw new BadRequestException({
          code: validation.code ?? 'INVALID_STAGE_CONFIG',
          message: validation.message ?? 'Invalid stage order.',
          fields: validation.fieldErrors,
        });
      }
    }

    const updates = dto.stageIds.map((id, index) =>
      this.prisma.pipelineStage.update({
        where: { id, templateId },
        data: { sortOrder: index }
      })
    );

    return this.prisma.$transaction(updates);
  }

  async updateStage(organizationId: string, templateId: string, stageId: string, dto: UpdatePipelineStageDto) {
    const template = await this.prisma.pipelineTemplate.findFirst({
      where: { id: templateId, organizationId, status: { not: 'Archived' } }
    });
    if (!template) throw new NotFoundException('Template not found');

    const existing = await this.prisma.pipelineStage.findFirst({
      where: { id: stageId, templateId, status: { not: 'Archived' } },
    });
    if (!existing) throw new NotFoundException('Stage not found');

    let nextName: string | undefined;
    if (dto.name !== undefined) {
      nextName = dto.name.trim();
      if (!nextName) {
        throw new BadRequestException({
          code: 'INVALID_STAGE_CONFIG',
          message: 'Stage name is required.',
          fields: { name: ['Stage name is required.'] },
        });
      }
      const duplicate = await this.prisma.pipelineStage.findFirst({
        where: {
          templateId,
          id: { not: stageId },
          status: { not: 'Archived' },
          name: { equals: nextName, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (duplicate) {
        throw new ConflictException({
          code: 'DUPLICATE_STAGE_NAME',
          message: `Stage "${nextName}" already exists in this pipeline.`,
        });
      }
    }

    if (dto.behaviorCode !== undefined && dto.behaviorCode !== null && dto.behaviorCode !== '') {
      const normalized = normalizeBehaviorCodeInput(dto.behaviorCode);
      if (!normalized) {
        throw new BadRequestException({
          code: 'INVALID_STAGE_CONFIG',
          message: `Unsupported behaviorCode "${dto.behaviorCode}".`,
          fields: {
            behaviorCode: [`Unsupported behaviorCode "${dto.behaviorCode}". Allowed values: ${WORKFLOW_BEHAVIOR_CODES.join(', ')}.`],
          },
        });
      }
    }

    const slaError = validateSlaDays(dto.slaDays);
    if (slaError) {
      throw new BadRequestException({
        code: 'INVALID_STAGE_CONFIG',
        message: slaError,
        fields: { slaDays: [slaError] },
      });
    }

    if (dto.status !== undefined && !['Active', 'Inactive', 'Archived'].includes(dto.status)) {
      throw new BadRequestException({
        code: 'INVALID_STAGE_CONFIG',
        message: `Unsupported stage status "${dto.status}".`,
        fields: { status: ['Stage status must be Active, Inactive, or Archived.'] },
      });
    }

    const nextStageType = dto.stageType !== undefined ? dto.stageType.trim() : undefined;
    const activeStages = await this.prisma.pipelineStage.findMany({
      where: { templateId, status: { not: 'Archived' } },
      orderBy: { sortOrder: 'asc' },
    });

    const currentBehavior = inferStageBehaviorCode(existing);
    const nextBehavior = dto.behaviorCode !== undefined
      ? (normalizeBehaviorCodeInput(dto.behaviorCode) ?? inferStageBehaviorCode({
          name: nextName ?? existing.name,
          stageType: nextStageType ?? existing.stageType,
          isHiredStage: dto.isHiredStage ?? existing.isHiredStage,
        }))
      : dto.stageType !== undefined || dto.isHiredStage !== undefined
        ? inferStageBehaviorCode({
            name: nextName ?? existing.name,
            stageType: nextStageType ?? existing.stageType,
            behaviorCode: existing.behaviorCode,
            isHiredStage: dto.isHiredStage ?? existing.isHiredStage,
          })
        : currentBehavior;

    const nextStatus = dto.status ?? existing.status;
    const deactivating = nextStatus === 'Inactive' || nextStatus === 'Archived';

    // Mandatory control stages (Offer, Pre-Hire, Joined) cannot be removed/retyped away if they are the sole active instance.
    const otherActiveWithCurrentBehavior = activeStages.some(
      (s) => s.id !== stageId && s.status === 'Active' && inferStageBehaviorCode(s) === currentBehavior,
    );
    if (
      (MANDATORY_WORKFLOW_BEHAVIORS as readonly string[]).includes(currentBehavior) &&
      !otherActiveWithCurrentBehavior &&
      (deactivating || nextBehavior !== currentBehavior)
    ) {
      throw new BadRequestException({
        code: 'MANDATORY_STAGE_REQUIRED',
        message: `The mandatory "${currentBehavior}" control stage cannot be disabled or changed to "${nextBehavior}".`,
        fields: {
          [deactivating ? 'status' : 'behaviorCode']: [
            `The mandatory "${currentBehavior}" control stage must remain active.`,
          ],
        },
      });
    }

    if (deactivating && typeof (this.prisma as { application?: { count?: unknown } }).application?.count === 'function') {
      const activeApplicationCount = await this.prisma.application.count({
        where: { organizationId, stage: existing.name },
      });
      if (activeApplicationCount > 0) {
        throw new ConflictException({
          code: 'STAGE_IN_USE',
          message: `Cannot disable stage "${existing.name}" while ${activeApplicationCount} application(s) are still in it.`,
          details: { affectedStageId: stageId, activeApplicationCount },
        });
      }
    }

    const projected = activeStages.map((s) =>
      s.id === stageId
        ? {
            id: s.id,
            name: nextName ?? s.name,
            stageType: nextStageType ?? s.stageType,
            behaviorCode: nextBehavior,
            sortOrder: dto.sortOrder ?? s.sortOrder,
            slaDays: dto.slaDays !== undefined ? dto.slaDays : s.slaDays,
            isHiredStage: dto.isHiredStage !== undefined ? dto.isHiredStage : nextBehavior === 'Joined',
            status: nextStatus,
          }
        : {
            id: s.id,
            name: s.name,
            stageType: s.stageType,
            behaviorCode: s.behaviorCode,
            sortOrder: s.sortOrder,
            slaDays: s.slaDays,
            isHiredStage: s.isHiredStage,
            status: s.status,
          },
    );
    const validation = validatePipelineStagesConfiguration(projected, { requireMandatoryStages: false });
    if (!validation.valid) {
      throw new BadRequestException({
        code: validation.code ?? 'INVALID_STAGE_CONFIG',
        message: validation.message ?? 'Invalid stage configuration.',
        fields: validation.fieldErrors,
      });
    }

    const shouldRenameApplications =
      Boolean(nextName && nextName !== existing.name) &&
      typeof (this.prisma as { application?: { updateMany?: unknown } }).application?.updateMany === 'function';

    if (shouldRenameApplications && typeof this.prisma.$transaction === 'function') {
      return this.prisma.$transaction(async (tx) => {
        const updated = await tx.pipelineStage.update({
          where: { id: stageId, templateId },
          data: {
            ...(nextName !== undefined && { name: nextName }),
            ...(nextStageType !== undefined && { stageType: nextStageType }),
            behaviorCode: nextBehavior,
            ...(dto.status !== undefined && { status: dto.status }),
            ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
            ...(dto.slaDays !== undefined && { slaDays: dto.slaDays }),
            ...(dto.defaultOwner !== undefined && { defaultOwner: dto.defaultOwner }),
            ...(dto.entryGate !== undefined && { entryGate: dto.entryGate }),
            ...(dto.exitGate !== undefined && { exitGate: dto.exitGate }),
            ...(dto.required !== undefined && { required: dto.required }),
            // Phase C — Stage Automation
            ...(dto.emailTemplateId !== undefined && { emailTemplateId: dto.emailTemplateId }),
            ...(dto.folded !== undefined && { folded: dto.folded }),
            ...(dto.isHiredStage !== undefined && { isHiredStage: dto.isHiredStage }),
            ...(dto.tooltip !== undefined && { tooltip: dto.tooltip }),
          },
        });
        await tx.application.updateMany({
          where: { organizationId, stage: existing.name },
          data: { stage: nextName! },
        });
        return updated;
      });
    }

    return this.prisma.pipelineStage.update({
      where: { id: stageId, templateId },
      data: {
        ...(nextName !== undefined && { name: nextName }),
        ...(nextStageType !== undefined && { stageType: nextStageType }),
        behaviorCode: nextBehavior,
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        ...(dto.slaDays !== undefined && { slaDays: dto.slaDays }),
        ...(dto.defaultOwner !== undefined && { defaultOwner: dto.defaultOwner }),
        ...(dto.entryGate !== undefined && { entryGate: dto.entryGate }),
        ...(dto.exitGate !== undefined && { exitGate: dto.exitGate }),
        ...(dto.required !== undefined && { required: dto.required }),
        // Phase C — Stage Automation
        ...(dto.emailTemplateId !== undefined && { emailTemplateId: dto.emailTemplateId }),
        ...(dto.folded !== undefined && { folded: dto.folded }),
        ...(dto.isHiredStage !== undefined && { isHiredStage: dto.isHiredStage }),
        ...(dto.tooltip !== undefined && { tooltip: dto.tooltip }),
      }
    });
  }

  async deleteStage(organizationId: string, templateId: string, stageId: string) {
    const template = await this.prisma.pipelineTemplate.findFirst({
      where: { id: templateId, organizationId, status: { not: 'Archived' } }
    });
    if (!template) throw new NotFoundException('Template not found');

    const activeStages = await this.prisma.pipelineStage.findMany({
      where: { templateId, status: { not: 'Archived' } },
    });
    const existing = activeStages.find((s) => s.id === stageId);
    if (!existing) throw new NotFoundException('Stage not found');

    if (activeStages.length <= 1) {
      throw new ConflictException('A pipeline must retain at least one active stage.');
    }

    const behavior = inferStageBehaviorCode(existing);
    const hasReplacement = activeStages.some(
      (s) => s.id !== stageId && s.status === 'Active' && inferStageBehaviorCode(s) === behavior,
    );
    if ((MANDATORY_WORKFLOW_BEHAVIORS as readonly string[]).includes(behavior) && !hasReplacement) {
      throw new BadRequestException({
        code: 'MANDATORY_STAGE_REQUIRED',
        message: `The mandatory "${behavior}" control stage cannot be removed.`,
        fields: { stageId: [`The mandatory "${behavior}" control stage must remain active.`] },
      });
    }

    if (typeof (this.prisma as { application?: { count?: unknown } }).application?.count === 'function') {
      const activeApplicationCount = await this.prisma.application.count({
        where: { organizationId, stage: existing.name },
      });
      if (activeApplicationCount > 0) {
        throw new ConflictException({
          code: 'STAGE_IN_USE',
          message: `Cannot remove stage "${existing.name}" while ${activeApplicationCount} application(s) are still in it.`,
          details: { affectedStageId: stageId, activeApplicationCount },
        });
      }
    }

    return this.prisma.pipelineStage.update({ where: { id: stageId, templateId }, data: { status: 'Archived' } });
  }
}
