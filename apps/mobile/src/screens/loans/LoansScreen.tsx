// Loans (spec 1.4 Loans, R7, FSD LOA-01..03): my loan and its repayments, a request with a quote, and
// the admin's queue. A simulation (quote) moves nothing; a request, a decision and a repayment each come
// back as a card the member confirms (spec 4.5). The admin never decides a loan of their own.
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react-native';
import { formatDateShort, formatXAF } from '@njangi/shared';
import type { PendingActionDto } from '@njangi/shared/contracts/pending-actions';
import { space } from '@/theme';
import {
  AmountText,
  AppHeader,
  Banner,
  BottomSheet,
  Button,
  ChoiceRow,
  EmptyState,
  GroupedList,
  ListRow,
  SectionHeader,
  SkeletonRows,
  TextField,
  Txt,
  useLang,
} from '@/ui';
import { useConnectivity } from '@/state/connectivity';
import { useActiveGroup, useRules } from '@/features/groups/useGroups';
import { useFunds } from '@/features/money/queries';
import {
  useLoanDecision,
  useLoanQuote,
  useLoanRepayment,
  useLoans,
  useRefreshLoans,
  useRequestLoan,
  type LoanDto,
  type LoanQuoteDto,
} from '@/features/loans/useLoans';
import { useLoanLimit } from '@/features/loans/useLoanLimit';
import { errorMessage } from '@/features/errors/errorMessage';
import { ActionCard } from '../shared/ActionCard';
import { LoanAmountControl } from './LoanAmountControl';
import { Screen } from '../shared/Screen';

const ACTIVE = ['REQUESTED', 'APPROVED', 'DISBURSED', 'OVERDUE'] as const;
const OPEN_FOR_REPAYMENT = ['DISBURSED', 'OVERDUE'] as const;
/** R7.3: until the group's rules load, the default longest loan (spec 3.2). */
const DEFAULT_MAX_MONTHS = 3;

/** The quote's refusal codes, mapped to the designer's copy. */
const REFUSAL_KEY: Record<string, string> = {
  ACTIVE_LOAN_EXISTS: 'loans.notEligible.activeLoan',
  OVERDUE_DEBT: 'loans.notEligible.overdueDebt',
  MEMBER_LEAVING: 'loans.notEligible.leaving',
  NOT_ACTIVE_MEMBER: 'loans.notEligible.notActive',
};

/** R7.4, D47: the reason the server records for an admin's loan decided by the members' vote. */
const VOTE_REASON_KEY: Record<string, string> = {
  ADMIN_LOAN_VOTE_APPROVED: 'loans.voteReason.approved',
  ADMIN_LOAN_VOTE_REJECTED: 'loans.voteReason.rejected',
  ADMIN_LOAN_VOTE_UNAVAILABLE: 'loans.voteReason.unavailable',
};

type Installment = LoanDto['installments'][number];

/** How long a refused or expired request stays explained on the loan screen. */
const RECENT_DECISION_MS = 14 * 86_400_000;

