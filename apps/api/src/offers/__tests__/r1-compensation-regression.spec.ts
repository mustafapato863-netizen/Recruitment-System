import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import { toMinorUnits } from '@recruitflow/validation';
import { validationExceptionFactory } from '../../common/errors/validation-exception';
import type { PrismaService } from '../../database/prisma.service';
import type { UserPermissionsService } from '../../common/user-permissions.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import { OfferDecisionService } from '../../manager-decision/offer-decision.service';
import { CreateOfferDto } from '../offers.dto';

const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  exceptionFactory: validationExceptionFactory,
});

describe('R1 compensation regression checks', () => {
  it('CreateOfferDto rejects negative component amounts at the validation boundary', async () => {
    await expect(
      pipe.transform(
        {
          applicationId: '10000000-0000-4000-8000-000000000001',
          components: [
            { type: 'Salary', name: 'Basic', amount: -100, currency: 'AED', frequency: 'Monthly', isTaxable: true },
          ],
        },
        { type: 'body', metatype: CreateOfferDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('toMinorUnits rounds negative half-cents symmetrically away from zero', () => {
    expect(toMinorUnits(0.995)).toBe(100);
    expect(toMinorUnits(-0.995)).toBe(-100);
  });

  it('OfferDecisionService.decide rejects negative legacy allowance amounts even when called directly', async () => {
    const ORG = '10000000-0000-4000-8000-000000000001';
    const mgr: AuthUser = { userId: 'u-mgr', organizationId: ORG, tokenVersion: 1, roleCodes: ['HIRING_MANAGER'] };
    const prisma = {
      offerVersion: { findFirst: vi.fn() },
      $transaction: vi.fn(),
    };
    const perms = { hasPermission: vi.fn().mockResolvedValue(true) };
    const service = new OfferDecisionService(
      prisma as unknown as PrismaService,
      perms as unknown as UserPermissionsService,
      { create: vi.fn() } as unknown as NotificationsService,
    );

    await expect(
      service.decide(mgr, 'off-1', 'ov-1', {
        decision: 'Approve',
        basePay: 12000,
        currency: 'AED',
        allowances: [{ name: 'Bad Allowance', amount: -50, frequency: 'Monthly' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
