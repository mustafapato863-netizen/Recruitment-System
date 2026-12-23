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
export class JwtRefreshStrategy extends PassportStrategy(Strategy, 'jwt-refresh') {
  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (request: Record<string, { refresh_token?: string } | undefined>) => {
          return request?.cookies?.refresh_token || null;
        },
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: requireJwtSecret(configService, 'JWT_REFRESH_SECRET'),
    });
  }

  async validate(payload: { sub: string; tokenVersion: number; sid?: string; rv?: number }): Promise<AuthUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { userRoles: { where: { role: { status: 'Active' } }, include: { role: true } } },
    });

    if (!user || user.status !== 'Active' || user.tokenVersion !== payload.tokenVersion) {
      throw new UnauthorizedException('Token is invalid or expired');
    }

    let refreshVersion: number | undefined;
    if (payload.sid !== undefined) {
      if (typeof payload.sid !== 'string' || !payload.sid.trim() || typeof payload.rv !== 'number') {
        throw new UnauthorizedException('Refresh token is invalid or expired');
      }
      const session = await this.prisma.userSession.findFirst({
        where: {
          id: payload.sid,
          userId: user.id,
          organizationId: user.organizationId,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          refreshVersion: payload.rv,
        },
        select: { id: true, refreshVersion: true },
      });
      if (!session) {
        throw new UnauthorizedException('Session is invalid or revoked');
      }
      refreshVersion = session.refreshVersion;
    }

    return {
      userId: user.id,
      organizationId: user.organizationId,
      tokenVersion: user.tokenVersion,
      roleCodes: user.userRoles.map((userRole) => userRole.role.code),
      ...(payload.sid && refreshVersion !== undefined ? { sessionId: payload.sid, refreshVersion } : {}),
      mustChangePassword: user.mustChangePassword ?? false,
    };
  }
}
