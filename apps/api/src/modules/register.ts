// Start-up registration of every module's PendingAction handlers and jobs. Add a module's
// handlers and jobs here (the money modules register PAY, WITHDRAW, ... the same way).
import { changePaymentNumberHandler, deleteAccountHandler } from './account';
import { pinResetApproveHandler } from './auth';
import { startCycleHandler } from './groups';
import { inviteCreateHandler } from './invites';
import { leaveAtCycleEndHandler } from './members';
import { registerActionHandler } from './pending-actions';
import { registerNotificationJobs } from './notifications';
import { registerMeetingJobs } from './meetings/meetings.jobs';
import { registerPaymentReminders } from './payments/payments.reminders';
import { chatAnnounceHandler, chatHideHandler, chatPostHandler } from './chat';
import {
  meetingAgendaAddHandler,
  meetingAttendanceHandler,
  meetingCancelHandler,
  meetingCheckInHandler,
  meetingCloseHandler,
  meetingExcuseHandler,
  meetingPublishMinutesHandler,
  meetingScheduleHandler,
  registerMeetingPorts,
} from './meetings';
import { registerStatementJobs } from './statements';
import { registerRetentionJobs } from './retention';
import { registerPendingActionJobs } from './pending-actions/pending-actions.jobs';
import { proposalCreateHandler, registerProposalJobs, voteCastHandler } from './proposals';
import { payHandler, pollPaymentIntent, registerPaymentJobs } from './payments';
import { pollDisbursement } from './payouts/withdrawals.service';
import { registerCampayRechecks } from './providers';
import { withdrawHandler, registerDisbursementJobs, registerPayoutJobs } from './payouts';
import { applyRotationChange, currentRotation, registerCycleJobs, startCycle } from './cycles';
import { applyRuleSet, settleExit } from './cycles/cycles.governance';
import {
  correctLedger,
  describeFine,
  describeLedgerEntry,
  waiveFine,
} from './ledger/ledger.correction';
import {
  paySolidarity,
  registerSolidarityJobs,
  solidarityFund,
} from './solidarity/solidarity.money';
import {
  configuredFeeSchedule,
  decideAdminLoanByVote,
  decideLoanHandler,
  registerLoanDisbursementJob,
  requestLoanHandler,
  scheduleApprovedLoanDisbursement,
} from './loans';
import { absenceFinesPort, agendaMoneyPort, registerFineJobs } from './fines';
import { registerReconciliationJobs } from './reconciliation';
import { registerWalletJobs, walletCashOutHandler, walletTopUpHandler } from './wallet';
import { placeBidHandler, registerBiddingJobs } from './bids';
import { registerGovernancePorts } from './proposals';
import { appendLedgerEntry } from './ledger';
import {
  answerGroupMentionNow,
  onGroupMention,
  onPendingActionUpdated,
  registerAgentAdapters,
  registerAgentJobs,
} from '../agent';
import { registerAgentPort } from './chat';
import { onPendingActionAnnounced } from './pending-actions';

let agentWired = false;

/** The agent Njangi: its ports on the services that exist, the chat's @njangi mentions, and the
 * results of the actions it prepared (spec 4.4, 4.5). Needed by the API and by the cron runner. */
function wireAgent(): void {
  if (agentWired) return;
  agentWired = true;
  registerAgentAdapters();
  registerAgentPort({ onGroupMention, answerGroupMention: answerGroupMentionNow });
  onPendingActionAnnounced(onPendingActionUpdated);
}

let registered = false;

/** Registers every action handler. Safe to call more than once. */
export function registerActionHandlers(): void {
  wireAgent();
  if (registered) return;
  registered = true;
  registerActionHandler(inviteCreateHandler);
  registerActionHandler(changePaymentNumberHandler);
  registerActionHandler(deleteAccountHandler);
  registerActionHandler(pinResetApproveHandler);
  registerActionHandler(proposalCreateHandler);
  registerActionHandler(voteCastHandler);
  registerActionHandler(startCycleHandler);
  registerActionHandler(leaveAtCycleEndHandler);
  registerActionHandler(payHandler);
  registerActionHandler(withdrawHandler);
  registerActionHandler(walletTopUpHandler);
  registerActionHandler(walletCashOutHandler);
  registerActionHandler(requestLoanHandler);
  registerActionHandler(decideLoanHandler);
  registerActionHandler(placeBidHandler);
  registerActionHandler(chatPostHandler);
  registerActionHandler(chatAnnounceHandler);
  registerActionHandler(chatHideHandler);
  registerActionHandler(meetingScheduleHandler);
  registerActionHandler(meetingCancelHandler);
  registerActionHandler(meetingCloseHandler);
  registerActionHandler(meetingAttendanceHandler);
  registerActionHandler(meetingPublishMinutesHandler);
  registerActionHandler(meetingCheckInHandler);
  registerActionHandler(meetingExcuseHandler);
  registerActionHandler(meetingAgendaAddHandler);
}

let governancePortsRegistered = false;
function registerMoneyLedgerEvents(): void {
  if (governancePortsRegistered) return;
  governancePortsRegistered = true;
  registerGovernancePorts({
    ledgerEvents: {
      async appendEvent(tx, input) {
        await appendLedgerEntry(tx, input.groupId, {
          type: 'EVENT',
          occurredAt: input.occurredAt.toISOString(),
          roundId: null,
          membershipId: input.membershipId ?? null,
          refType: input.refType,
          refId: input.refId,
          descriptionFr: input.description.fr,
          descriptionEn: input.description.en,
          metadata: input.event,
          postings: [],
        });
      },
    },
    // Every operation governance asks of the money modules.
    money: {
      startCycle,
      currentRotation,
      applyRotationChange,
      applyRuleSet,
      settleExit,
      describeFine,
      waiveFine,
      describeLedgerEntry,
      correctLedger,
      solidarityFund,
      paySolidarity,
      feeSchedule: configuredFeeSchedule,
      async decideAdminLoan(tx, input, effects) {
        const decided = await decideAdminLoanByVote(tx, input);
        // D47: a passed vote whose loan could no longer be granted sends nothing.
        if (decided.status === 'APPROVED')
          effects.add(() => scheduleApprovedLoanDisbursement(input.loanId));
      },
    },
  });
}

let meetingPortsRegistered = false;
/** R6.3, R15.2: meetings post absence fines and read their agenda's money lines through the fines module. */
function registerMeetingMoney(): void {
  if (meetingPortsRegistered) return;
  meetingPortsRegistered = true;
  registerMeetingPorts({ money: agendaMoneyPort, absenceFines: absenceFinesPort });
}

let jobsRegistered = false;

/** Registers every job processor and schedule. The server starts workers for them; without workers
 * (tests), due jobs run in-process (jobs/dispatch.ts). */
export function registerJobs(): void {
  wireAgent();
  if (jobsRegistered) return;
  jobsRegistered = true;
  registerAgentJobs();
  registerMoneyLedgerEvents();
  registerMeetingMoney();
  registerPendingActionJobs();
  registerProposalJobs();
  registerNotificationJobs();
  registerMeetingJobs();
  registerPaymentReminders();
  registerCycleJobs();
  registerPaymentJobs();
  registerCampayRechecks({ payment: pollPaymentIntent, disbursement: pollDisbursement });
  registerPayoutJobs();
  registerDisbursementJobs();
  registerLoanDisbursementJob();
  registerFineJobs();
  registerBiddingJobs();
  registerReconciliationJobs();
  registerWalletJobs();
  registerSolidarityJobs();
  registerStatementJobs();
  registerRetentionJobs();
}
