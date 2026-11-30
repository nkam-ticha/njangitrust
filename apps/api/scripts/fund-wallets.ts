// Wallet money for demo and evaluation members (D44), through the wallet's own services: a top-up
// row and the simulated Mobile Money edge, so every franc has an entry in the wallet ledger and a
// settled top-up, and the daily wallet check stays exact. Never writes a ledger row by hand.
// Import it after the environment (DATABASE_URL, PAYMENT_PROVIDER=simulator) is set.
import { WALLET_TX_LIMIT } from '@njangi/rules';
import { getPrisma } from '../src/lib/prisma';
import { createTopUp, submitTopUp, walletBalanceOf } from '../src/modules/wallet';

/** Tops each user's wallet up to `target` FCFA (one top-up at most, so run it again if needed). */
export async function fundWallets(userIds: readonly string[], target = 200_000): Promise<void> {
  const db = getPrisma();
  for (const userId of userIds) {
    const missing = Math.min(target - (await walletBalanceOf(db, userId)), WALLET_TX_LIMIT);
    if (missing < 25) continue;
    const number = await db.paymentNumber.findFirst({ where: { userId, activeTo: null } });
    if (!number) continue;
    const row = await db.$transaction((tx) =>
      createTopUp(tx, { userId, amount: missing, phone: number.number }),
    );
    await submitTopUp(row.id);
  }
}
