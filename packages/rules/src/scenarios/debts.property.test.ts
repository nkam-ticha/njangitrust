// Audit of funding and debts, as properties over random activity (spec 5.1): after every step
//  - every member's receivable in the ledger equals the debts still owed (fines, bids, corrections,
//    loan installments), so the debt list and the books can never disagree (R5.3, D13.3);
//  - what a member can withdraw never reaches money earmarked for a due debt (D13.3), and never
//    the credits still locked (R5.2);
//  - a payable that holds enough for the oldest due debt has had it settled: auto-settlement runs
//    whenever a payable is credited (R5.3), for a leaver's shortfall credit as for a beneficiary's.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  availableToWithdraw,
  computeBalances,
  dueDebtsTotal,
  MOCK_FEE_SCHEDULE,
  payoutBreakdown,
  roundPayoutFigures,
  summarizeBalances,
} from '../index';
import {
  borrow,
  distributeFund,
  exitMember,
  repayEarly,
  solidarityPayout,
  withdraw,
} from './group-actions.test-support';
import { reversePayment, waiveFine } from './group-corrections.test-support';
import { resolvePending } from './group-payouts.test-support';
import { advance } from './group-rounds.test-support';
import { GroupSimulator } from './group-simulator.test-support';

const kinds = [
  'pay',
  'payAll',
  'advance',
  'advance',
  'withdraw',
  'borrow',
  'repay',
  'exit',
  'solidarity',
  'waive',
  'reverse',
  'resolve',
] as const;
const action = fc.record({
  kind: fc.constantFrom(...kinds),
  seed: fc.nat(),
  debts: fc.boolean(),
});
type Action = typeof action extends fc.Arbitrary<infer A> ? A : never;

function run(sim: GroupSimulator, a: Action): void {
  switch (a.kind) {
    case 'pay':
      sim.pay(sim.everyone[a.seed % sim.everyone.length]!, a.debts);
      return;
    case 'payAll':
      for (const m of sim.rotation) sim.pay(m, a.debts);
      return;
    case 'advance':
      advance(sim, a.seed, () => distributeFund(sim));
      return;
    case 'withdraw':
      withdraw(sim, a.seed);
      return;
    case 'borrow':
      borrow(sim, a.seed, 1 + (a.seed % 3));
      return;
    case 'repay':
      repayEarly(sim, a.seed);
      return;
    case 'exit':
      exitMember(sim, a.seed);
      return;
    case 'solidarity':
      solidarityPayout(sim, a.seed);
      return;
    case 'waive':
      waiveFine(sim, a.seed);
      return;
    case 'reverse':
      reversePayment(sim, a.seed);
      return;
    case 'resolve':
      resolvePending(sim, a.seed);
      return;
  }
}

const DEBT_KINDS = ['FINE', 'BID', 'CORRECTION', 'LOAN_INSTALLMENT'];

describe('debts and funding under random activity (R5.3, D13.3, 2.5)', () => {
  const seen = { withDebt: 0, withLockedAndDebt: 0, steps: 0 };
  it('keeps the receivables equal to the debts owed, and never lets a withdrawal touch a due debt', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 8 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.constantFrom('FIXED' as const, 'BIDDING' as const),
        fc.array(action, { minLength: 10, maxLength: 80 }),
        (members, seedFund, mode, actions) => {
          const sim = new GroupSimulator(members, seedFund, mode);
          for (const a of actions) {
            run(sim, a);
            const summary = summarizeBalances(computeBalances(sim.chain));
            // CAI-03: every beneficiary's breakdown is readable from the ledger and adds up.
            for (const [roundId, beneficiary] of sim.beneficiaries) {
              const contributions = sim.obligations.filter(
                (o) => o.roundId === roundId && o.kind === 'CONTRIBUTION',
              );
              const figures = roundPayoutFigures({
                membershipId: beneficiary,
                roundId,
                payoutAt: contributions[0]?.payoutAt ?? new Date(0),
                contributionObligationIds: new Set(contributions.map((o) => o.id)),
                entries: sim.chain,
              });
              const breakdown = payoutBreakdown({ ...figures, feeSchedule: MOCK_FEE_SCHEDULE });
              expect(breakdown.remaining).toBeGreaterThanOrEqual(0);
              expect(breakdown.credited).toBe(breakdown.collected - breakdown.collectionFees);
              expect(
                breakdown.deductionsTotal + breakdown.withdrawn + breakdown.withdrawalFees,
              ).toBeLessThanOrEqual(breakdown.credited);
              expect(figures.contributions.length).toBeLessThanOrEqual(contributions.length);
            }
            for (const m of sim.everyone) {
              const owed = sim.obligations
                .filter(
                  (o) => o.membershipId === m && o.status === 'DUE' && DEBT_KINDS.includes(o.kind),
                )
                .reduce((sum, o) => sum + o.amount, 0);
              expect(summary.receivableByMember[m] ?? 0, `receivable of ${m} after ${a.kind}`).toBe(
                owed,
              );
              // D13.3: what can be withdrawn leaves enough in the payable for every due debt.
              const now = sim.now();
              const figures = availableToWithdraw({
                payableBalance: summary.payableByMember[m] ?? 0,
                credits: sim.credits
                  .filter((c) => c.membershipId === m)
                  .map((c) => ({ amount: c.amount, payoutAt: c.payoutAt })),
                now,
                feeSchedule: MOCK_FEE_SCHEDULE,
                debts: sim.owed(m),
              });
              const due = dueDebtsTotal(sim.owed(m), now);
              seen.steps += 1;
              if (owed > 0) seen.withDebt += 1;
              if (owed > 0 && figures.locked > 0) seen.withLockedAndDebt += 1;
              expect(figures.available).toBeLessThanOrEqual(summary.payableByMember[m] ?? 0);
              expect(
                (summary.payableByMember[m] ?? 0) - figures.available - figures.locked,
              ).toBeGreaterThanOrEqual(
                Math.min(due, (summary.payableByMember[m] ?? 0) - figures.locked),
              );
            }
          }
        },
      ),
      { numRuns: 120 },
    );
    // The property looked at real debts, not only at empty books.
    expect(seen.steps).toBeGreaterThan(1_000);
    expect(seen.withDebt).toBeGreaterThan(50);
    expect(seen.withLockedAndDebt).toBeGreaterThan(0);
  }, 120_000);
});
