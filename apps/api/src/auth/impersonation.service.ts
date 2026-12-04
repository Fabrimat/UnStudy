import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Impersonation, Prisma, User } from '@summarize/db';
import { CookieOptions } from 'express';
import { page, PageQueryDto } from '../pagination';
import { PrismaService } from '../prisma.service';
import { randomToken, sha256 } from './tokens';

export const IMPERSONATION_COOKIE = 'imp';
export const IMPERSONATION_TTL_MS = 30 * 60_000;
// A browser-session cookie, no maxAge: the server is the only authority on expiry. With maxAge = TTL the browser would
// drop the cookie exactly when the row expires and the next request would arrive as the admin while the tab still shows
// the user's account; kept, the expired token hits the 401 + clear + end + audit path instead.
export const impersonationCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
});

export const AUDIT_ACTIONS = [
  'impersonation.start', 'impersonation.end', 'impersonation.write', 'impersonation.result', 'impersonation.read', 'impersonation.denied',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type AuditEntry = {
  actorId: string; subjectId: string; impersonationId?: string | null; action: AuditAction;
  method?: string; path?: string; status?: number; detail?: string;
};
export type AuditFilter = PageQueryDto & { subjectId?: string; actorId?: string; action?: string };

// Thrown for any `imp` cookie that is not a live impersonation: callers must answer 401 and clear the cookie,
// never fall back to the admin's own identity (a write would land on the admin's account).
export class ImpersonationEnded extends UnauthorizedException {
  constructor() {
    super({ statusCode: 401, code: 'impersonation_ended', message: 'The support session has ended' });
  }
}

// Request path without the query string (query values may carry tokens or search terms).
export const routePath = (req: { originalUrl?: string; url: string }) => String(req.originalUrl ?? req.url).split('?')[0];

@Injectable()
export class ImpersonationService {
  private logger = new Logger('Impersonation');

  constructor(private prisma: PrismaService) {}

  // The only writer of AuditLog. There is deliberately no update/delete anywhere.
  async audit(e: AuditEntry, db: Prisma.TransactionClient = this.prisma) {
    await db.auditLog.create({ data: { ...e, impersonationId: e.impersonationId ?? null } });
  }

  async start(actor: User, sidToken: string, subjectId: string) {
    if (subjectId === actor.id) throw new BadRequestException('You cannot sign in as yourself');
    const subject = await this.prisma.user.findUnique({ where: { id: subjectId } });
    if (!subject) throw new NotFoundException('User not found');
    if (subject.deletedAt) throw new ConflictException('User is deleted');
    if (subject.role === 'admin') throw new ForbiddenException('Admins cannot be impersonated');
    const token = randomToken();
    const id = sha256(token);
    const expiresAt = new Date(Date.now() + IMPERSONATION_TTL_MS);
    await this.prisma.$transaction(async (tx) => {
      await tx.impersonation.create({ data: { id, actorId: actor.id, subjectId, actorSessionId: sha256(sidToken), expiresAt } });
      await this.audit({ actorId: actor.id, subjectId, impersonationId: id, action: 'impersonation.start' }, tx);
    });
    this.logger.warn(`start: admin ${actor.id} as user ${subjectId}`);
    return { token, expiresAt };
  }

  // Ends a live row once (endedAt: null in the where makes it idempotent under concurrency) and audits the end.
  async end(imp: Pick<Impersonation, 'id' | 'actorId' | 'subjectId'>, reason: string, db?: Prisma.TransactionClient) {
    const run = async (tx: Prisma.TransactionClient) => {
      const { count } = await tx.impersonation.updateMany({ where: { id: imp.id, endedAt: null }, data: { endedAt: new Date(), endReason: reason } });
      if (count) await this.audit({ actorId: imp.actorId, subjectId: imp.subjectId, impersonationId: imp.id, action: 'impersonation.end', detail: reason }, tx);
      return count === 1;
    };
    const ended = db ? await run(db) : await this.prisma.$transaction(run);
    if (ended) this.logger.warn(`end (${reason}): admin ${imp.actorId} as user ${imp.subjectId}`);
    return ended;
  }

  // Ends the impersonation behind an `imp` token, but only for the admin session that started it
  // (a leaked `imp` token alone cannot end, let alone use, someone's support session).
  async stop(impToken: string | undefined, sidToken: string | undefined, reason: string) {
    if (!impToken || !sidToken) return false;
    const row = await this.prisma.impersonation.findUnique({ where: { id: sha256(impToken) } });
    if (!row || row.actorSessionId !== sha256(sidToken)) return false;
    return this.end(row, reason);
  }

  // Before an admin session is deleted (logout): its live rows get an explicit end record.
  async endAllForSession(sessionId: string, reason: string) {
    const live = await this.prisma.impersonation.findMany({ where: { actorSessionId: sessionId, endedAt: null } });
    for (const row of live) await this.end(row, reason);
  }

  // Account deletion: every live row where the user is the admin or the impersonated user ends first (inside its transaction).
  async endAllForUser(userId: string, reason: string, tx: Prisma.TransactionClient) {
    const live = await tx.impersonation.findMany({ where: { endedAt: null, OR: [{ actorId: userId }, { subjectId: userId }] } });
    for (const row of live) await this.end(row, reason, tx);
  }

  list(q: AuditFilter) {
    const where: Prisma.AuditLogWhereInput = { subjectId: q.subjectId || undefined, actorId: q.actorId || undefined, action: q.action || undefined };
    return page(
      this.prisma,
      q,
      (p) =>
        this.prisma.auditLog.findMany({
          where, ...p, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          include: { actor: { select: { id: true, email: true } }, subject: { select: { id: true, email: true } } },
        }),
      this.prisma.auditLog.count({ where }),
    );
  }
}
