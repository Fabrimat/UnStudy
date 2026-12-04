import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ImpersonationService } from '../src/auth/impersonation.service';
import { sha256 } from '../src/auth/tokens';
import { PrismaService } from '../src/prisma.service';
import { createApp, loginAs, ORIGIN, resetDb } from './helpers';

const UUID = '00000000-0000-4000-8000-000000000000';

describe('admin impersonation', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  beforeAll(async () => {
    app = await createApp();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());
  beforeEach(() => resetDb(prisma));

  const http = () => request(app.getHttpServer());
  const get = (cookie: string, url: string) => http().get(`/api${url}`).set('Cookie', cookie);
  const send = (method: 'post' | 'patch' | 'delete', cookie: string, url: string, body: object = {}) =>
    http()[method](`/api${url}`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
  const admin = async (email = 'admin@x.com') => {
    const a = await loginAs(app, email);
    await prisma.user.update({ where: { id: a.user.id }, data: { role: 'admin' } });
    return a;
  };
  const sidOf = (cookie: string) => cookie.slice('sid='.length);
  // Starts through the service (the HTTP route is throttled to 20/hour per IP and this app lives for the whole file).
  const impersonate = async (a: { user: { id: string }; cookie: string }, subjectId: string) => {
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } });
    const { token } = await app.get(ImpersonationService).start(actor, sidOf(a.cookie), subjectId);
    return { imp: `imp=${token}`, both: `${a.cookie}; imp=${token}`, id: sha256(token) };
  };
  const audit = () => prisma.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
  const impCookie = (res: request.Response) => ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('imp='));

  it('is invisible to non-admins and anonymous callers', async () => {
    const u = await loginAs(app, 'u@x.com');
    const other = await loginAs(app, 'o@x.com');
    await http().post(`/api/admin/users/${other.user.id}/impersonate`).set('Origin', ORIGIN).expect(404);
    await send('post', u.cookie, `/admin/users/${other.user.id}/impersonate`).expect(404);
    await http().get('/api/admin/audit').expect(404);
    await get(u.cookie, '/admin/audit').expect(404);
    expect(await prisma.impersonation.count()).toBe(0);
  });

  it('refuses self, other admins, deleted and unknown users', async () => {
    const a = await admin();
    const b = await admin('admin2@x.com');
    const gone = await loginAs(app, 'gone@x.com');
    await prisma.user.update({ where: { id: gone.user.id }, data: { deletedAt: new Date() } });
    await send('post', a.cookie, `/admin/users/${a.user.id}/impersonate`).expect(400);
    await send('post', a.cookie, `/admin/users/${b.user.id}/impersonate`).expect(403);
    await send('post', a.cookie, `/admin/users/${gone.user.id}/impersonate`).expect(409);
    await send('post', a.cookie, `/admin/users/${UUID}/impersonate`).expect(404);
    expect(await prisma.impersonation.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it('acts as the user, denies sensitive writes, audits everything and returns to the same admin session', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const started = await send('post', a.cookie, `/admin/users/${u.user.id}/impersonate`).expect(204);
    const set = impCookie(started)!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/Max-Age=1800/);
    expect(set).toMatch(/SameSite=Lax/);
    expect(([] as string[]).concat(started.headers['set-cookie']).some((c) => c.startsWith('sid='))).toBe(false); // the admin session is untouched
    const both = `${a.cookie}; ${set.split(';')[0]}`;

    const me = await get(both, '/me').expect(200);
    expect(me.body).toMatchObject({ id: u.user.id, email: 'u@x.com', role: 'user', impersonation: { actorEmail: 'admin@x.com', subjectEmail: 'u@x.com' } });
    expect(new Date(me.body.impersonation.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);
    expect((await get(a.cookie, '/me').expect(200)).body).toMatchObject({ id: a.user.id, impersonation: null });

    // Every admin route and a nested impersonation are 404 while impersonating.
    await get(both, '/admin/users').expect(404);
    await get(both, '/admin/audit').expect(404);
    await send('post', both, `/admin/users/${u.user.id}/impersonate`).expect(404);
    await send('post', both, `/admin/users/${u.user.id}/credits`, { amount: 5, note: 'x' }).expect(404);

    // Default-deny: account deletion, legal consent and payments.
    const del = await send('delete', both, '/me', { confirm: 'u@x.com' }).expect(403);
    expect(del.body).toMatchObject({ code: 'forbidden_while_impersonating', message: expect.any(String) });
    expect((await send('post', both, '/me/legal/accept', { documents: [] })).body.code).toBe('forbidden_while_impersonating');
    const pay = await send('post', both, '/billing/checkout', { packId: 'small' });
    expect(pay.status).toBe(403);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: u.user.id } })).toMatchObject({ deletedAt: null });

    // Allowed writes act on the user and are audited, failures included.
    await send('patch', both, '/me/preferences', { language: 'it' }).expect(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.user.id } })).preferences).toEqual({ language: 'it' });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } })).preferences).toEqual({});
    await send('post', both, '/methods', { name: 'Mine', instructions: 'Be brief' }).expect(201);
    expect(await prisma.summaryMethod.count({ where: { userId: u.user.id } })).toBe(1);
    await send('delete', both, `/methods/${UUID}`).expect(404);

    const stop = await send('post', both, '/auth/impersonation/stop').expect(204);
    expect(impCookie(stop)).toMatch(/^imp=;/);
    await send('post', both, '/auth/impersonation/stop').expect(204); // idempotent

    // The same sid works as the admin again, without a new login; the old imp cookie is dead.
    expect((await get(a.cookie, '/me').expect(200)).body).toMatchObject({ id: a.user.id, role: 'admin', impersonation: null });
    await get(a.cookie, '/admin/users').expect(200);
    expect((await get(both, '/me').expect(401)).body.code).toBe('impersonation_ended');
    expect(await prisma.session.count({ where: { userId: a.user.id } })).toBe(1);

    const rows = await audit();
    expect(rows.map((r) => [r.action, r.method, r.path, r.status, r.detail])).toEqual([
      ['impersonation.start', null, null, null, null],
      ['impersonation.denied', 'DELETE', '/api/me', 403, null],
      ['impersonation.denied', 'POST', '/api/me/legal/accept', 403, null],
      ['impersonation.denied', 'POST', '/api/billing/checkout', 403, null],
      ['impersonation.write', 'PATCH', '/api/me/preferences', 200, null],
      ['impersonation.write', 'POST', '/api/methods', 201, null],
      ['impersonation.write', 'DELETE', `/api/methods/${UUID}`, 404, null],
      ['impersonation.end', null, null, null, 'returned'],
    ]);
    expect(rows.every((r) => r.actorId === a.user.id && r.subjectId === u.user.id && r.impersonationId)).toBe(true);
    expect(await prisma.impersonation.findFirstOrThrow()).toMatchObject({ endReason: 'returned', endedAt: expect.any(Date) });

    const list = await get(a.cookie, `/admin/audit?subjectId=${u.user.id}&action=impersonation.denied`).expect(200);
    expect(list.body).toMatchObject({ total: 3, page: 1 });
    expect(list.body.items[0]).toMatchObject({ action: 'impersonation.denied', actor: { email: 'admin@x.com' }, subject: { email: 'u@x.com' } });
    expect((await get(a.cookie, `/admin/audit?actorId=${a.user.id}`).expect(200)).body.total).toBe(8);
    await get(a.cookie, '/admin/audit?action=nope').expect(400);
  });

  it('lets the admin view an account with pending legal documents, but not write to it', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    await send('post', a.cookie, '/admin/legal/terms', { body: '# Terms' }).expect(201);
    await prisma.legalAcceptance.create({ data: { userId: a.user.id, documentId: (await prisma.legalDocument.findFirstOrThrow()).id } });
    const { both } = await impersonate(a, u.user.id);
    await get(both, '/documents').expect(200);
    expect((await get(both, '/me').expect(200)).body.legal.pending).toEqual([{ kind: 'terms', version: 1 }]);
    expect((await send('post', both, '/methods', { name: 'x', instructions: 'y' }).expect(403)).body.code).toBe('legal_acceptance_required');
    expect((await send('post', both, '/me/legal/accept', { documents: [{ kind: 'terms', version: 1 }] }).expect(403)).body.code).toBe('forbidden_while_impersonating');
    expect(await prisma.legalAcceptance.count({ where: { userId: u.user.id } })).toBe(0);
    expect((await audit()).map((r) => [r.action, r.path, r.status, r.detail])).toEqual([
      ['impersonation.start', null, null, null],
      ['impersonation.write', '/api/methods', 403, 'legal_acceptance_required'],
      ['impersonation.denied', '/api/me/legal/accept', 403, null],
    ]);
  });

  it('a new login in the same browser ends the support session', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const { both, id } = await impersonate(a, u.user.id);
    const token = 'login-token-while-impersonating';
    await prisma.magicLinkToken.create({ data: { tokenHash: sha256(token), email: 'admin@x.com', expiresAt: new Date(Date.now() + 60_000) } });
    const res = await send('post', both, '/auth/magic-link/verify', { token }).expect(204);
    expect(impCookie(res)).toMatch(/^imp=;/);
    const sid = ([] as string[]).concat(res.headers['set-cookie']).find((c) => c.startsWith('sid='))!.split(';')[0];
    expect(sid).not.toBe(a.cookie);
    expect(await prisma.impersonation.findUniqueOrThrow({ where: { id } })).toMatchObject({ endReason: 'login', endedAt: expect.any(Date) });
    expect((await get(sid, '/me').expect(200)).body).toMatchObject({ id: a.user.id, impersonation: null });
  });

  it('fails closed on an expired impersonation: 401, cookie cleared, ended and audited once', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const { both, id } = await impersonate(a, u.user.id);
    await prisma.impersonation.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await get(both, '/me').expect(401);
    expect(res.body.code).toBe('impersonation_ended');
    expect(impCookie(res)).toMatch(/^imp=;/);
    // Never the admin identity: a write with the stale cookie does not land on the admin's account.
    await send('patch', both, '/me/preferences', { language: 'it' }).expect(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } })).preferences).toEqual({});
    await get(both, '/admin/users').expect(404);
    expect(await prisma.impersonation.findUniqueOrThrow({ where: { id } })).toMatchObject({ endReason: 'expired', endedAt: expect.any(Date) });
    expect((await audit()).filter((r) => r.action === 'impersonation.end').map((r) => r.detail)).toEqual(['expired']);
  });

  it('rejects garbage, foreign-session and revoked impersonations', async () => {
    const a = await admin();
    const b = await admin('admin2@x.com');
    const u = await loginAs(app, 'u@x.com');
    expect((await get(`${a.cookie}; imp=garbage`, '/me').expect(401)).body.code).toBe('impersonation_ended');
    await get(`${a.cookie}; imp=garbage`, '/admin/users').expect(404);
    await get('imp=garbage', '/me').expect(401);

    const { imp, both, id } = await impersonate(a, u.user.id);
    await get(imp, '/me').expect(401); // the imp token alone is useless
    expect((await get(`${b.cookie}; ${imp}`, '/me').expect(401)).body.code).toBe('impersonation_ended');
    const other = await loginAs(app, 'admin@x.com'); // a second session of the same admin
    await get(`${other.cookie}; ${imp}`, '/me').expect(401);
    await send('post', `${b.cookie}; ${imp}`, '/auth/impersonation/stop').expect(204);
    expect((await prisma.impersonation.findUniqueOrThrow({ where: { id } })).endedAt).toBeNull(); // only the owning session can end it
    await get(both, '/me').expect(200);

    await prisma.user.update({ where: { id: a.user.id }, data: { role: 'user' } });
    await get(both, '/me').expect(401);
    await prisma.user.update({ where: { id: a.user.id }, data: { role: 'admin' } });
    await get(both, '/me').expect(200);
    await prisma.user.update({ where: { id: u.user.id }, data: { role: 'admin' } });
    await get(both, '/me').expect(401);
    await prisma.user.update({ where: { id: u.user.id }, data: { role: 'user', deletedAt: new Date() } });
    await get(both, '/me').expect(401);
  });

  it('ends with the admin session: logout of the real session kills it', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const { both, id } = await impersonate(a, u.user.id);
    await send('post', a.cookie, '/auth/logout').expect(204);
    expect((await get(both, '/me').expect(401)).body.code).toBe('impersonation_ended');
    await get(a.cookie, '/me').expect(401);
    expect(await prisma.impersonation.findUnique({ where: { id } })).toBeNull(); // cascaded with the session
    const end = (await audit()).find((r) => r.action === 'impersonation.end')!;
    expect(end).toMatchObject({ detail: 'logout', impersonationId: null, actorId: a.user.id, subjectId: u.user.id });
  });

  it('logout while impersonating ends only the impersonation', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const { both, id } = await impersonate(a, u.user.id);
    const res = await send('post', both, '/auth/logout').expect(204);
    expect(impCookie(res)).toMatch(/^imp=;/);
    expect(([] as string[]).concat(res.headers['set-cookie']).some((c) => c.startsWith('sid='))).toBe(false);
    expect((await get(a.cookie, '/me').expect(200)).body.id).toBe(a.user.id);
    expect(await prisma.impersonation.findUniqueOrThrow({ where: { id } })).toMatchObject({ endReason: 'logout' });
  });

  it('keeps the origin check on start and stop', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    await http().post(`/api/admin/users/${u.user.id}/impersonate`).set('Cookie', a.cookie).expect(403);
    await http().post(`/api/admin/users/${u.user.id}/impersonate`).set('Origin', 'https://evil.example.com').set('Cookie', a.cookie).expect(403);
    expect(await prisma.impersonation.count()).toBe(0);
    const { both, id } = await impersonate(a, u.user.id);
    await http().post('/api/auth/impersonation/stop').set('Origin', 'https://evil.example.com').set('Cookie', both).expect(403);
    expect((await prisma.impersonation.findUniqueOrThrow({ where: { id } })).endedAt).toBeNull();
  });
});
