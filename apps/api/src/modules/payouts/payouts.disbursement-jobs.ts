// Provider sends and status polling for withdrawals (spec 2.6, D18.1).
import type { Job } from 'bullmq';
import { registerJob, registerRepeatable } from '../../jobs/registry';
import {
  pollDisbursement,
  recoverUnsentDisbursements,
  submitDisbursement,
} from './withdrawals.service';

type DisbursementJob = Job<{ disbursementId: string }>;

export function registerDisbursementJobs(): void {
  registerJob({
    name: 'disbursements.submit',
    attempts: 1,
    keepNoHistory: true,
    process: async (job: DisbursementJob) => {
      await submitDisbursement(job.data.disbursementId);
    },
  });
  registerJob({
    name: 'disbursements.poll',
    // D44, M4: retried like payments.poll. The poll re-checks the provider's status before it acts
    // (rule 8), so a repeat can only complete what the provider already confirmed.
    concurrency: 1,
    attempts: 8,
    keepNoHistory: true,
    process: async (job: DisbursementJob) => {
      await pollDisbursement(job.data.disbursementId);
    },
  });
  // A send recorded and never handed to the operator is sent now (see recoverUnsentDisbursements).
  registerJob({
    name: 'disbursements.recover',
    concurrency: 1,
    keepNoHistory: true,
    process: async () => {
      await recoverUnsentDisbursements();
    },
  });
  registerRepeatable({
    id: 'disbursements.recover.scan',
    name: 'disbursements.recover',
    pattern: '*/5 * * * *',
  });
}
