import { CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Impersonation, User } from '@summarize/db';
import { CookieOptions, Request, Response } from 'express';
import { AuthService, Principal, SESSION_TTL_MS } from './auth.service';
import { IMPERSONATION_COOKIE, ImpersonationEnded, ImpersonationService, routePath } from './impersonation.service';
import { LegalService } from './legal.service';

export const SESSION_COOKIE = 'sid';
export const cookieOptions: CookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  maxAge: SESSION_TTL_MS,
  path: '/',
};

export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Routes that stay reachable while the user still has legal documents to accept (/me, accept, ...).
export const AllowPendingLegal = () => SetMetadata('allowPendingLegal', true);

// While an admin is signed in as a user, every non-GET request is denied unless its handler or controller carries
// this mark. Default-deny keeps future endpoints safe: anything touching login methods, email, API keys, payments,
// legal consent or account deletion must never get it.
export const AllowWhileImpersonating = () => SetMetadata('allowWhileImpersonating', true);

// Reads worth recording while impersonating (summary text, file downloads): one 'impersonation.read' audit row each.
export const AuditReadWhileImpersonating = () => SetMetadata('auditRead', true);

// Resolves the principal from both cookies; an invalid `imp` cookie is cleared on the response before the 401.
export async function resolvePrincipal(auth: AuthService, req: Request, res: Response): Promise<Principal | null> {
  try {
    return await auth.principal(req.cookies?.[SESSION_COOKIE], req.cookies?.[IMPERSONATION_COOKIE]);
  } catch (e) {
    if (e instanceof ImpersonationEnded) res.clearCookie(IMPERSONATION_COOKIE, { path: '/' });
    throw e;
  }
}

// Every login sets the session cookie through here. A new login replaces the admin's session, so a support session
// running in this browser ends with it (best effort: login must never fail because of it).
export async function setSessionCookie(impersonation: ImpersonationService, req: Request, res: Response, token: string) {
  const imp = req.cookies?.[IMPERSONATION_COOKIE];
  if (imp) {
    await impersonation.stop(imp, req.cookies?.[SESSION_COOKIE], 'login').catch(() => undefined);
    res.clearCookie(IMPERSONATION_COOKIE, { path: '/' });
  }
  res.cookie(SESSION_COOKIE, token, cookieOptions);
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private auth: AuthService, private legal: LegalService, private impersonation: ImpersonationService, private reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Request & Record<string, unknown>>();
    const p = await resolvePrincipal(this.auth, req, ctx.switchToHttp().getResponse());
    if (!p) throw new UnauthorizedException();
    const flag = (key: string) => this.reflector.getAllAndOverride<boolean>(key, [ctx.getHandler(), ctx.getClass()]);
    const safe = SAFE_METHODS.has(req.method);
    // Before the legal gate, so a denied attempt is always audited (interceptors do not run when a guard throws).
    const audit = (action: 'impersonation.denied' | 'impersonation.write', detail?: string) =>
      this.impersonation.audit({
        actorId: p.actor!.id, subjectId: p.user.id, impersonationId: p.impersonation!.id, action, method: req.method, path: routePath(req), status: 403, detail,
      });
    if (p.impersonation && !safe && !flag('allowWhileImpersonating')) {
      await audit('impersonation.denied');
      throw new ForbiddenException({ statusCode: 403, code: 'forbidden_while_impersonating', message: 'Not available while signed in as this user' });
    }
    // An admin cannot accept for the user, so reads skip the legal gate to keep the account viewable; writes keep it.
    if (!flag('allowPendingLegal') && !(p.impersonation && safe) && (await this.legal.pending(p.user.id)).length) {
      // An allowed write that the legal gate refuses: still one write row (the interceptor will not run).
      if (p.impersonation) await audit('impersonation.write', 'legal_acceptance_required');
      throw new ForbiddenException({ code: 'legal_acceptance_required' });
    }
    req.user = p.user;
    req.actor = p.actor;
    req.impersonation = p.impersonation;
    return true;
  }
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user as User);

// The admin behind the request and the live impersonation, or null outside support access.
export const CurrentImpersonation = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest();
  return req.impersonation ? ({ actor: req.actor, impersonation: req.impersonation } as { actor: User; impersonation: Impersonation }) : null;
});
