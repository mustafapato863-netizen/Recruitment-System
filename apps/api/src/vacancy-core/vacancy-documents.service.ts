import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthUser, JdCriteriaDefinition, ParsedJdPreview, VacancyDocumentItem } from '@recruitflow/contracts';
// Runtime constructor metadata is required by NestJS dependency injection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
import { DocumentStorageService } from '../documents/document-storage.service';
import { CompositeDocumentExtractor } from '../resume/extraction/composite-document-extractor';
import { ResumeSourceFactory } from '../resume/source/resume-source.factory';
import { JdParserService } from './jd-parser.service';
import { AccessControlService } from '../access-control/access-control.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */

@Injectable()
export class VacancyDocumentsService {
  private readonly logger = new Logger(VacancyDocumentsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly storage: DocumentStorageService,
    private readonly jdParser: JdParserService,
    private readonly accessControl: AccessControlService,
    @Optional() private readonly extractor?: CompositeDocumentExtractor,
    @Optional() private readonly sourceFactory?: ResumeSourceFactory,
  ) {}

  async previewJd(
    file?: { originalname: string; mimetype: string; size: number; buffer: Buffer },
    text?: string,
    fileName?: string,
  ): Promise<ParsedJdPreview> {
    let rawText = typeof text === 'string' ? text : '';
    const effectiveName = file?.originalname || fileName;

    if (file) {
      if (file.mimetype.includes('text') || file.originalname.endsWith('.txt')) {
        rawText = file.buffer.toString('utf8');
      } else if (this.extractor && this.sourceFactory) {
        try {
          const source = this.sourceFactory.createFromUploadedFile({
            originalname: file.originalname,
            mimetype: file.mimetype,
            size: file.size,
            buffer: file.buffer,
          });
          const extracted = await this.extractor.extract(source);
          rawText = extracted.rawText || '';
        } catch (err: unknown) {
          this.logger.warn(`Failed extracting text from JD preview ${file.originalname}: ${err}`);
          throw new BadRequestException('Could not read text from this document. Try a searchable PDF, Word (.docx), or text file.');
        }
      }
    }

    if (rawText.trim().length < 10) {
      throw new BadRequestException('No readable text found. Try a searchable PDF, Word document, or paste the JD text.');
    }

    return this.jdParser.parseJdPreview(rawText, effectiveName);
  }

