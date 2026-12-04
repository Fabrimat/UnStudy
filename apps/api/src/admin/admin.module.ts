import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CreditsModule } from '../credits/credits.module';
import { DocumentsModule } from '../documents/documents.module';
import { JobsModule } from '../jobs/jobs.module';
import { StorageModule } from '../storage/storage.module';
import { AdminDataController } from './admin-data.controller';
import { AdminUsersController } from './admin-users.controller';
import { AdminController } from './admin.controller';
import { AdminGuard } from './admin.guard';
import { BenchmarksService } from './benchmarks.service';
import { DocumentsAdminService } from './documents.admin.service';
import { JobsAdminService } from './jobs.admin.service';
import { LabPresetsService } from './lab-presets.service';
import { ModelsAdminService } from './models.service';
import { ProvidersAdminService } from './providers.service';
import { StatsService } from './stats.service';
import { UserJobsAdminService } from './user-jobs.admin.service';
import { UsersAdminService } from './users.service';

@Module({
  imports: [AuthModule, CreditsModule, DocumentsModule, JobsModule, StorageModule],
  controllers: [AdminController, AdminUsersController, AdminDataController],
  providers: [AdminGuard, BenchmarksService, ModelsAdminService, ProvidersAdminService, UsersAdminService, UserJobsAdminService, DocumentsAdminService, JobsAdminService, StatsService, LabPresetsService],
})
export class AdminModule {}