export function LoansScreen() {
  const { t } = useTranslation();
  const lang = useLang();
  const router = useRouter();
  const { group, loading } = useActiveGroup();
  const groupId = group?.groupId ?? null;
  const loans = useLoans(groupId);
  const refresh = useRefreshLoans(groupId);
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));

  const header = <AppHeader kind="pushed" title={t('loans.title')} onBack={back} />;
  // The groups are still loading: a skeleton, not "no group yet".
  if (!group && loading) {
    return (
      <Screen header={header}>
        <SkeletonRows rows={4} />
      </Screen>
    );
  }
  if (!group) {
    return (
      <Screen header={header}>
        <EmptyState
          icon={CircleAlert}
          title={t('loans.title')}
          body={t('emptyStates.noGroup.body')}
        />
      </Screen>
    );
  }
  if (loans.isPending) {
    return (
      <Screen header={header}>
        <SkeletonRows rows={4} />
      </Screen>
    );
  }
  if (loans.isError) {
    return (
      <Screen header={header}>
        <EmptyState
          icon={CircleAlert}
          title={t('emptyStates.loadFailed.title')}
          body={errorMessage(loans.error, t, lang)}
          actionLabel={t('common.actions.retry')}
          onAction={() => void loans.refetch()}
        />
      </Screen>
    );
  }

  const list = loans.data;
  const mine = list.find(
    (l) =>
      l.borrower.membershipId === group.membershipId &&
      (ACTIVE as readonly string[]).includes(l.status),
  );
  const admin = group.role === 'ADMIN';
  const queue = admin
    ? list.filter((l) => l.status === 'REQUESTED' && l.borrower.membershipId !== group.membershipId)
    : [];
  // D47: the member's latest request, when it was refused or expired in the last two weeks, so a
  // refusal (by the admin or by a vote) is explained where the member looks for their loan.
  const latest = list.find((l) => l.borrower.membershipId === group.membershipId);
  const lastDecided =
    !mine &&
    latest &&
    (latest.status === 'REJECTED' || latest.status === 'EXPIRED') &&
    // Measured from when the list was fetched, so the screen stays the same between renders.
    loans.dataUpdatedAt - new Date(latest.decidedAt ?? latest.createdAt).getTime() <
      RECENT_DECISION_MS
      ? latest
      : null;

  return (
    <Screen header={header}>
      <SectionHeader inset={false} title={t('loans.mine.title')} />
      {mine ? (
        <MyLoan loan={mine} groupId={groupId} onChanged={refresh} />
      ) : (
        <Txt color="textSecondary">{t('loans.mine.none')}</Txt>
      )}
      {lastDecided ? (
        <View style={styles.column}>
          <Txt color="textSecondary">
            {t('loans.mine.lastRequest', { status: t(`loans.status.${lastDecided.status}`) })}
          </Txt>
          {lastDecided.decisionReason ? (
            <Txt variant="secondary" color="textSecondary">
              {VOTE_REASON_KEY[lastDecided.decisionReason]
                ? t(VOTE_REASON_KEY[lastDecided.decisionReason] as 'loans.voteReason.approved')
                : t('loans.rejectedReason', { reason: lastDecided.decisionReason })}
            </Txt>
          ) : null}
        </View>
      ) : null}

      {!mine ? <RequestForm groupId={groupId} onRequested={refresh} /> : null}

      {admin ? (
        <>
          <SectionHeader inset={false} title={t('loans.queue.title')} />
          {queue.length ? (
            <View style={styles.flush}>
              <GroupedList>
                {queue.map((loan) => (
                  <QueueRow key={loan.id} loan={loan} onDecided={refresh} lang={lang} />
                ))}
              </GroupedList>
            </View>
          ) : (
            <Txt color="textSecondary">{t('loans.queue.empty')}</Txt>
          )}
        </>
      ) : null}
    </Screen>
  );
}

