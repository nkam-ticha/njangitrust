// Cash out of the wallet to the member's own Mobile Money number (D44). The member types a whole
// amount or takes everything possible ("Tout"); the server prepares the card and refuses when a hold,
// a paused check or another cash-out is in the way. The money leaves only when the member confirms.
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatDateShort, formatXAF } from '@njangi/shared';
import type { PendingActionDto } from '@njangi/shared/contracts/pending-actions';
import { space } from '@/theme';
import { AmountInput, Banner, BottomSheet, Button, Txt, useLang } from '@/ui';
import { useConnectivity } from '@/state/connectivity';
import { errorMessage } from '@/features/errors/errorMessage';
import { useRequestCashOut } from '@/features/wallet/mutations';
import { useRefreshWallet, useWallet } from '@/features/wallet/queries';
import { useCardDone } from '@/features/wallet/useCardDone';
import { cashOutBlockKey, cashOutBounds, checkAmount } from '@/features/wallet/walletAmounts';
import { ActionCard } from '../shared/ActionCard';

interface CashOutSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The cash-out is DONE: the money left the wallet. */
  onCashedOut?: () => void;
}

interface CashOutFlow {
  step: 'amount' | 'confirm';
  body: ReactNode;
  footer: ReactNode;
  reset: () => void;
  clearError: () => void;
}

function useCashOutFlow({ onCashedOut, onClose }: CashOutSheetProps): CashOutFlow {
  const { t } = useTranslation();
  const lang = useLang();
  const online = useConnectivity((s) => s.online);
  const wallet = useWallet();
  const refresh = useRefreshWallet();
  const request = useRequestCashOut();
  const [amount, setAmount] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const [action, setAction] = useState<PendingActionDto | null>(null);
  useCardDone(action?.id ?? null, onCashedOut);

  const data = wallet.data;
  const bounds = cashOutBounds(data);
  const number = data?.paymentNumber ?? null;
  const operatorName = number
    ? t(`common.operators.${number.operator}` as 'common.operators.UNKNOWN')
    : '';
  const blockKey = data ? cashOutBlockKey(data) : null;
  const submitted: number | 'ALL' | null = all ? 'ALL' : amount;
  const amountOk = all ? bounds.max >= bounds.min : checkAmount(amount, bounds) === 'OK';
  const canSubmit = amountOk && !!number && !blockKey;

  const reset = () => {
    setAmount(null);
    setAll(false);
    setAction(null);
    request.reset();
  };

  if (action) {
    return {
      step: 'confirm',
      footer: null,
      reset,
      clearError: request.reset,
      body: (
        <View style={styles.wrap}>
          <ActionCard
            action={action}
            operator={operatorName || undefined}
            maskedNumber={number?.masked}
            onConfirmed={refresh}
            onCancelled={() => setAction(null)}
            onRetry={() => setAction(null)}
            onClose={onClose}
          />
        </View>
      ),
    };
  }

  // With no payment number the sheet already says so (the banner below): no second message.
  const blockText =
    blockKey && blockKey !== 'noNumber'
      ? t(`wallet.block.${blockKey}`, {
          date: data?.cashOutBlock?.until ? formatDateShort(data.cashOutBlock.until, lang) : '',
          amount: formatXAF(bounds.min, lang),
        })
      : null;

  return {
    step: 'amount',
    reset,
    clearError: request.reset,
    body: (
      <View style={styles.wrap}>
        {blockText ? <Banner kind="error" text={blockText} /> : null}
        <AmountInput
          label={t('wallet.cashOutSheet.amountLabel')}
          value={all ? bounds.max : amount}
          onChange={(value) => {
            setAll(false);
            setAmount(value);
          }}
          min={bounds.min}
          max={bounds.max}
          helper={t('wallet.cashOutSheet.max', { amount: formatXAF(bounds.max, lang) })}
        />
        <Button
          variant="secondary"
          fullWidth
          label={t('wallet.cashOutSheet.all')}
          disabled={bounds.max < bounds.min}
          onPress={() => setAll(true)}
        />
        {number ? (
          <Txt variant="secondary" color="textSecondary">
            {t('wallet.cashOutSheet.to', { operator: operatorName, number: number.masked })}
          </Txt>
        ) : data ? (
          <Banner kind="error" text={t('wallet.noNumber')} />
        ) : null}
        {request.error ? (
          <Txt variant="secondary" color="textDanger" accessibilityLiveRegion="polite">
            {errorMessage(request.error, t, lang)}
          </Txt>
        ) : null}
      </View>
    ),
    footer: (
      <Button
        fullWidth
        label={t('wallet.cashOutSheet.prepare')}
        loading={request.isPending}
        offline={!online}
        disabled={!canSubmit || request.isPending}
        onPress={() => {
          if (submitted === null) return;
          request.mutate(submitted, { onSuccess: (prepared) => setAction(prepared) });
        }}
      />
    ),
  };
}

/** The cash-out sheet: amount step, then the server's confirmation card. */
export function CashOutSheet(props: CashOutSheetProps) {
  const { visible, onClose } = props;
  const { t } = useTranslation();
  const flow = useCashOutFlow(props);
  // Each opening starts from the amount step (state adjusted during render, not in an effect).
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) flow.reset();
  }
  const close = () => {
    flow.clearError();
    onClose();
  };
  return (
    <BottomSheet
      visible={visible}
      onClose={close}
      title={
        flow.step === 'confirm'
          ? t('wallet.cashOutSheet.reviewTitle')
          : t('wallet.cashOutSheet.title')
      }
      footer={flow.footer}
    >
      {flow.body}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.s4 },
});
