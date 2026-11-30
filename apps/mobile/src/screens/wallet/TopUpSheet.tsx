// Top up the wallet from Mobile Money (D44). The member types a whole amount (or taps a quick one);
// the server prepares the card with the exact figures and the member's masked number; the money
// moves only when the member confirms. The primary button sits in the sheet's sticky footer, so it
// never falls below the fold. The amount can be prefilled (a payment that is short of money).
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatXAF } from '@njangi/shared';
import type { PendingActionDto } from '@njangi/shared/contracts/pending-actions';
import { space } from '@/theme';
import { AmountInput, Banner, BottomSheet, Button, Txt, useLang } from '@/ui';
import { useConnectivity } from '@/state/connectivity';
import { errorMessage } from '@/features/errors/errorMessage';
import { useRequestTopUp } from '@/features/wallet/mutations';
import { useRefreshWallet, useWallet } from '@/features/wallet/queries';
import { useCardDone } from '@/features/wallet/useCardDone';
import { TOP_UP_QUICK_AMOUNTS, checkAmount, topUpBounds } from '@/features/wallet/walletAmounts';
import { ActionCard } from '../shared/ActionCard';

interface TopUpSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Amount typed in when the sheet opens (the shortfall of a payment); null to start empty. */
  initialAmount?: number | null;
  /** The top-up is DONE: the money is in the wallet. */
  onToppedUp?: () => void;
}

interface TopUpFlow {
  step: 'amount' | 'confirm';
  body: ReactNode;
  footer: ReactNode;
  reset: () => void;
  clearError: () => void;
}

function useTopUpFlow({ initialAmount = null, onToppedUp, onClose }: TopUpSheetProps): TopUpFlow {
  const { t } = useTranslation();
  const lang = useLang();
  const online = useConnectivity((s) => s.online);
  const wallet = useWallet();
  const refresh = useRefreshWallet();
  const request = useRequestTopUp();
  const [amount, setAmount] = useState<number | null>(initialAmount);
  const [action, setAction] = useState<PendingActionDto | null>(null);
  useCardDone(action?.id ?? null, onToppedUp);

  const bounds = topUpBounds(wallet.data?.limits);
  const number = wallet.data?.paymentNumber ?? null;
  const operatorName = number
    ? t(`common.operators.${number.operator}` as 'common.operators.UNKNOWN')
    : '';
  const canSubmit = checkAmount(amount, bounds) === 'OK' && !!number;

  const reset = () => {
    setAmount(initialAmount);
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

  return {
    step: 'amount',
    reset,
    clearError: request.reset,
    body: (
      <View style={styles.wrap}>
        <AmountInput
          label={t('wallet.topUpSheet.amountLabel')}
          value={amount}
          onChange={setAmount}
          min={bounds.min}
          max={bounds.max}
          helper={t('wallet.topUpSheet.limit', { amount: formatXAF(bounds.max, lang) })}
          quick={TOP_UP_QUICK_AMOUNTS.filter((a) => a <= bounds.max).map((a) => ({
            label: formatXAF(a, lang),
            amount: a,
          }))}
        />
        {number ? (
          <Txt variant="secondary" color="textSecondary">
            {t('wallet.topUpSheet.from', { operator: operatorName, number: number.masked })}
          </Txt>
        ) : wallet.data ? (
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
        label={t('wallet.topUpSheet.prepare')}
        loading={request.isPending}
        offline={!online}
        disabled={!canSubmit || request.isPending}
        onPress={() => {
          if (amount === null) return;
          request.mutate(amount, { onSuccess: (prepared) => setAction(prepared) });
        }}
      />
    ),
  };
}

/** The top-up sheet: amount step, then the server's confirmation card. */
export function TopUpSheet(props: TopUpSheetProps) {
  const { visible, onClose } = props;
  const { t } = useTranslation();
  const flow = useTopUpFlow(props);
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
        flow.step === 'confirm' ? t('wallet.topUpSheet.reviewTitle') : t('wallet.topUpSheet.title')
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