function MyLoan({
  loan,
  groupId,
  onChanged,
}: {
  loan: LoanDto;
  groupId: string | null;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const lang = useLang();
  const online = useConnectivity((s) => s.online);
  const repay = useLoanRepayment(groupId);
  const [action, setAction] = useState<PendingActionDto | null>(null);
  const next = loan.installments.find((i) => i.status === 'DUE');
  const canRepay = (OPEN_FOR_REPAYMENT as readonly string[]).includes(loan.status);
  /** One installment's line: due, paid (on its payment date), taken from a payout, or cancelled. */
  const installmentLine = (item: Installment): string => {
    const on = item.paidAt ? formatDateShort(item.paidAt, lang) : null;
    if (item.status === 'PAID')
      return on ? t('loans.mine.paidRow', { date: on }) : t('loans.mine.paidPlain');
    if (item.status === 'SETTLED')
      return on ? t('loans.mine.settledRow', { date: on }) : t('loans.mine.settledPlain');
    if (item.status === 'CANCELLED') return t('loans.mine.cancelledRow');
    return t('loans.mine.dueRow', { date: formatDateShort(item.dueAt, lang) });
  };

  return (
    <View style={styles.column}>
      <Txt>{t(`loans.status.${loan.status}`)}</Txt>
      <AmountText amount={loan.principal} size="large" align="left" />
      {loan.totalDue !== null ? (
        <Txt color="textSecondary">
          {t('common.labelOnly', { label: t('loans.request.breakdownTitle') })}{' '}
          <AmountText amount={loan.totalDue} size="small" />
        </Txt>
      ) : null}
      {loan.decisionReason ? (
        <Txt variant="secondary" color="textSecondary">
          {VOTE_REASON_KEY[loan.decisionReason]
            ? t(VOTE_REASON_KEY[loan.decisionReason] as 'loans.voteReason.approved')
            : t('loans.rejectedReason', { reason: loan.decisionReason })}
        </Txt>
      ) : null}
      {loan.status === 'APPROVED' ? (
        <Txt variant="secondary" color="textSecondary">
          {t('loans.mine.datesFromSend')}
        </Txt>
      ) : null}
      {next ? (
        <Txt color="textSecondary">
          {t('loans.mine.nextInstallment', {
            amount: formatXAF(next.amount, lang),
            date: formatDateShort(next.dueAt, lang),
          })}
        </Txt>
      ) : null}
      {loan.status === 'OVERDUE' && next ? (
        <Banner
          kind="error"
          text={t('loans.mine.overdue', { date: formatDateShort(next.dueAt, lang) })}
        />
      ) : null}
      {loan.installments.length ? (
        <View style={styles.flush}>
          <GroupedList>
            {loan.installments.map((item) => (
              <ListRow
                key={item.id}
                titleWeight="regular"
                title={formatDateShort(item.dueAt, lang)}
                subtitle={installmentLine(item)}
                trailing={<AmountText amount={item.amount} size="small" />}
              />
            ))}
          </GroupedList>
        </View>
      ) : null}
      {canRepay ? (
        <>
          <Txt variant="secondary" color="textSecondary">
            {t('loans.mine.repayEarlyNote')}
          </Txt>
          {action ? (
            <ActionCard
              action={action}
              onConfirmed={onChanged}
              onCancelled={() => setAction(null)}
              onClose={() => setAction(null)}
            />
          ) : (
            <Button
              fullWidth
              label={t('loans.mine.repayNow')}
              loading={repay.isPending}
              offline={!online}
              disabled={repay.isPending}
              onPress={() =>
                repay.mutate(loan.id, { onSuccess: (prepared) => setAction(prepared) })
              }
            />
          )}
          {repay.error ? (
            <Txt variant="secondary" color="textDanger">
              {errorMessage(repay.error, t, lang)}
            </Txt>
          ) : null}
        </>
      ) : null}
      <Txt variant="secondary" color="textSecondary">
        {t('loans.mine.autoSettlementNote')}
      </Txt>
    </View>
  );
}

function RequestForm({
  groupId,
  onRequested,
}: {
  groupId: string | null;
  onRequested: () => void;
}) {
  const { t } = useTranslation();
  const lang = useLang();
  const online = useConnectivity((s) => s.online);
  const quote = useLoanQuote(groupId);
  const limit = useLoanLimit(groupId);
  const request = useRequestLoan(groupId);
  const rules = useRules(groupId);
  const funds = useFunds(groupId);
  const [amount, setAmount] = useState<number | null>(null);
  const [months, setMonths] = useState<number>(1);
  const [result, setResult] = useState<LoanQuoteDto | null>(null);
  const [action, setAction] = useState<PendingActionDto | null>(null);
  const ok = result && result.ok ? result : null;
  const refusal = result && !result.ok ? result : null;
  // R7.3: the durations this group allows (its rule, 1 to 6 months), not a fixed list.
  const maxMonths = rules.data?.params.loanMaxMonths ?? DEFAULT_MAX_MONTHS;
  const monthOptions = Array.from({ length: maxMonths }, (_, i) => i + 1);

  const reason = refusal
    ? REFUSAL_KEY[refusal.code]
      ? t(REFUSAL_KEY[refusal.code] as 'loans.notEligible.activeLoan')
      : refusal.code === 'LOAN_MONTHS_OUT_OF_RANGE'
        ? t('loans.request.monthsOutOfRange', { max: refusal.max ?? maxMonths })
        : refusal.limit === 0
          ? // Nothing to lend because the fund holds no paid money, or because of the member's own
            // contributions: say which.
            funds.data?.availableForLoans === 0
            ? t('loans.notEligible.fundEmpty')
            : t('loans.notEligible.zeroLimit')
          : refusal.code === 'LOAN_ABOVE_LIMIT' && refusal.limit !== undefined
            ? t('loans.request.limit', { amount: formatXAF(refusal.limit, lang) })
            : null
    : null;

  return (
    <View style={styles.column}>
      <SectionHeader inset={false} title={t('loans.request.title')} />
      <LoanAmountControl
        value={amount}
        limit={limit.data ?? null}
        onChange={(v) => {
          setAmount(v);
          setResult(null);
        }}
      />
      <Txt variant="sectionTitle">{t('loans.request.months')}</Txt>
      {monthOptions.map((m) => (
        <ChoiceRow
          key={m}
          label={t('loans.request.monthsOption', { count: m })}
          selected={months === m}
          onPress={() => {
            setMonths(m);
            setResult(null);
          }}
        />
      ))}
      <Button
        variant="secondary"
        fullWidth
        label={t('loans.request.quote')}
        loading={quote.isPending}
        offline={!online}
        disabled={amount === null || quote.isPending}
        onPress={() => {
          if (amount === null) return;
          quote.mutate({ amount, months }, { onSuccess: (q) => setResult(q) });
        }}
      />
      {quote.error ? (
        <Txt variant="secondary" color="textDanger">
          {errorMessage(quote.error, t, lang)}
        </Txt>
      ) : null}
      {reason ? <Banner kind="info" text={reason} /> : null}

      {ok ? (
        <View style={styles.column}>
          <Txt color="textSecondary">
            {t('loans.request.limit', { amount: formatXAF(ok.limit, lang) })}
          </Txt>
          <View style={styles.flush}>
            <GroupedList>
              <ListRow
                titleWeight="regular"
                title={t('caisse.breakdown.fees')}
                trailing={<AmountText amount={ok.feeEstimate} size="small" />}
              />
              <ListRow
                titleWeight="regular"
                title={t('loans.request.breakdownTitle')}
                trailing={<AmountText amount={ok.totalDue} size="small" />}
              />
              {ok.installments.map((item) => (
                <ListRow
                  key={item.number}
                  titleWeight="regular"
                  title={t('loans.request.installmentRow', { n: item.number })}
                  subtitle={
                    item.due.status === 'DATED'
                      ? formatDateShort(item.due.dueAt, lang)
                      : t('loans.request.nextCycle')
                  }
                  trailing={<AmountText amount={item.amount} size="small" />}
                />
              ))}
            </GroupedList>
          </View>
          {action ? (
            <ActionCard
              action={action}
              onConfirmed={() => {
                onRequested();
                setAction(null);
                setResult(null);
              }}
              onCancelled={() => setAction(null)}
              onClose={() => setAction(null)}
            />
          ) : (
            <Button
              fullWidth
              label={t('loans.request.prepare')}
              loading={request.isPending}
              offline={!online}
              disabled={request.isPending || amount === null}
              onPress={() => {
                if (amount === null) return;
                request.mutate(
                  { amount, months },
                  { onSuccess: (prepared) => setAction(prepared) },
                );
              }}
            />
          )}
          <Txt variant="secondary" color="textSecondary">
            {t('loans.request.adminDecides')}
          </Txt>
        </View>
      ) : null}
      {request.error ? (
        <Txt variant="secondary" color="textDanger">
          {errorMessage(request.error, t, lang)}
        </Txt>
      ) : null}
    </View>
  );
}

function QueueRow({
  loan,
  onDecided,
  lang,
}: {
  loan: LoanDto;
  onDecided: () => void;
  lang: 'fr' | 'en';
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <ListRow
        title={loan.borrower.name}
        subtitle={t('loans.queue.requestedAt', { date: formatDateShort(loan.createdAt, lang) })}
        trailing={<AmountText amount={loan.principal} size="small" />}
        chevron
        onPress={() => setOpen(true)}
      />
      <BottomSheet visible={open} onClose={() => setOpen(false)} title={t('loans.queue.title')}>
        {open ? (
          <DecisionSheet
            loan={loan}
            onDone={() => {
              setOpen(false);
              onDecided();
            }}
          />
        ) : null}
      </BottomSheet>
    </>
  );
}

/** The admin's decision: approving or refusing prepares a card; a refusal needs a reason (spec R7). */
function DecisionSheet({ loan, onDone }: { loan: LoanDto; onDone: () => void }) {
  const { t } = useTranslation();
  const lang = useLang();
  const online = useConnectivity((s) => s.online);
  const decide = useLoanDecision();
  const [reason, setReason] = useState('');
  const [refusing, setRefusing] = useState(false);
  const [action, setAction] = useState<PendingActionDto | null>(null);

  if (action) {
    return (
      <ActionCard
        action={action}
        onConfirmed={onDone}
        onCancelled={() => setAction(null)}
        onClose={onDone}
      />
    );
  }
  const decideWith = (kind: 'approve' | 'reject') => {
    const text = reason.trim();
    if (kind === 'reject' && !text) {
      setRefusing(true);
      return;
    }
    decide.mutate(
      {
        loanId: loan.id,
        decision: kind,
        reason: text || t('loans.queue.approveReason'),
      },
      { onSuccess: (prepared) => setAction(prepared) },
    );
  };
  return (
    <View style={styles.column}>
      <AmountText amount={loan.principal} size="large" align="left" />
      <Txt color="textSecondary">{loan.borrower.name}</Txt>
      <TextField
        label={t('loans.queue.reasonLabel')}
        helper={refusing ? t('loans.queue.reasonRequired') : t('loans.queue.reasonHelp')}
        error={refusing && !reason.trim() ? t('loans.queue.reasonRequired') : null}
        value={reason}
        onChangeText={setReason}
        maxLength={500}
      />
      {decide.error ? (
        <Txt variant="secondary" color="textDanger">
          {errorMessage(decide.error, t, lang)}
        </Txt>
      ) : null}
      <View style={styles.actions}>
        <Button
          fullWidth
          label={t('loans.queue.approve')}
          offline={!online}
          loading={decide.isPending}
          disabled={decide.isPending}
          onPress={() => decideWith('approve')}
        />
        <Button
          fullWidth
          variant="secondary"
          label={t('loans.queue.reject')}
          offline={!online}
          disabled={decide.isPending}
          onPress={() => decideWith('reject')}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  column: { gap: space.s3 },
  actions: { gap: space.s2 },
  flush: { marginHorizontal: -space.s4 },
});
