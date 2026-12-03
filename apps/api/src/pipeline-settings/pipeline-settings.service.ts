import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { CreatePipelineTemplateDto, UpdatePipelineTemplateDto, CreatePipelineStageDto, UpdatePipelineStageDto, ReorderStagesDto } from './pipeline-settings.dto';
import type { PipelineTemplateItem } from '@recruitflow/contracts';

const CANONICAL_PIPELINE_STAGES: ReadonlyArray<{
  name: string;
  stageType: string;
  sortOrder: number;
  required: boolean;
  isHiredStage: boolean;
}> = [
  { name: 'Applied', stageType: 'Applied', sortOrder: 0, required: true, isHiredStage: false },
  { name: 'Screening', stageType: 'Screening', sortOrder: 1, required: true, isHiredStage: false },
  { name: 'Interview', stageType: 'Interview', sortOrder: 2, required: true, isHiredStage: false },
  { name: 'Offer', stageType: 'Offer', sortOrder: 3, required: true, isHiredStage: false },
  { name: 'Pre-Hire', stageType: 'Pre-Hire', sortOrder: 4, required: true, isHiredStage: false },
  { name: 'Joined', stageType: 'Joined', sortOrder: 5, required: true, isHiredStage: true },
  { name: 'Rejected', stageType: 'exit', sortOrder: 6, required: false, isHiredStage: false },
  { name: 'Withdrawn', stageType: 'exit', sortOrder: 7, required: false, isHiredStage: false },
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
    if (!name) throw new BadRequestException('Stage name is required.');
    const stageType = dto.stageType?.trim() || 'custom';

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

    const isExitStage = stageType.toLowerCase() === 'exit' || ['rejected', 'withdrawn', 'declined'].includes(stageType.toLowerCase());
    let targetSort = dto.sortOrder;
    if (targetSort === undefined) {
      if (isExitStage) {
        targetSort = (activeStages[activeStages.length - 1]?.sortOrder ?? -1) + 1;
      } else {
        const firstExit = activeStages.find((s) => s.stageType.toLowerCase() === 'exit');
        targetSort = firstExit ? firstExit.sortOrder : ((activeStages[activeStages.length - 1]?.sortOrder ?? -1) + 1);
      }
    }

    const isHiredStage = dto.isHiredStage ?? /^(joined|hired)$/i.test(stageType);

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
      if (!nextName) throw new BadRequestException('Stage name is required.');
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

    const nextStageType = dto.stageType !== undefined ? dto.stageType.trim() : undefined;

    return this.prisma.pipelineStage.update({
      where: { id: stageId, templateId },
      data: {
        ...(nextName !== undefined && { name: nextName }),
        ...(nextStageType !== undefined && { stageType: nextStageType }),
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

    const stageCount = await this.prisma.pipelineStage.count({ where: { templateId, status: { not: 'Archived' } } });
    if (stageCount <= 1) throw new ConflictException('A pipeline must retain at least one active stage.');
    return this.prisma.pipelineStage.update({ where: { id: stageId, templateId }, data: { status: 'Archived' } });
  }
}
