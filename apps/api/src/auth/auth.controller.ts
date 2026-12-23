import { Controller, Post, Body, Res, Req, UseGuards, Get, HttpStatus, HttpCode } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { AuthService } from './auth.service';
import {
  LoginDto,
  RequestPasswordResetDto,
  CompletePasswordResetDto,
  RequestEmailVerificationDto,
  CompleteEmailVerificationDto,
  AcceptInvitationDto,
} from './auth.dto';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { Request, Response } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import type { AuthSessionResponse, AuthUser } from '@recruitflow/contracts';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';

type AuthCookieSameSite = 'lax' | 'strict' | 'none';
const DEFAULT_SESSION_HINT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function authCookieSameSite(): AuthCookieSameSite {
  const configured = process.env.AUTH_COOKIE_SAME_SITE?.trim().toLowerCase();
  if (configured === 'strict' || configured === 'none' || configured === 'lax') return configured;
  return 'lax';
}

export function authCookieOptions(path: string): {
  httpOnly: true;
  secure: boolean;
  sameSite: AuthCookieSameSite;
  path: string;
} {
  const sameSite = authCookieSameSite();
  return {
    httpOnly: true,
    // SameSite=None is rejected by browsers unless Secure is also enabled.
    secure: process.env.NODE_ENV === 'production' || sameSite === 'none',
    sameSite,
    path,
  };
}

export function sessionHintCookieOptions(): {
  httpOnly: true;
  secure: boolean;
  sameSite: AuthCookieSameSite;
  path: string;
  maxAge: number;
} {
  return {
    ...authCookieOptions('/api/v1/auth'),
    maxAge: DEFAULT_SESSION_HINT_MAX_AGE_MS,
  };
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() loginDto: LoginDto,
    @Res({ passthrough: true }) response: Response,
    @Req() request: Request,
  ) {
    const clientIp = request.ip || request.socket?.remoteAddress || 'unknown';
    const userAgent = request.headers?.['user-agent'];
    const result = await this.authService.login(loginDto.email, loginDto.password, clientIp, userAgent);

    response.cookie('access_token', result.accessToken, authCookieOptions('/api/v1'));
    response.cookie('refresh_token', result.refreshToken, authCookieOptions('/api/v1/auth/refresh'));
    response.cookie('rf_has_session', '1', sessionHintCookieOptions());

    return { user: result.user };
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async logout(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) response: Response) {
    await this.authService.logout(user.userId, user.organizationId, user.sessionId);

    response.cookie('access_token', '', {
      ...authCookieOptions('/api/v1'),
      maxAge: 0,
      expires: new Date(0),
    });
    response.cookie('refresh_token', '', {
      ...authCookieOptions('/api/v1/auth/refresh'),
      maxAge: 0,
      expires: new Date(0),
    });
    response.cookie('rf_has_session', '', {
      ...authCookieOptions('/api/v1/auth'),
      maxAge: 0,
      expires: new Date(0),
    });

    return { message: 'Logged out successfully' };
  }

  @Public()
  @Post('refresh')
  @UseGuards(AuthGuard('jwt-refresh'))
  @HttpCode(HttpStatus.OK)
  async refresh(
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const userAgent = request.headers?.['user-agent'];
    const rotated = await this.authService.rotateRefreshToken(
      user.userId,
      user.tokenVersion,
      user.sessionId,
      user.refreshVersion,
      userAgent,
    );
    const sessionId = rotated.sessionId ?? user.sessionId;
    const accessToken = await this.authService.generateAccessToken(
      user.userId,
      user.organizationId,
      rotated.tokenVersion,
      sessionId,
    );
    const refreshToken = await this.authService.generateRefreshToken(
      user.userId,
      user.organizationId,
      rotated.tokenVersion,
      sessionId,
      rotated.refreshVersion,
    );

    response.cookie('access_token', accessToken, authCookieOptions('/api/v1'));
    response.cookie('refresh_token', refreshToken, authCookieOptions('/api/v1/auth/refresh'));
    response.cookie('rf_has_session', '1', sessionHintCookieOptions());

    return { message: 'Token refreshed' };
  }

  @Public()
  @Get('session')
  @HttpCode(HttpStatus.OK)
  async getSession(@Req() request: Request): Promise<AuthSessionResponse> {
    const bearer = request.headers.authorization?.startsWith('Bearer ')
      ? request.headers.authorization.slice(7).trim()
      : undefined;
    const accessToken = request.cookies?.access_token || bearer;
    const user = await this.authService.resolveAccessTokenSession(accessToken);
    if (user) {
      return {
        authenticated: true,
        user,
        canRefresh: true,
      };
    }

    return {
      authenticated: false,
      user: null,
      canRefresh: Boolean(request.cookies?.rf_has_session || request.cookies?.refresh_token),
    };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getMe(@CurrentUser() user: AuthUser) {
    return this.authService.getUserProfile(user.userId);
  }

  // ─── M1: Password Recovery ─────────────────────────────────────

  @Public()
  @Post('password-reset/request')
  @HttpCode(HttpStatus.OK)
  async requestPasswordReset(@Body() body: RequestPasswordResetDto, @Req() request: Request) {
    return this.authService.requestPasswordReset(body, clientIpOf(request));
  }

  @Public()
  @Post('password-reset/complete')
  @HttpCode(HttpStatus.OK)
  async completePasswordReset(@Body() body: CompletePasswordResetDto, @Req() request: Request) {
    await this.authService.completePasswordReset(body, clientIpOf(request));
    return { message: 'Password has been reset successfully.' };
  }

  // ─── M1: Email Verification ────────────────────────────────────

  @Public()
  @Post('email-verification/request')
  @HttpCode(HttpStatus.OK)
  async requestEmailVerification(@Body() body: RequestEmailVerificationDto, @Req() request: Request) {
    return this.authService.requestEmailVerification(body, clientIpOf(request));
  }

  @Public()
  @Post('email-verification/complete')
  @HttpCode(HttpStatus.OK)
  async completeEmailVerification(@Body() body: CompleteEmailVerificationDto, @Req() request: Request) {
    await this.authService.completeEmailVerification(body, clientIpOf(request));
    return { message: 'Email verified successfully.' };
  }

  // ─── M1: Invitation Acceptance ─────────────────────────────────

  @Public()
  @Post('invitations/accept')
  @HttpCode(HttpStatus.OK)
  async acceptInvitation(@Body() body: AcceptInvitationDto, @Req() request: Request) {
    await this.authService.acceptInvitation(body, clientIpOf(request));
    return { message: 'Invitation accepted. You can now sign in.' };
  }
}

function clientIpOf(request: Request): string | undefined {
  return request.ip || request.socket?.remoteAddress || undefined;
}
