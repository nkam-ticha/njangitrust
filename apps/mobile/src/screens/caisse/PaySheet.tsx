// Pay the open obligations of the member (spec 2.6, 4.5): the server prepares the card with the exact
// total and fees; the member confirms it; the operator's answer is followed until it is final.
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatXAF, maskNumber } from '@njangi/shared';
import type { PendingActionDto } from '@njangi/shared/contracts/pending-actions';
import { space } from '@/theme';
import { Banner, Button, Txt, useLang } from '@/ui';
import { useConnectivity } from '@/state/connectivity';
import { usePayRequest } from '@/features/money/mutations';
import { errorMessage } from '@/features/errors/errorMessage';
import { useWallet } from '@/features/wallet/queries';
import { useCardDone } from '@/features/wallet/useCardDone';
import { clampTopUp, readShortfall, topUpBounds } from '@/features/wallet/walletAmounts';
import { TopUpSheet } from '../wallet/TopUpSheet';
import { ActionCard } from '../shared/ActionCard';
import { MoneyFollowUp } from './MoneyFollowUp';

interface PaySheetProps {
  groupId: string | null;
  obligationIds: string[];
  /** Operator of the member's payment number, as the operator code (MTN, ORANGE). */
  operator: string;
  /** The member's own full number (never shown to others). */
  ownNumber: string | null;
  /** The payment was confirmed: the money figures refresh. */
  onPaid: () => void;
  onDone: () => void;
}

export function PaySheet({
  groupId,
  obligationIds,
  operator,
  ownNumber,
  onPaid,
  onDone,
}: PaySheetProps) {
  const { t } = useTranslation();
  const lang = useLang();
  const online = useConnectivity((s) => s.online);
  const request = usePayRequest(groupId);
  const [action, setAction] = useState<PendingActionDto | null>(null);
  const [paymentRef, setPaymentRef] = useState<string | null>(null);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const operatorName = t(`common.operators.${operator}` as 'common.operators.UNKNOWN');
  const wallet = useWallet();
  // The money for a payment comes from the wallet: the wallet follows the card to its end.
  useCardDone(action?.id ?? null);

  const prepare = () =>
    request.mutate(obligationIds, {
      onSuccess: (prepared) => setAction(prepared),
    });

  // A short wallet is refused with the shortfall (a server figure): offer a top-up of exactly that,
  // and once the top-up is done come back and prepare the payment again.
  const short = readShortfall(request.error);
  const topUpAmount = short ? clampTopUp(short.shortfall, topUpBounds(wallet.data?.limits)) : null;
  const comeBack = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(comeBack.current), []);
  const onToppedUp = () => {
    // A moment to see the top-up card say "Rechargé", then back to the payment.
    comeBack.current = setTimeout(() => {
      setTopUpOpen(false);
      request.reset();
      prepare();
    }, 900);
  };

  if (!action) {
    return (
      <View style={{ gap: space.s4 }}>
        <Txt color="textSecondary">{t('caisse.tour.youPayHelp')}</Txt>
        {wallet.data ? (
          <Txt variant="bodyStrong">
            {t('wallet.pay.balance', { amount: formatXAF(wallet.data.balance, lang) })}
          </Txt>
        ) : null}
        {short ? (
          <Banner
            kind="info"
            text={t('wallet.pay.short', { amount: formatXAF(short.shortfall, lang) })}
          />
        ) : request.error ? (
          <Txt variant="secondary" color="textDanger" accessibilityLiveRegion="polite">
            {errorMessage(request.error, t, lang)}
          </Txt>
        ) : null}
        {topUpAmount !== null ? (
          <>
            <Button
              fullWidth
              label={t('wallet.pay.topUp', { amount: formatXAF(topUpAmount, lang) })}
              offline={!online}
              onPress={() => setTopUpOpen(true)}
            />
            <Button
              fullWidth
              variant="text"
              label={t('confirmation.buttons.retry')}
              loading={request.isPending}
              offline={!online}
              onPress={prepare}
            />
          </>
        ) : (
          <Button
            fullWidth
            label={t('common.actions.continue')}
            loading={request.isPending}
            offline={!online}
            disabled={obligationIds.length === 0 || request.isPending}
            onPress={prepare}
          />
        )}
        <TopUpSheet
          visible={topUpOpen}
          onClose={() => setTopUpOpen(false)}
          initialAmount={topUpAmount}
          onToppedUp={onToppedUp}
        />
      </View>
    );
  }

  return (
    <View style={{ gap: space.s4 }}>
      <ActionCard
        action={action}
        operator={operatorName}
        maskedNumber={ownNumber ? maskNumber(ownNumber) : undefined}
        onConfirmed={(_data, confirmed) => {
          setPaymentRef(confirmed?.result?.ref ?? null);
          onPaid();
        }}
        onCancelled={() => setAction(null)}
        onRetry={() => setAction(null)}
        onClose={onDone}
      />
      <MoneyFollowUp
        kind="payment"
        refId={paymentRef}
        actionId={action.id}
        groupId={groupId}
        operator={operator}
        ownNumber={ownNumber}
      />
    </View>
  );
}
