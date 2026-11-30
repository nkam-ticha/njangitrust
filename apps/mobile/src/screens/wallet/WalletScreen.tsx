// The member's wallet (D44): the balance, "Recharger" and "Retirer vers Mobile Money", the own
// payment number (masked) and the history. One wallet for all the member's groups. Every figure is
// the server's; every money move is a card the member confirms in a sheet (rule 5).
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { CircleAlert, WalletCards } from 'lucide-react-native';
import { formatDateShort, formatXAF } from '@njangi/shared';
import type { Wallet } from '@njangi/shared/contracts/wallet';
import { space } from '@/theme';
import {
  AmountText,
  AppHeader,
  Button,
  EmptyState,
  GroupedList,
  SectionHeader,
  SkeletonRows,
  Txt,
  useLang,
} from '@/ui';
import { useConnectivity } from '@/state/connectivity';
import { errorMessage } from '@/features/errors/errorMessage';
import { useWallet, useWalletEntries } from '@/features/wallet/queries';
import { cashOutBlockKey, flattenEntries } from '@/features/wallet/walletAmounts';
import { Screen } from '../shared/Screen';
import { CashOutSheet } from './CashOutSheet';
import { TopUpSheet } from './TopUpSheet';
import { WalletEntryRow } from './WalletEntryRow';

type Sheet = 'topUp' | 'cashOut' | null;

export function WalletScreen() {
  const { t } = useTranslation();
  const lang = useLang();
  const router = useRouter();
  const online = useConnectivity((s) => s.online);
  const wallet = useWallet();
  const entries = useWalletEntries();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [now] = useState(() => new Date());
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const close = () => setSheet(null);

  const header = <AppHeader kind="pushed" title={t('wallet.title')} onBack={back} />;

  if (wallet.isPending) {
    return (
      <Screen header={header}>
        <SkeletonRows rows={3} />
      </Screen>
    );
  }
  if (wallet.isError) {
    return (
      <Screen header={header}>
        <EmptyState
          icon={CircleAlert}
          title={t('emptyStates.loadFailed.title')}
          body={errorMessage(wallet.error, t, lang)}
          actionLabel={t('common.actions.retry')}
          onAction={() => void wallet.refetch()}
        />
      </Screen>
    );
  }

  const data = wallet.data;
  const blockKey = cashOutBlockKey(data);
  const list = flattenEntries(entries.data?.pages ?? []);

  return (
    <Screen header={header}>
      <View style={styles.balance}>
        <Txt variant="secondary" color="textSecondary">
          {t('wallet.balanceLabel')}
        </Txt>
        <AmountText amount={data.balance} size="display" align="left" />
        <PendingLines wallet={data} />
      </View>

      <View style={styles.actions}>
        <Button
          fullWidth
          label={t('wallet.topUp')}
          offline={!online}
          disabled={!data.paymentNumber}
          onPress={() => setSheet('topUp')}
        />
        <Button
          fullWidth
          variant="secondary"
          label={t('wallet.cashOut')}
          offline={!online}
          disabled={blockKey !== null}
          onPress={() => setSheet('cashOut')}
        />
        {blockKey && blockKey !== 'noNumber' ? (
          <Txt variant="secondary" color="textSecondary" accessibilityLiveRegion="polite">
            {t(`wallet.block.${blockKey}`, {
              date: data.cashOutBlock?.until ? formatDateShort(data.cashOutBlock.until, lang) : '',
              amount: formatXAF(data.limits.cashOutMin, lang),
            })}
          </Txt>
        ) : null}
        {data.paymentNumber ? (
          <Txt variant="secondary" color="textSecondary">
            {t('wallet.numberLine', {
              operator: t(`common.operators.${data.paymentNumber.operator}`),
              number: data.paymentNumber.masked,
            })}
          </Txt>
        ) : (
          <>
            <Txt variant="secondary" color="textSecondary">
              {t('wallet.noNumber')}
            </Txt>
            <Button
              variant="text"
              label={t('moi.paymentNumber')}
              onPress={() => router.push('/moi')}
            />
          </>
        )}
      </View>

      <SectionHeader inset={false} title={t('wallet.history')} />
      {entries.isPending ? <SkeletonRows rows={3} /> : null}
      {entries.isError && !entries.data ? (
        <EmptyState
          icon={CircleAlert}
          title={t('emptyStates.loadFailed.title')}
          body={errorMessage(entries.error, t, lang)}
          actionLabel={t('common.actions.retry')}
          onAction={() => void entries.refetch()}
        />
      ) : null}
      {entries.isSuccess && list.length === 0 ? (
        <EmptyState
          icon={WalletCards}
          title={t('wallet.emptyTitle')}
          body={t('wallet.emptyBody')}
          actionLabel={t('wallet.topUp')}
          onAction={() => setSheet('topUp')}
        />
      ) : null}
      {list.length ? (
        <View style={styles.flush}>
          <GroupedList>
            {list.map((entry) => (
              <WalletEntryRow key={entry.id} entry={entry} now={now} />
            ))}
          </GroupedList>
        </View>
      ) : null}
      {entries.hasNextPage ? (
        <Button
          variant="secondary"
          fullWidth
          label={entries.isFetchingNextPage ? t('wallet.loadingMore') : t('wallet.loadMore')}
          loading={entries.isFetchingNextPage}
          onPress={() => void entries.fetchNextPage()}
        />
      ) : null}

      <TopUpSheet visible={sheet === 'topUp'} onClose={close} />
      <CashOutSheet visible={sheet === 'cashOut'} onClose={close} />
    </Screen>
  );
}

/** Top-ups and cash-outs confirmed but not finished: shown only when there are some. */
function PendingLines({ wallet }: { wallet: Wallet }) {
  const { t } = useTranslation();
  const lang = useLang();
  return (
    <>
      {wallet.pendingTopUps > 0 ? (
        <Txt variant="secondary" color="textSecondary">
          {t('wallet.pendingTopUps', { amount: formatXAF(wallet.pendingTopUps, lang) })}
        </Txt>
      ) : null}
      {wallet.pendingCashOuts > 0 ? (
        <Txt variant="secondary" color="textSecondary">
          {t('wallet.pendingCashOuts', { amount: formatXAF(wallet.pendingCashOuts, lang) })}
        </Txt>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  balance: { gap: space.s1, paddingTop: space.s2 },
  actions: { gap: space.s2 },
  flush: { marginHorizontal: -space.s4 },
});
