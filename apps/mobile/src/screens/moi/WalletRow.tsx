// "Mon portefeuille" on the Moi tab (D44): the balance, and a tap opens the wallet screen. A row of
// the grouped list, so the list passes it `divider`.
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { AmountText, ListRow } from '@/ui';
import { useWallet } from '@/features/wallet/queries';
import { newRoute } from '../shared/routes';

export function WalletRow({ divider }: { divider?: boolean }) {
  const { t } = useTranslation();
  const router = useRouter();
  const wallet = useWallet();
  return (
    <ListRow
      divider={divider}
      title={t('wallet.title')}
      titleWeight="regular"
      trailing={wallet.data ? <AmountText amount={wallet.data.balance} size="small" /> : undefined}
      chevron
      onPress={() => router.push(newRoute('/wallet'))}
    />
  );
}
