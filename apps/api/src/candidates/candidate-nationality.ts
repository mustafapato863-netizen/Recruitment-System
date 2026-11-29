import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@recruitflow/database';
import { findWorldNationality } from '../../../../packages/validation/src/nationalities';
import { findActiveReason } from '../master-data/reason-lists';

/** Accept an organization label or a standard country option. */
export async function resolveCandidateNationality(
  db: Pick<Prisma.TransactionClient, 'masterDataValue'>,
  organizationId: string,
  input: unknown,
): Promise<string> {
  const text = typeof input === 'string' ? input.trim() : '';
  if (text && text.length <= 60) {
    const configured = await findActiveReason(db, organizationId, 'nationalities', text);
    const value = configured?.name ?? findWorldNationality(text)?.value;
    if (value) return value;
  }
  throw new BadRequestException({
    code: 'NATIONALITY_NOT_IN_LIST',
    field: 'nationality',
    message: 'Pick a nationality from the list.',
  });
}
