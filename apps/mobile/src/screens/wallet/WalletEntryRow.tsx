// One row of the wallet history (D44): plain row, date in Douala time, the description in the
// member's language, the group when the money went to or came from one, and the signed amount on
// the right. Money in is marked by a green arrow and the "+" sign; the amount itself is never
// coloured (DESIGN_SYSTEM.md 2.5).
import { useTranslation } from 'react-i18next';
import {
  ArrowDownLeft,
  ArrowUpFromLine,
  ArrowUpRight,
  Plus,
  Undo2,
  type LucideIcon,
} from 'lucide-react-native';
import type { WalletEntry, WalletEntryType } from '@njangi/shared/contracts/wallet';
import { useTheme } from '@/theme';
import { AmountText, ListRow, amountLabel, useLang } from '@/ui';
import { entryView } from '@/features/wallet/walletAmounts';

const ICONS: Record<WalletEntryType, LucideIcon> = {
  TOPUP: Plus,
  CASHOUT_SENT: ArrowUpFromLine,
  CASHOUT_RETURNED: Undo2,
  GROUP_PAYMENT: ArrowUpRight,
  GROUP_PAYOUT: ArrowDownLeft,
  // A payment the group could not settle, given back to the wallet (D44).
  GROUP_PAYMENT_REVERSED: Undo2,
};

interface WalletEntryRowProps {
  entry: WalletEntry;
  /** The current time, read once by the list so every row uses the same year. */
  now: Date;
  divider?: boolean;
}

export function WalletEntryRow({ entry, now, divider }: WalletEntryRowProps) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const lang = useLang();
  const view = entryView(entry, lang, now);
  const Glyph = ICONS[entry.type];
  const subtitle = [view.when, view.groupName].filter(Boolean).join(' · ');
  const details = [view.description, view.groupName].filter(Boolean).join(', ');
  return (
    <ListRow
      divider={divider}
      titleWeight="regular"
      title={view.description}
      subtitle={subtitle}
      leading={
        <Glyph
          size={24}
          color={view.incoming ? colors.statusPaid : colors.iconPrimary}
          strokeWidth={2}
        />
      }
      trailing={<AmountText amount={view.amount} sign="always" />}
      accessibilityLabel={t('wallet.entryA11y', {
        date: view.when,
        details,
        amount: amountLabel(view.amount, lang, 'always'),
      })}
    />
  );
}
