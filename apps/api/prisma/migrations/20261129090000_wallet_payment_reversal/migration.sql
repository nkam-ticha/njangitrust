-- D44, H1: a wallet payment that was taken but could not be settled in its group is given back by
-- an entry that is the exact negation of the payment (GROUP_PAYMENT_REVERSED). Additive: one new
-- value of the entry type. The append-only, chain and no-overdraft protections of
-- 20261128120000_member_wallets apply to it unchanged; the wallet's own check pairs it with its
-- payment (verifyWalletChain).
ALTER TYPE "WalletEntryType" ADD VALUE 'GROUP_PAYMENT_REVERSED';
