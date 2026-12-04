import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { User } from '@summarize/db';
import { CreateDocumentDto } from '../documents/documents.dto';
import { DocumentsService } from '../documents/documents.service';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma.service';
import { CreateUserJobDto } from './admin.dto';

// Admin acts for a user: documents and jobs are created through the same services as the user's own endpoints,
// with the TARGET user as owner, so locks, ownership checks, caps and settings resolution stay shared.
@Injectable()
export class UserJobsAdminService {
  private logger = new Logger(UserJobsAdminService.name);

  constructor(private prisma: PrismaService, private documents: DocumentsService, private jobs: JobsService) {}

  private async target(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('User not found');
    if (user.deletedAt) throw new ConflictException('User is deleted');
    return user;
  }

  // Names only: the instructions are the owner's private text.
  async methods(id: string) {
    await this.target(id);
    return this.prisma.summaryMethod.findMany({ where: { userId: id }, select: { id: true, name: true }, orderBy: { createdAt: 'asc' } });
  }

  async createDocument(admin: User, id: string, dto: CreateDocumentDto) {
    const res = await this.documents.create(await this.target(id), dto.filename, dto.sizeBytes);
    this.logger.log(`Admin ${admin.id} issued an upload URL for user ${id}: doc ${res.document.id}, ${dto.sizeBytes} bytes`);
    return res;
  }

  async confirmDocument(admin: User, id: string, docId: string) {
    const doc = await this.documents.confirmUpload(await this.target(id), docId);
    this.logger.log(`Admin ${admin.id} confirmed an upload for user ${id}: doc ${docId}`);
    return doc;
  }

  // Poll target while the analysis runs; same shape as the user's GET /documents/:id.
  async document(id: string, docId: string) {
    return this.documents.get(await this.target(id), docId);
  }

  async createJob(admin: User, id: string, dto: CreateUserJobDto) {
    const { billing = 'free', ...settings } = dto;
    const job = await this.jobs.create(await this.target(id), settings, { startedBy: admin, billing });
    this.logger.warn(`Admin ${admin.id} started job ${job.id} for user ${id}${admin.id === id ? ' (self)' : ''}: billing ${billing}, credits ${job.credits}`);
    return job;
  }
}
