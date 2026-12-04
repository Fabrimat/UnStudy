import { CallHandler, ExecutionContext, HttpException, HttpStatus, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Impersonation, User } from '@summarize/db';
import { catchError, from, mergeMap, Observable, throwError } from 'rxjs';
import { AuditAction, ImpersonationService, routePath } from './impersonation.service';
import { SAFE_METHODS } from './session.guard';

// Audit while an admin is signed in as a user, fail closed: the row is inserted BEFORE the handler runs, so if the
// insert fails the request dies with a 500 and nothing happens unaudited.
// - Writes (non-GET that SessionGuard let through): 'impersonation.write' before (status null, outcome unknown yet),
//   then one 'impersonation.result' row with the status. AuditLog is append-only, so the status goes in a second row
//   instead of updating the first; the result row is best effort (the write is already recorded either way).
// - Reads marked with @AuditReadWhileImpersonating (summary content and downloads): one 'impersonation.read' row before.
//   Ordinary page reads are not logged.
@Injectable()
export class ImpersonationAuditInterceptor implements NestInterceptor {
  private logger = new Logger('Impersonation');

  constructor(private impersonation: ImpersonationService, private reflector: Reflector) {}

  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest();
    const imp: Impersonation | undefined = req.impersonation;
    if (!imp) return next.handle();
    const actor: User = req.actor;
    const row = (action: AuditAction, status?: number) =>
      this.impersonation.audit({ actorId: actor.id, subjectId: imp.subjectId, impersonationId: imp.id, action, method: req.method, path: routePath(req), status });

    if (SAFE_METHODS.has(req.method)) {
      if (this.reflector.getAllAndOverride<boolean>('auditRead', [ctx.getHandler(), ctx.getClass()])) await row('impersonation.read');
      return next.handle();
    }

    await row('impersonation.write'); // throws -> 500, the handler never runs
    const result = async (status: number) => {
      try {
        await row('impersonation.result', status);
      } catch (e) {
        this.logger.error(`audit result row failed: ${(e as Error).message}`);
      }
    };
    // Nest sets the status after the handler: @HttpCode, else 201 for POST and 200 otherwise.
    const ok = this.reflector.get<number>(HTTP_CODE_METADATA, ctx.getHandler()) ?? (req.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);
    return next.handle().pipe(
      mergeMap(async (v) => {
        await result(ok);
        return v;
      }),
      catchError((e) => from(result(e instanceof HttpException ? e.getStatus() : 500)).pipe(mergeMap(() => throwError(() => e)))),
    );
  }
}
