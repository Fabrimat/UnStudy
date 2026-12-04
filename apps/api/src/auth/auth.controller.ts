import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { config } from '../config';
import { MagicLinkDto, VerifyDto } from './auth.dto';
import { AuthService } from './auth.service';
import { IMPERSONATION_COOKIE, ImpersonationService } from './impersonation.service';
import { SESSION_COOKIE, setSessionCookie } from './session.guard';

// Fair to shared campus/office IPs (spec §6 asks for a per-email AND per-IP limit; the per-email
// limit of 5/hour already lives in AuthService, this is the IP side of it).
const MAGIC_LINKS_PER_IP_PER_HOUR = 30;

@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService, private impersonation: ImpersonationService) {}

  @Get('providers')
  providers() {
    return { google: config.google !== null, apple: config.apple !== null };
  }

  @Post('magic-link')
  @HttpCode(204)
  @Throttle({ default: { limit: MAGIC_LINKS_PER_IP_PER_HOUR, ttl: 3_600_000 } })
  async requestLink(@Body() dto: MagicLinkDto) {
    await this.auth.requestMagicLink(dto.email);
  }

  @Post('magic-link/verify')
  @HttpCode(204)
  async verify(@Body() dto: VerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await setSessionCookie(this.impersonation, req, res, await this.auth.verifyMagicLink(dto.token));
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const sid = req.cookies?.[SESSION_COOKIE];
    const imp = req.cookies?.[IMPERSONATION_COOKIE];
    // While an admin is signed in as a user, "log out" ends only the support session and the admin stays signed in:
    // the click happens in the user's UI, so it means "leave this account", not "end my own admin session".
    if (imp) {
      res.clearCookie(IMPERSONATION_COOKIE, { path: '/' });
      if (await this.impersonation.stop(imp, sid, 'logout')) return;
    }
    await this.auth.logout(sid);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  // "Return to your account". Not behind AdminGuard (the request is impersonating); a POST, so the global origin
  // check is its CSRF defence. Idempotent: always 204 and always clears the cookie. Only the admin session that
  // started the impersonation can end it.
  @Post('impersonation/stop')
  @HttpCode(204)
  async stopImpersonation(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.impersonation.stop(req.cookies?.[IMPERSONATION_COOKIE], req.cookies?.[SESSION_COOKIE], 'returned');
    res.clearCookie(IMPERSONATION_COOKIE, { path: '/' });
  }
}
