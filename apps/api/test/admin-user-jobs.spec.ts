import './admin-env';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/prisma.service';
import { createApp, loginAs, ORIGIN, resetDb } from './helpers';

const SETTINGS = { language: 'auto', lengthPercent: 20, method: 'studio' };
const UUID = '00000000-0000-4000-8000-000000000000';

describe('admin starts jobs for users', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  beforeAll(async () => {
    app = await createApp();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());
  beforeEach(() => resetDb(prisma));

  const http = () => request(app.getHttpServer());
  const post = (cookie: string, url: string, body: object = {}) => http().post(`/api${url}`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
  const get = (cookie: string, url: string) => http().get(`/api${url}`).set('Cookie', cookie);
  const admin = async () => {
    const a = await loginAs(app, 'admin@x.com');
    await prisma.user.update({ where: { id: a.user.id }, data: { role: 'admin' } });
    return a;
  };
  const doc = (userId: string, words = 2500) =>
    prisma.document.create({
      data: { userId, filename: 'reading.pdf', sizeBytes: 100, s3Key: `users/${userId}/documents/x.pdf`, status: 'analyzed', pages: 10, words, chapters: [{ title: 'A', pageFrom: 1, pageTo: 10, words }] },
    });
  const balance = async (userId: string) => (await prisma.creditLedger.aggregate({ where: { userId }, _sum: { amount: true } }))._sum.amount ?? 0;

  it('returns 404 to non-admins and anonymous callers on every new route', async () => {
    const u = await loginAs(app, 'u@x.com');
    const base = `/admin/users/${u.user.id}`;
    const body = { documentId: UUID, ...SETTINGS };
    for (const cookie of [undefined, u.cookie]) {
      const c = cookie ?? '';
      await get(c, `${base}/methods`).expect(404);
      await get(c, `${base}/documents/${UUID}`).expect(404);
      await post(c, `${base}/documents`, { filename: 'a.pdf', sizeBytes: 5 }).expect(404);
      await post(c, `${base}/documents/${UUID}/uploaded`).expect(404);
      await post(c, `${base}/jobs`, body).expect(404);
    }
    expect(await prisma.job.count()).toBe(0);
  });

  it('starts a free job for the user by default: owned by the user, net balance 0, both sides see it', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const d = await doc(u.user.id);
    const res = await post(a.cookie, `/admin/users/${u.user.id}/jobs`, { documentId: d.id, ...SETTINGS }).expect(201);
    expect(res.body).toMatchObject({ status: 'queued', credits: 0, startedByAdmin: true });
    const job = await prisma.job.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(job).toMatchObject({ userId: u.user.id, startedById: a.user.id, credits: 0 });
    const ledger = await prisma.creditLedger.findMany({ where: { jobId: job.id }, orderBy: { amount: 'desc' } });
    expect(ledger).toMatchObject([{ type: 'grant', amount: 3, adminId: a.user.id, userId: u.user.id }, { type: 'reserve', amount: -3, adminId: null }]);
    expect(await balance(u.user.id)).toBe(0);

    const list = await get(u.cookie, '/jobs').expect(200);
    expect(list.body.items[0]).toMatchObject({ id: job.id, startedByAdmin: true });
    expect(JSON.stringify(list.body)).not.toContain(a.user.id);
    expect(JSON.stringify(list.body)).not.toContain('admin@x.com');
    const adminView = await get(a.cookie, `/admin/jobs/${job.id}`).expect(200);
    expect(adminView.body).toMatchObject({ billing: 'free', startedBy: { id: a.user.id, email: 'admin@x.com' }, user: { id: u.user.id } });
  });

  it('free job: balance is unchanged on success', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    await prisma.creditLedger.create({ data: { userId: u.user.id, type: 'grant', amount: 10 } });
    const d = await doc(u.user.id);
    const { body } = await post(a.cookie, `/admin/users/${u.user.id}/jobs`, { documentId: d.id, billing: 'free', ...SETTINGS }).expect(201);
    // what the worker does on success: finish the job, write the zero charge
    await prisma.job.update({ where: { id: body.id }, data: { status: 'done', phase: 'done', progress: 100, finishedAt: new Date() } });
    await prisma.creditLedger.create({ data: { userId: u.user.id, type: 'charge', amount: 0, jobId: body.id } });
    expect(await balance(u.user.id)).toBe(10);
  });

  it('free job: balance is unchanged and nothing is refunded when it fails (admin stop)', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    await prisma.creditLedger.create({ data: { userId: u.user.id, type: 'grant', amount: 10 } });
    const d = await doc(u.user.id);
    const { body } = await post(a.cookie, `/admin/users/${u.user.id}/jobs`, { documentId: d.id, ...SETTINGS }).expect(201);
    expect(await balance(u.user.id)).toBe(10);
    await post(a.cookie, `/admin/jobs/${body.id}/stop`).expect(204);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: body.id } })).status).toBe('failed');
    expect(await prisma.creditLedger.count({ where: { jobId: body.id, type: 'refund' } })).toBe(0);
    expect(await balance(u.user.id)).toBe(10);
  });

  it('charged job: reserves the user credits, refunds on stop, 402 when the user cannot afford it', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const d = await doc(u.user.id);
    const url = `/admin/users/${u.user.id}/jobs`;
    const res402 = await post(a.cookie, url, { documentId: d.id, billing: 'charge', ...SETTINGS }).expect(402);
    expect(res402.body).toMatchObject({ needed: 3, balance: 0 });
    await prisma.creditLedger.create({ data: { userId: u.user.id, type: 'grant', amount: 10 } });
    const { body } = await post(a.cookie, url, { documentId: d.id, billing: 'charge', ...SETTINGS }).expect(201);
    expect(body).toMatchObject({ credits: 3, startedByAdmin: true });
    expect(await prisma.creditLedger.findMany({ where: { jobId: body.id } })).toMatchObject([{ type: 'reserve', amount: -3 }]);
    expect(await balance(u.user.id)).toBe(7);
    expect((await get(a.cookie, `/admin/jobs/${body.id}`)).body.billing).toBe('charged');
    await post(a.cookie, `/admin/jobs/${body.id}/stop`).expect(204);
    expect(await prisma.creditLedger.count({ where: { jobId: body.id, type: 'refund' } })).toBe(1);
    expect(await balance(u.user.id)).toBe(10);
  });

  it('user-started jobs are not marked; a document of another user is a 404; unknown and deleted users are refused', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const other = await loginAs(app, 'o@x.com');
    await prisma.creditLedger.create({ data: { userId: u.user.id, type: 'grant', amount: 10 } });
    const mine = await doc(u.user.id);
    const theirs = await doc(other.user.id);
    const own = await post(u.cookie, '/jobs', { documentId: mine.id, ...SETTINGS }).expect(201);
    expect(own.body.startedByAdmin).toBe(false);
    await post(a.cookie, `/admin/users/${u.user.id}/jobs`, { documentId: theirs.id, ...SETTINGS }).expect(404);
    await post(a.cookie, `/admin/users/${UUID}/jobs`, { documentId: mine.id, ...SETTINGS }).expect(404);
    await post(a.cookie, `/admin/users/${u.user.id}/jobs`, { documentId: mine.id, billing: 'nope', ...SETTINGS }).expect(400);
    await post(a.cookie, `/admin/users/${u.user.id}/jobs`, { documentId: mine.id, extra: 1, ...SETTINGS }).expect(400);
    await prisma.user.update({ where: { id: u.user.id }, data: { deletedAt: new Date() } });
    await post(a.cookie, `/admin/users/${u.user.id}/jobs`, { documentId: mine.id, ...SETTINGS }).expect(409);
    await post(a.cookie, `/admin/users/${u.user.id}/documents`, { filename: 'a.pdf', sizeBytes: 5 }).expect(409);
  });

  it('leaves free jobs out of the spent/granted stats (user and admin), even after the job is deleted; charged jobs count', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    await prisma.creditLedger.create({ data: { userId: u.user.id, type: 'grant', amount: 10 } });
    const d = await doc(u.user.id);
    const url = `/admin/users/${u.user.id}/jobs`;
    const free = await post(a.cookie, url, { documentId: d.id, ...SETTINGS }).expect(201);
    await prisma.job.update({ where: { id: free.body.id }, data: { status: 'done' } });
    await http().delete(`/api/jobs/${free.body.id}`).set('Origin', ORIGIN).set('Cookie', u.cookie).expect(204); // unlinks the ledger rows
    const mine = () => get(u.cookie, '/me/stats').then((r) => r.body.creditsSpent);
    const totals = () => get(a.cookie, '/admin/stats').then((r) => r.body.totals);
    expect(await mine()).toBe(0);
    expect(await totals()).toMatchObject({ creditsGranted: 10, creditsSpent: 0, creditsOutstanding: 10 });
    await post(a.cookie, url, { documentId: d.id, billing: 'charge', ...SETTINGS }).expect(201);
    expect(await mine()).toBe(3);
    expect(await totals()).toMatchObject({ creditsGranted: 10, creditsSpent: 3, creditsOutstanding: 7 });
  });

  it('lets an admin start a job for themselves, still marked', async () => {
    const a = await admin();
    const d = await doc(a.user.id);
    const { body } = await post(a.cookie, `/admin/users/${a.user.id}/jobs`, { documentId: d.id, ...SETTINGS }).expect(201);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: body.id } })).startedById).toBe(a.user.id);
  });

  it('lists custom method names (never the text) and starts a job with one', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const m = await prisma.summaryMethod.create({ data: { userId: u.user.id, name: 'Mine', instructions: 'secret text' } });
    const list = await get(a.cookie, `/admin/users/${u.user.id}/methods`).expect(200);
    expect(list.body).toEqual([{ id: m.id, name: 'Mine' }]);
    const d = await doc(u.user.id);
    const { body } = await post(a.cookie, `/admin/users/${u.user.id}/jobs`, { documentId: d.id, ...SETTINGS, method: `custom:${m.id}` }).expect(201);
    expect(body.options).toMatchObject({ method: `custom:${m.id}`, methodName: 'Mine' });
    expect(JSON.stringify(body)).not.toContain('secret text');
  });

  it('uploads a document for the user: key under the target user, analyze job queued for them', async () => {
    const a = await admin();
    const u = await loginAs(app, 'u@x.com');
    const url = `/admin/users/${u.user.id}/documents`;
    const res = await post(a.cookie, url, { filename: 'Reading.pdf', sizeBytes: 20 }).expect(201);
    const row = await prisma.document.findUniqueOrThrow({ where: { id: res.body.document.id } });
    expect(row.userId).toBe(u.user.id);
    expect(row.s3Key.startsWith(`users/${u.user.id}/`)).toBe(true);
    const put = await fetch(res.body.uploadUrl, { method: 'PUT', body: Buffer.alloc(20), headers: { 'Content-Type': 'application/pdf' } });
    expect(put.ok).toBe(true);
    // another user's id in the path cannot confirm this document
    await post(a.cookie, `/admin/users/${a.user.id}/documents/${row.id}/uploaded`).expect(404);
    await post(a.cookie, `${url}/${row.id}/uploaded`).expect(201);
    expect(await prisma.job.findMany({ where: { documentId: row.id } })).toMatchObject([{ kind: 'analyze', userId: u.user.id }]);
    const polled = await get(a.cookie, `${url}/${row.id}`).expect(200);
    expect(polled.body).toMatchObject({ id: row.id, status: 'uploaded', analysisQueued: true });
    await get(a.cookie, `/admin/users/${a.user.id}/documents/${row.id}`).expect(404);
  });
});
