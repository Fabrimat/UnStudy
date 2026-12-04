import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { User } from '@summarize/db';
import { CurrentUser } from '../auth/session.guard';
import { CreateDocumentDto } from '../documents/documents.dto';
import { AdminGuard } from './admin.guard';
import { CreateUserJobDto, CreditsDto, ListUsersDto } from './admin.dto';
import { UserJobsAdminService } from './user-jobs.admin.service';
import { UsersAdminService } from './users.service';

@Controller('admin/users')
@UseGuards(AdminGuard)
export class AdminUsersController {
  constructor(private users: UsersAdminService, private userJobs: UserJobsAdminService) {}

  @Get()
  list(@Query() q: ListUsersDto) {
    return this.users.list(q);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.get(id);
  }

  @Post(':id/credits')
  credits(@CurrentUser() admin: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreditsDto) {
    return this.users.adjustCredits(admin, id, dto);
  }

  // Start work on a user's behalf: pick/upload a document, then a job owned by the user (see UserJobsAdminService).
  @Get(':id/methods')
  methods(@Param('id', ParseUUIDPipe) id: string) {
    return this.userJobs.methods(id);
  }

  @Post(':id/documents')
  createDocument(@CurrentUser() admin: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateDocumentDto) {
    return this.userJobs.createDocument(admin, id, dto);
  }

  @Post(':id/documents/:docId/uploaded')
  confirmDocument(@CurrentUser() admin: User, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string) {
    return this.userJobs.confirmDocument(admin, id, docId);
  }

  @Get(':id/documents/:docId')
  document(@Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string) {
    return this.userJobs.document(id, docId);
  }

  @Post(':id/jobs')
  createJob(@CurrentUser() admin: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateUserJobDto) {
    return this.userJobs.createJob(admin, id, dto);
  }
}