  /**
   * Upload and process a JD document for an active or open Vacancy.
   */
  async uploadVacancyJd(
    organizationId: string,
    vacancyId: string,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
    user: AuthUser,
  ): Promise<{ document: VacancyDocumentItem; criteria: JdCriteriaDefinition }> {
    let vacancy = await this.prisma.vacancy.findFirst({
      where: { id: vacancyId, organizationId },
      select: { id: true, vacancyCode: true, requiredSkills: true, status: true, vacancyRequestId: true },
    });
    if (!vacancy) {
      vacancy = await this.prisma.vacancy.findFirst({
        where: { vacancyRequestId: vacancyId, organizationId },
        select: { id: true, vacancyCode: true, requiredSkills: true, status: true, vacancyRequestId: true },
      });
    }
    if (!vacancy) {
      const req = await this.prisma.vacancyRequest.findFirst({
        where: { id: vacancyId, organizationId },
        select: { id: true },
      });
      if (req) {
        return this.uploadRequisitionJd(organizationId, vacancyId, file, user);
      }
      throw new NotFoundException('Job not found.');
    }

    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const stored = await this.storage.put(organizationId, vacancyId, file.originalname, file.buffer);

    // Extract text from PDF, Word, or plain-text
    let extractionText: string;
    let parserStatus = 'Completed';

    if (file.mimetype.includes('text') || file.originalname.endsWith('.txt')) {
      extractionText = file.buffer.toString('utf8');
    } else if (this.extractor && this.sourceFactory) {
      try {
        const resumeSource = this.sourceFactory.createFromUploadedFile({
          originalname: file.originalname,
          mimetype: file.mimetype,
          size: file.size,
          buffer: file.buffer,
        });
        const extracted = await this.extractor.extract(resumeSource);
        extractionText = extracted.rawText || '';
      } catch (err: unknown) {
        this.logger.warn(`Failed extracting text from JD ${file.originalname}: ${err}`);
        parserStatus = 'Failed';
        // Never interpret binary PDF/DOCX bytes as real qualifications.
        extractionText = '';
      }
    } else {
      parserStatus = 'Unavailable';
      extractionText = '';
    }

    // Parse structured requirements
    const parsedCriteria = await this.jdParser.parseJdTextSmart(extractionText, vacancy.requiredSkills);

    // Create VacancyDocument row
    const doc = await this.prisma.vacancyDocument.create({
      data: {
        organizationId,
        vacancyId,
        documentType: 'JOB_DESCRIPTION',
        fileName: file.originalname,
        fileSize: file.size,
        mimeType: file.mimetype,
        storageKey: stored.storageKey,
        storageProvider: stored.provider,
        sha256,
        extractionText,
        parserStatus,
        uploadedById: user.userId,
      },
      include: { uploadedBy: { select: { displayName: true } } },
    });

    // Update Vacancy with parsed criteria and sync requiredSkills
    const updatedSkills = Array.from(
      new Set([
        ...vacancy.requiredSkills,
        ...parsedCriteria.mustHaveSkills.map((s) => s.name),
      ]),
    );

    await this.prisma.vacancy.update({
      where: { id: vacancyId },
      data: {
        jdCriteria: parsedCriteria as unknown as object,
        requiredSkills: updatedSkills,
        minExperienceYears: parsedCriteria.minExperienceYears ?? null,
      },
    });

    return {
      document: {
        id: doc.id,
        vacancyId: doc.vacancyId,
        documentType: doc.documentType,
        fileName: doc.fileName,
        fileSize: doc.fileSize,
        mimeType: doc.mimeType,
        parserStatus: doc.parserStatus,
        extractionText: doc.extractionText,
        uploadedByName: doc.uploadedBy?.displayName || null,
        createdAt: doc.createdAt.toISOString(),
      },
      criteria: parsedCriteria,
    };
  }

  /**
   * Upload and process a JD document for a VacancyRequest (Requisition).
   */
  async uploadRequisitionJd(
    organizationId: string,
    vacancyRequestId: string,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
    user: AuthUser,
  ): Promise<{ document: VacancyDocumentItem; criteria: JdCriteriaDefinition }> {
    const req = await this.prisma.vacancyRequest.findFirst({
      where: { id: vacancyRequestId, organizationId },
      select: { id: true, requestCode: true, status: true, jdCriteria: true, updatedAt: true },
    });
    if (!req) throw new NotFoundException('Requisition not found.');

    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const stored = await this.storage.put(organizationId, vacancyRequestId, file.originalname, file.buffer);

    let extractionText: string;
    let parserStatus = 'Completed';

    if (file.mimetype.includes('text') || file.originalname.endsWith('.txt')) {
      extractionText = file.buffer.toString('utf8');
    } else if (this.extractor && this.sourceFactory) {
      try {
        const resumeSource = this.sourceFactory.createFromUploadedFile({
          originalname: file.originalname,
          mimetype: file.mimetype,
          size: file.size,
          buffer: file.buffer,
        });
        const extracted = await this.extractor.extract(resumeSource);
        extractionText = extracted.rawText || '';
      } catch (err: unknown) {
        this.logger.warn(`Failed extracting text from JD ${file.originalname}: ${err}`);
        parserStatus = 'Failed';
        // Never interpret binary PDF/DOCX bytes as real qualifications.
        extractionText = '';
      }
    } else {
      parserStatus = 'Unavailable';
      extractionText = '';
    }

    const parsedCriteria = await this.jdParser.parseJdTextSmart(extractionText, []);

    const doc = await this.prisma.vacancyDocument.create({
      data: {
        organizationId,
        vacancyRequestId,
        documentType: 'JOB_DESCRIPTION',
        fileName: file.originalname,
        fileSize: file.size,
        mimeType: file.mimetype,
        storageKey: stored.storageKey,
        storageProvider: stored.provider,
        sha256,
        extractionText,
        parserStatus,
        uploadedById: user.userId,
      },
      include: { uploadedBy: { select: { displayName: true } } },
    });

    const reviewedCriteria = req.jdCriteria as unknown as JdCriteriaDefinition | null;
    if (!reviewedCriteria?.reviewedOnRequisition && parserStatus === 'Completed' && extractionText.trim()) {
      await this.prisma.vacancyRequest.updateMany({
        where: { id: vacancyRequestId, organizationId, updatedAt: req.updatedAt },
        data: { jdCriteria: parsedCriteria as unknown as object },
      });
    }

    return {
      document: {
        id: doc.id,
        vacancyRequestId: doc.vacancyRequestId,
        documentType: doc.documentType,
        fileName: doc.fileName,
        fileSize: doc.fileSize,
        mimeType: doc.mimeType,
        parserStatus: doc.parserStatus,
        extractionText: doc.extractionText,
        uploadedByName: doc.uploadedBy?.displayName || null,
        createdAt: doc.createdAt.toISOString(),
      },
      criteria: reviewedCriteria?.reviewedOnRequisition ? reviewedCriteria : parsedCriteria,
    };
  }

