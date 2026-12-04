import { CanActivate, ExecutionContext, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuthService, Principal } from '../auth/auth.service';
import { IMPERSONATION_COOKIE, ImpersonationEnded, routePath } from '../auth/impersonation.service';
import { resolvePrincipal } from '../auth/session.guard';

// Same resolver as SessionGuard (user row is read fresh, so a role change applies at once), then role=admin.
// Everyone else, including anonymous callers, gets 404: the admin routes do not reveal themselves.
// Any `imp` cookie means 404 too, live or not: no admin action (nor a nested impersonation) while signed in as a user.
// An invalid one still goes through the resolver so it is cleared (and a lapsed one ended and audited), but answers
// 404 rather than SessionGuard's 401, which would tell a probing client that this admin route exists.
@Injectable()
export class AdminGuard implements CanActivate {
  private logger = new Logger('Admin');

  constructor(private auth: AuthService) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    let p: Principal | null = null;
    try {
      p = await resolvePrincipal(this.auth, req, ctx.switchToHttp().getResponse());
    } catch (e) {
      throw e instanceof ImpersonationEnded ? new NotFoundException() : e;
    }
    if (!p || p.impersonation || req.cookies?.[IMPERSONATION_COOKIE] || p.user.role !== 'admin') throw new NotFoundException();
    req.user = p.user;
    this.logger.log(`admin ${p.user.id} ${req.method} ${routePath(req)}`);
    return true;
  }
}
