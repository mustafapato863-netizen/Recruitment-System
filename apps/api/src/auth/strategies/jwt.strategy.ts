import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { AuthUser } from '@recruitflow/contracts';
import { requireJwtSecret } from '../jwt-secrets';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (request: Record<string, { access_token?: string } | undefined>) => {
          return request?.cookies?.access_token || null;
        },
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: requireJwtSecret(configService, 'JWT_ACCESS_SECRET'),
    });
  }

  async validate(payload: { sub: string; tokenVersion: number; sid?: string }): Promise<AuthUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { userRoles: { where: { role: { status: 'Active' } }, include: { role: true } } },
    });

    if (!user || user.status !== 'Active' || user.tokenVersion !== payload.tokenVersion) {
      throw new UnauthorizedException('Token is invalid or expired');
    }

    if (payload.sid !== undefined) {
      if (typeof payload.sid !== 'string' || !payload.sid.trim()) {
        throw new UnauthorizedException('Token is invalid or expired');
      }
      const session = await this.prisma.userSession.findFirst({
        where: {
          id: payload.sid,
          userId: user.id,
          organizationId: user.organizationId,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (!session) {
        throw new UnauthorizedException('Session is invalid or revoked');
      }
    }

    return {
      userId: user.id,
      organizationId: user.organizationId,
      tokenVersion: user.tokenVersion,
      roleCodes: user.userRoles.map((userRole) => userRole.role.code),
      ...(payload.sid ? { sessionId: payload.sid } : {}),
      mustChangePassword: user.mustChangePassword ?? false,
    };
  }
}
