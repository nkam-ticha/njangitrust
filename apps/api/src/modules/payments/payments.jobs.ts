import type { Job } from 'bullmq';
import { registerJob, registerRepeatable } from '../../jobs/registry';
import { pollPaymentIntent, recoverUnsentPayments, submitPaymentIntent } from './payments.service';

type PaymentJob = Job<{ paymentIntentId: string }>;

export function registerPaymentJobs(): void {
  registerJob({
    name: 'payments.submit',
    concurrency: 1,
    attempts: 8,
    keepNoHistory: true,
    process: async (job: PaymentJob) => submitPaymentIntent(job.data.paymentIntentId),
  });
  registerJob({
    name: 'payments.poll',
    concurrency: 1,
    attempts: 8,
    keepNoHistory: true,
    process: async (job: PaymentJob) => pollPaymentIntent(job.data.paymentIntentId),
  });
  // A collection recorded and never handed to the operator is asked now (see recoverUnsentPayments).
  registerJob({
    name: 'payments.recover',
    concurrency: 1,
    keepNoHistory: true,
    process: async () => {
      await recoverUnsentPayments();
    },
  });
  registerRepeatable({
    id: 'payments.recover.scan',
    name: 'payments.recover',
    pattern: '*/5 * * * *',
  });
}
