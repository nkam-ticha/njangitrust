// Jobs of the wallet (D44): the safety-net polls of top-ups and cash-outs, the recovery of
// operations recorded and never handed to the operator, and the daily check at 06:00 Douala.
import type { Job } from 'bullmq';
import { registerJob, registerRepeatable } from '../../jobs/registry';
import { recoverUnsentCashOuts, pollCashOut } from './wallet.cashouts';
import { runWalletCheck } from './wallet.check';
import { sweepWalletOperations } from './wallet.sweep';
import { pollTopUp, recoverUnsentTopUps } from './wallet.topups';

export function registerWalletJobs(): void {
  registerJob({
    name: 'wallets.topUpPoll',
    concurrency: 1,
    attempts: 8,
    keepNoHistory: true,
    process: async (job: Job<{ topUpId: string }>) => pollTopUp(job.data.topUpId),
  });
  registerJob({
    name: 'wallets.cashOutPoll',
    concurrency: 1,
    attempts: 8,
    keepNoHistory: true,
    process: async (job: Job<{ cashOutId: string }>) => pollCashOut(job.data.cashOutId),
  });
  registerJob({
    name: 'wallets.recover',
    concurrency: 1,
    keepNoHistory: true,
    process: async () => {
      await recoverUnsentTopUps();
      await recoverUnsentCashOuts();
      await sweepWalletOperations();
    },
  });
  registerRepeatable({
    id: 'wallets.recover.scan',
    name: 'wallets.recover',
    pattern: '*/5 * * * *',
  });
  registerJob({
    name: 'wallets.check',
    concurrency: 1,
    attempts: 3,
    keepNoHistory: true,
    process: async () => {
      await runWalletCheck();
    },
  });
  registerRepeatable({ id: 'wallets.check.6am', name: 'wallets.check', pattern: '0 6 * * *' });
}
