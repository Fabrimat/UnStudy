import { Body, Controller, Delete, Get, Header, HttpCode, Logger, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Impersonation, User } from '@summarize/db';
import { Request, Response } from 'express';
import { AuthService } from '../auth/auth.service';
import { IMPERSONATION_COOKIE } from '../auth/impersonation.service';
import { AllowWhileImpersonating, AuditReadWhileImpersonating, CurrentImpersonation, CurrentUser, SESSION_COOKIE, SessionGuard } from '../auth/session.guard';
import { CreateJobDto, ListJobsDto } from './jobs.dto';
import { JobsService } from './jobs.service';

@Controller('jobs')
@UseGuards(SessionGuard)
export class JobsController {
  private logger = new Logger(JobsController.name);

  constructor(private jobs: JobsService, private auth: AuthService) {}

  @Post()
  @AllowWhileImpersonating()
  create(@CurrentUser() user: User, @Body() dto: CreateJobDto, @CurrentImpersonation() imp: { actor: User } | null) {
    // Started by an admin signed in as the user: charged to the user exactly as if they had started it, startedById = admin.
    return this.jobs.create(user, dto, imp ? { startedBy: imp.actor, billing: 'charge' } : {});
  }

  @Get()
  list(@CurrentUser() user: User, @Query() query: ListJobsDto) {
    return this.jobs.list(user, query);
  }

  @Get(':id')
  get(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.get(user, id);
  }

  @Get(':id/content')
  @AuditReadWhileImpersonating()
  @Header('Content-Type', 'text/markdown; charset=utf-8')
  content(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.content(id, user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  @AllowWhileImpersonating()
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.remove(user, id);
  }

  @Get(':id/download')
  @AuditReadWhileImpersonating()
  download(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Query('format') format: string) {
    return this.jobs.downloadUrl(id, format, user.id);
  }

  // ponytail: one DB poll every 2 s per open stream; switch to LISTEN/NOTIFY if many viewers watch at once.
  @Get(':id/events')
  async events(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const first = await this.jobs.get(user, id); // throws 404 before any header is sent
    this.logger.debug(`SSE opened: job ${id}`);
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    let last = '';
    const send = (job: typeof first) => {
      const data = JSON.stringify(job);
      if (data !== last) res.write(`data: ${data}\n\n`);
      last = data;
      return job.status === 'done' || job.status === 'failed';
    };
    res.on('close', () => this.logger.debug(`SSE closed: job ${id}`));
    if (send(first)) return res.end();
    // While impersonating, the support session is re-checked on every tick: the stream ends once it is no longer live.
    const impId = (req as Request & { impersonation?: Impersonation }).impersonation?.id;
    const live = async () =>
      !impId || (await this.auth.principal(req.cookies?.[SESSION_COOKIE], req.cookies?.[IMPERSONATION_COOKIE]).catch(() => null))?.impersonation?.id === impId;
    const timer = setInterval(async () => {
      try {
        if (!(await live())) {
          this.logger.debug(`SSE closed: job ${id}, support session ended`);
          clearInterval(timer);
          return res.end();
        }
        if (send(await this.jobs.get(user, id))) {
          clearInterval(timer);
          res.end();
        }
      } catch (e) {
        this.logger.warn(`SSE poll failed: job ${id}: ${(e as Error).message}`);
        clearInterval(timer);
        res.end();
      }
    }, 2000);
    res.on('close', () => clearInterval(timer));
  }
}