  /**
   * Get JD details and criteria for a vacancy or vacancy request.
   */
  async getVacancyJd(organizationId: string, vacancyId: string): Promise<{ document: VacancyDocumentItem | null; criteria: JdCriteriaDefinition | null }> {
    let vacancy = await this.prisma.vacancy.findFirst({
      where: { id: vacancyId, organizationId },
      select: {
        id: true,
        jdCriteria: true,
        vacancyRequestId: true,
        documents: {
          where: { documentType: 'JOB_DESCRIPTION' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { uploadedBy: { select: { displayName: true } } },
        },
      },
    });

    if (!vacancy) {
      vacancy = await this.prisma.vacancy.findFirst({
        where: { vacancyRequestId: vacancyId, organizationId },
        select: {
          id: true,
          jdCriteria: true,
          vacancyRequestId: true,
          documents: {
            where: { documentType: 'JOB_DESCRIPTION' },
            orderBy: { createdAt: 'desc' },
            take: 1,
            include: { uploadedBy: { select: { displayName: true } } },
          },
        },
      });
    }

    if (vacancy) {
      const doc = vacancy.documents[0] ?? (vacancy.vacancyRequestId ? await this.prisma.vacancyDocument.findFirst({
        where: { organizationId, vacancyRequestId: vacancy.vacancyRequestId, documentType: 'JOB_DESCRIPTION' },
        orderBy: { createdAt: 'desc' },
        include: { uploadedBy: { select: { displayName: true } } },
      }) : null);
      return {
        document: doc
          ? {
              id: doc.id,
              vacancyId: vacancy.id,
              vacancyRequestId: doc.vacancyRequestId,
              documentType: doc.documentType,
              fileName: doc.fileName,
              fileSize: doc.fileSize,
              mimeType: doc.mimeType,
              parserStatus: doc.parserStatus,
              extractionText: doc.extractionText,
              uploadedByName: doc.uploadedBy?.displayName || null,
              createdAt: doc.createdAt.toISOString(),
            }
          : null,
        criteria: (vacancy.jdCriteria as unknown as JdCriteriaDefinition) || null,
      };
    }

    const req = await this.prisma.vacancyRequest.findFirst({
      where: { id: vacancyId, organizationId },
      select: {
        id: true,
        jdCriteria: true,
        documents: {
          where: { documentType: 'JOB_DESCRIPTION' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { uploadedBy: { select: { displayName: true } } },
        },
      },
    });

    if (!req) throw new NotFoundException('Job not found.');

    const doc = req.documents[0] ?? null;
    return {
      document: doc
        ? {
            id: doc.id,
            vacancyRequestId: doc.vacancyRequestId,
            documentType: doc.documentType,
            fileName: doc.fileName,
            fileSize: doc.fileSize,
            mimeType: doc.mimeType,
            parserStatus: doc.parserStatus,
            extractionText: doc.extractionText,
            uploadedByName: doc.uploadedBy?.displayName || null,
            createdAt: doc.createdAt.toISOString(),
          }
        : null,
      criteria: (req.jdCriteria as unknown as JdCriteriaDefinition) || null,
    };
  }

  /**
   * Recruiter review: Update and/or lock criteria.
   */
  async updateVacancyCriteria(
    organizationId: string,
    vacancyId: string,
    criteria: Partial<JdCriteriaDefinition>,
    user: AuthUser,
  ): Promise<JdCriteriaDefinition> {
    let vacancy = await this.prisma.vacancy.findFirst({
      where: { id: vacancyId, organizationId },
      select: { id: true, jdCriteria: true, requiredSkills: true, vacancyRequestId: true },
    });
    if (!vacancy) {
      vacancy = await this.prisma.vacancy.findFirst({
        where: { vacancyRequestId: vacancyId, organizationId },
        select: { id: true, jdCriteria: true, requiredSkills: true, vacancyRequestId: true },
      });
    }

    if (vacancy) {
      const current = (vacancy.jdCriteria as unknown as JdCriteriaDefinition) || this.jdParser.parseJdText('', vacancy.requiredSkills);

      const updated: JdCriteriaDefinition = {
        ...current,
        ...criteria,
        version: (current.version || 1) + 1,
        weights: criteria.weights || current.weights || { skills: 50, experience: 30, education: 10, languages: 10 },
        mustHaveSkills: criteria.mustHaveSkills || current.mustHaveSkills || [],
        niceToHaveSkills: criteria.niceToHaveSkills || current.niceToHaveSkills || [],
        knockoutRules: criteria.knockoutRules || current.knockoutRules || [],
      };

      if (criteria.isLocked && !current.isLocked) {
        updated.isLocked = true;
        updated.lockedAt = new Date().toISOString();
        updated.lockedById = user.userId;
        updated.lockedByName = user.userId;
      }

      const newSkills = Array.from(new Set([...updated.mustHaveSkills.map((s) => s.name)]));

      await this.prisma.vacancy.update({
        where: { id: vacancy.id },
        data: {
          jdCriteria: updated as unknown as object,
          requiredSkills: newSkills.length > 0 ? newSkills : vacancy.requiredSkills,
          minExperienceYears: updated.minExperienceYears ?? null,
        },
      });

      if (vacancy.vacancyRequestId) {
        await this.prisma.vacancyRequest.update({
          where: { id: vacancy.vacancyRequestId },
          data: { jdCriteria: updated as unknown as object },
        }).catch(() => null);
      }

      return updated;
    }

    const req = await this.prisma.vacancyRequest.findFirst({
      where: { id: vacancyId, organizationId },
      select: { id: true, jdCriteria: true },
    });
    if (!req) throw new NotFoundException('Job not found.');

    const current = (req.jdCriteria as unknown as JdCriteriaDefinition) || this.jdParser.parseJdText('', []);

    const updated: JdCriteriaDefinition = {
      ...current,
      ...criteria,
      version: (current.version || 1) + 1,
      weights: criteria.weights || current.weights || { skills: 50, experience: 30, education: 10, languages: 10 },
      mustHaveSkills: criteria.mustHaveSkills || current.mustHaveSkills || [],
      niceToHaveSkills: criteria.niceToHaveSkills || current.niceToHaveSkills || [],
      knockoutRules: criteria.knockoutRules || current.knockoutRules || [],
    };

    if (criteria.isLocked && !current.isLocked) {
      updated.isLocked = true;
      updated.lockedAt = new Date().toISOString();
      updated.lockedById = user.userId;
      updated.lockedByName = user.userId;
    }

    await this.prisma.vacancyRequest.update({
      where: { id: req.id },
      data: {
        jdCriteria: updated as unknown as object,
      },
    });

    return updated;
  }

  /**
   * Save written or edited JD text, parse competencies, and create a document record.
   */
  async saveJdText(
    organizationId: string,
    targetId: string,
    text: string,
    user: AuthUser,
    fileName = 'job_description.txt',
  ): Promise<{ document: VacancyDocumentItem; criteria: JdCriteriaDefinition }> {
    let vacancy = await this.prisma.vacancy.findFirst({
      where: { id: targetId, organizationId },
      select: { id: true, vacancyCode: true, requiredSkills: true, status: true, vacancyRequestId: true },
    });
    if (!vacancy) {
      vacancy = await this.prisma.vacancy.findFirst({
        where: { vacancyRequestId: targetId, organizationId },
        select: { id: true, vacancyCode: true, requiredSkills: true, status: true, vacancyRequestId: true },
      });
    }

    const extractionText = text || '';
    const buffer = Buffer.from(extractionText, 'utf8');
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const stored = await this.storage.put(organizationId, targetId, fileName, buffer);

    if (vacancy) {
      const parsedCriteria = await this.jdParser.parseJdTextSmart(extractionText, vacancy.requiredSkills);

      const doc = await this.prisma.vacancyDocument.create({
        data: {
          organizationId,
          vacancyId: vacancy.id,
          vacancyRequestId: vacancy.vacancyRequestId ?? null,
          documentType: 'JOB_DESCRIPTION',
          fileName,
          fileSize: buffer.length,
          mimeType: 'text/plain',
          storageKey: stored.storageKey,
          storageProvider: stored.provider,
          sha256,
          extractionText,
          parserStatus: 'Completed',
          uploadedById: user.userId,
        },
        include: { uploadedBy: { select: { displayName: true } } },
      });

      const updatedSkills = Array.from(
        new Set([
          ...vacancy.requiredSkills,
          ...parsedCriteria.mustHaveSkills.map((s) => s.name),
        ]),
      );

      await this.prisma.vacancy.update({
        where: { id: vacancy.id },
        data: {
          jdCriteria: parsedCriteria as unknown as object,
          requiredSkills: updatedSkills,
          minExperienceYears: parsedCriteria.minExperienceYears ?? null,
        },
      });

      if (vacancy.vacancyRequestId) {
        await this.prisma.vacancyRequest.update({
          where: { id: vacancy.vacancyRequestId },
          data: { jdCriteria: parsedCriteria as unknown as object },
        }).catch(() => null);
      }

      return {
        document: {
          id: doc.id,
          vacancyId: doc.vacancyId,
          documentType: doc.documentType,
          fileName: doc.fileName,
          fileSize: doc.fileSize,
          mimeType: doc.mimeType,
          parserStatus: doc.parserStatus,
          extractionText: doc.extractionText,
          uploadedByName: doc.uploadedBy?.displayName || null,
          createdAt: doc.createdAt.toISOString(),
        },
        criteria: parsedCriteria,
      };
    }

    const req = await this.prisma.vacancyRequest.findFirst({
      where: { id: targetId, organizationId },
      select: { id: true },
    });
    if (!req) throw new NotFoundException('Job not found.');

    const parsedCriteria = await this.jdParser.parseJdTextSmart(extractionText, []);

    const doc = await this.prisma.vacancyDocument.create({
      data: {
        organizationId,
        vacancyRequestId: req.id,
        documentType: 'JOB_DESCRIPTION',
        fileName,
        fileSize: buffer.length,
        mimeType: 'text/plain',
        storageKey: stored.storageKey,
        storageProvider: stored.provider,
        sha256,
        extractionText,
        parserStatus: 'Completed',
        uploadedById: user.userId,
      },
      include: { uploadedBy: { select: { displayName: true } } },
    });

    await this.prisma.vacancyRequest.update({
      where: { id: req.id },
      data: {
        jdCriteria: parsedCriteria as unknown as object,
      },
    });

    return {
      document: {
        id: doc.id,
        vacancyRequestId: doc.vacancyRequestId,
        documentType: doc.documentType,
        fileName: doc.fileName,
        fileSize: doc.fileSize,
        mimeType: doc.mimeType,
        parserStatus: doc.parserStatus,
        extractionText: doc.extractionText,
        uploadedByName: doc.uploadedBy?.displayName || null,
        createdAt: doc.createdAt.toISOString(),
      },
      criteria: parsedCriteria,
    };
  }
}
