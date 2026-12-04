import { CallHandler, ExecutionContext, HttpException, HttpStatus, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Impersonation, User } from '@summarize/db';
import { catchError, from, mergeMap, Observable, throwError } from 'rxjs';
import { ImpersonationService, routePath } from './impersonation.service';
import { SAFE_METHODS } from './session.guard';

// One 'impersonation.write' row per non-GET request allowed while impersonating (SessionGuard already denied the rest).
// The insert is awaited before the response goes out, so the audit row exists once the client sees the result.
@Injectable()
export class ImpersonationAuditInterceptor implements NestInterceptor {
  private logger = new Logger('Impersonation');

  constructor(private impersonation: ImpersonationService, private reflector: Reflector) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest();
    const imp: Impersonation | undefined = req.impersonation;
    if (!imp || SAFE_METHODS.has(req.method)) return next.handle();
    const actor: User = req.actor;
    const write = async (status: number) => {
      try {
        await this.impersonation.audit({
          actorId: actor.id, subjectId: imp.subjectId, impersonationId: imp.id, action: 'impersonation.write',
          method: req.method, path: routePath(req), status,
        });
      } catch (e) {
        this.logger.error(`audit write failed: ${(e as Error).message}`);
      }
    };
    // Nest sets the status after the handler: @HttpCode, else 201 for POST and 200 otherwise.
    const ok = this.reflector.get<number>(HTTP_CODE_METADATA, ctx.getHandler()) ?? (req.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);
    return next.handle().pipe(
      mergeMap(async (v) => {
        await write(ok);
        return v;
      }),
      catchError((e) => from(write(e instanceof HttpException ? e.getStatus() : 500)).pipe(mergeMap(() => throwError(() => e)))),
    );
  }
}
