import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { CreateWhatsAppTemplateDto, UpdateWhatsAppTemplateDto } from '../whatsapp-templates.dto';
import { WhatsAppTemplatesService } from '../whatsapp-templates.service';

describe('WhatsAppTemplatesService helpers', () => {
  it('renders supported placeholders', () => {
    const out = WhatsAppTemplatesService.render(
      'Hi {{candidateName}} for {{positionTitle}} at {{organizationName}}',
      {
        candidateName: 'Sara',
        positionTitle: 'Nurse',
        organizationName: 'SGH',
      },
    );
    expect(out).toBe('Hi Sara for Nurse at SGH');
  });

  it('builds wa.me URL with digits-only phone', () => {
    const url = WhatsAppTemplatesService.buildWaMeUrl('+966 50 123 4567', 'Hello');
    expect(url).toBe('https://wa.me/966501234567?text=Hello');
  });

  it('keeps unknown placeholders intact', () => {
    expect(WhatsAppTemplatesService.render('X {{missing}}', {})).toBe('X {{missing}}');
  });

  it('accepts Assessment and custom Master Data interview types in create and update DTOs', async () => {
    const assessment = await validate(plainToInstance(CreateWhatsAppTemplateDto, {
      name: 'Assessment invite',
      category: 'interview_invite',
      interviewType: 'Assessment',
      bodyTemplate: 'Hi {{candidateName}}',
    }));
    expect(assessment).toHaveLength(0);

    const custom = await validate(plainToInstance(UpdateWhatsAppTemplateDto, {
      interviewType: 'Clinical Panel',
    }));
    expect(custom).toHaveLength(0);

    const tooLong = await validate(plainToInstance(CreateWhatsAppTemplateDto, {
      name: 'Invalid type',
      category: 'interview_invite',
      interviewType: 'x'.repeat(61),
      bodyTemplate: 'Hi {{candidateName}}',
    }));
    expect(tooLong.some((err) => err.property === 'interviewType')).toBe(true);
  });

  it('trims interviewType and normalizes blank values to Any on create and update', async () => {
    const now = new Date('2026-10-15T10:00:00.000Z');
    const create = vi.fn().mockResolvedValue({
      id: 'tpl-1',
      organizationId: 'org-1',
      name: 'Panel invite',
      category: 'interview_invite',
      interviewType: 'Clinical Panel',
      bodyTemplate: 'Hi {{candidateName}}',
      isDefault: false,
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    });
    const update = vi.fn().mockResolvedValue({
      id: 'tpl-1',
      organizationId: 'org-1',
      name: 'Panel invite',
      category: 'interview_invite',
      interviewType: 'Any',
      bodyTemplate: 'Hi {{candidateName}}',
      isDefault: false,
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    });
    const prisma = {
      whatsAppTemplate: {
        create,
        findFirst: vi.fn().mockResolvedValue({ id: 'tpl-1', organizationId: 'org-1', status: 'Active' }),
        update,
      },
    };
    const service = new WhatsAppTemplatesService(prisma as never);

    await service.createTemplate('org-1', {
      name: 'Panel invite',
      category: 'interview_invite',
      interviewType: '  Clinical Panel  ',
      bodyTemplate: 'Hi {{candidateName}}',
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ interviewType: 'Clinical Panel' }),
    }));

    await service.updateTemplate('org-1', 'tpl-1', { interviewType: '   ' });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ interviewType: 'Any' }),
    }));
  });
});
