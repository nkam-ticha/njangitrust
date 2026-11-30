// Server texts of the member wallet (D44): errors, cards, ledger lines and notifications. French
// uses "tu". Amounts and dates are filled in with formatXAF and formatDateTime by the caller, one
// value per language ({{name}} placeholders, see bilingual in @njangi/shared). A phone number is
// never put in a text here: the card shows the masked own number as a parameter.
export const walletErrorTexts = {
  WALLET_INSUFFICIENT: {
    fr: 'Ton portefeuille contient {{balance}} : il manque {{shortfall}}. Recharge-le d’abord.',
    en: 'Your wallet holds {{balance}}: {{shortfall}} is missing. Top it up first.',
  },
  WALLET_AMOUNT_TOO_SMALL: {
    fr: 'Le montant minimum est de {{minimum}}.',
    en: 'The minimum amount is {{minimum}}.',
  },
  WALLET_LIMIT_EXCEEDED: {
    fr: 'Une opération Mobile Money est limitée à {{limit}}.',
    en: 'One Mobile Money operation is limited to {{limit}}.',
  },
  WALLET_CASH_OUT_HELD: {
    fr: 'Tu as changé ton numéro de paiement : les retraits vers Mobile Money sont suspendus jusqu’au {{date}}.',
    en: 'You changed your payment number: cash-outs to Mobile Money are held until {{date}}.',
  },
  WALLET_CASH_OUT_PAUSED: {
    fr: 'Les retraits vers Mobile Money sont en pause jusqu’à la prochaine vérification des portefeuilles. Tes paiements restent possibles.',
    en: 'Cash-outs to Mobile Money are paused until the next wallet check. Your payments still work.',
  },
  WALLET_CASH_OUT_IN_PROGRESS: {
    fr: 'Un retrait vers Mobile Money est déjà en cours. Attends qu’il soit terminé.',
    en: 'A cash-out to Mobile Money is already in progress. Wait until it is finished.',
  },
  WALLET_PAYMENT_NUMBER_MISSING: {
    fr: 'Ajoute un numéro Mobile Money dans l’onglet Moi avant de recharger ou de retirer.',
    en: 'Add a Mobile Money number in the Me tab before topping up or cashing out.',
  },
  WALLET_OPERATION_FAILED: {
    fr: 'L’opération Mobile Money n’a pas pu aboutir. Réessaie dans un instant.',
    en: 'The Mobile Money operation could not go through. Try again shortly.',
  },
  WALLET_NOT_AVAILABLE: {
    fr: 'Cette action n’est plus disponible. Actualise l’écran puis prépare-la de nouveau.',
    en: 'This action is no longer available. Refresh the screen and prepare it again.',
  },
} as const;

/** Why an account cannot be deleted while its wallet is not empty or an operation is running. */
export const walletAccountErrorTexts = {
  DELETE_WALLET_HAS_MONEY: {
    fr: 'Ton portefeuille contient encore de l’argent : retire-le vers Mobile Money avant de supprimer ton compte.',
    en: 'Your wallet still holds money: cash it out to Mobile Money before deleting your account.',
  },
  DELETE_WALLET_OPERATION_IN_PROGRESS: {
    fr: 'Une recharge ou un retrait de ton portefeuille est en cours. Attends qu’il soit terminé.',
    en: 'A wallet top-up or cash-out is in progress. Wait until it is finished.',
  },
} as const;

export const walletTexts = {
  /** The PAY card note in wallet mode. */
  payTakenFromWallet: { fr: 'Prélevé sur ton portefeuille', en: 'Taken from your wallet' },
  /** A group payment the wallet could not cover when it was sent (it was short by then). */
  payFailedInsufficient: {
    fr: 'Ton portefeuille ne couvre pas ce paiement. Recharge-le puis réessaie.',
    en: 'Your wallet does not cover this payment. Top it up and try again.',
  },
  /** A payment taken from the wallet that could not be booked in the group: the money is back. */
  payReversed: {
    fr: 'Paiement annulé, ton portefeuille est recrédité',
    en: 'Payment cancelled, your wallet has been credited back',
  },
  /** The WITHDRAW card destination in wallet mode. */
  withdrawToWallet: { fr: 'Vers ton portefeuille', en: 'To your wallet' },

  topUpTitle: { fr: 'Recharger ton portefeuille', en: 'Top up your wallet' },
  topUpLine: { fr: 'Recharge Mobile Money', en: 'Mobile Money top-up' },
  topUpNote: { fr: 'Depuis {{operator}} {{number}}', en: 'From {{operator}} {{number}}' },
  topUpButton: { fr: 'Recharger {{amount}}', en: 'Top up {{amount}}' },
  topUpDone: { fr: 'Recharge de {{amount}} effectuée', en: 'Top-up of {{amount}} done' },
  topUpFailed: {
    fr: 'La recharge a été refusée par l’opérateur. Rien n’a été ajouté à ton portefeuille.',
    en: 'The operator declined the top-up. Nothing was added to your wallet.',
  },

  cashOutTitle: { fr: 'Retirer vers Mobile Money', en: 'Cash out to Mobile Money' },
  cashOutLine: { fr: 'Retrait vers Mobile Money', en: 'Cash-out to Mobile Money' },
  cashOutNote: { fr: 'Vers {{operator}} {{number}}', en: 'To {{operator}} {{number}}' },
  cashOutButton: { fr: 'Retirer {{amount}}', en: 'Cash out {{amount}}' },
  cashOutDone: { fr: 'Retrait de {{amount}} effectué', en: 'Cash-out of {{amount}} done' },
  cashOutFailed: {
    fr: 'Le retrait vers Mobile Money a échoué. Ton argent est de nouveau dans ton portefeuille.',
    en: 'The cash-out to Mobile Money failed. Your money is back in your wallet.',
  },

  /** Lines of the wallet history, one per entry type. */
  entryTopUp: { fr: 'Recharge Mobile Money', en: 'Mobile Money top-up' },
  entryCashOutSent: { fr: 'Retrait vers Mobile Money', en: 'Cash-out to Mobile Money' },
  entryCashOutReturned: {
    fr: 'Retrait refusé, argent rendu',
    en: 'Cash-out refused, money returned',
  },
  entryGroupPayment: { fr: 'Paiement à un groupe', en: 'Payment to a group' },
  entryGroupPayout: { fr: 'Versement d’un groupe', en: 'Payout from a group' },
  entryPaymentReversed: {
    fr: 'Paiement annulé, argent rendu',
    en: 'Payment cancelled, money returned',
  },

  notifyTopUpTitle: { fr: 'Recharge reçue', en: 'Top-up received' },
  notifyTopUpBody: {
    fr: '{{amount}} ont été ajoutés à ton portefeuille.',
    en: '{{amount}} was added to your wallet.',
  },
  notifyCashOutTitle: {
    fr: 'Retrait vers Mobile Money effectué',
    en: 'Cash-out to Mobile Money done',
  },
  notifyCashOutBody: {
    fr: '{{amount}} ont été envoyés vers ton numéro de paiement.',
    en: '{{amount}} was sent to your payment number.',
  },
  notifyCheckTitle: { fr: 'Vérification des portefeuilles', en: 'Wallet check' },
  notifyCheckBody: {
    fr: 'La vérification des portefeuilles a trouvé un écart. Les retraits vers Mobile Money sont suspendus jusqu’à sa résolution. Tes paiements restent possibles.',
    en: 'The wallet check found a difference. Cash-outs to Mobile Money are paused until it is resolved. Your payments still work.',
  },
} as const;

/** A payout first reported failed that the operator later confirmed (owner decision, 29 Nov). */
export const lateSuccessTexts = {
  noticeTitle: { fr: 'Un envoi a finalement abouti', en: 'A payment went through after all' },
  noticeBody: {
    fr: 'L’opérateur a confirmé un envoi d’abord signalé comme échoué. Ton solde a été ajusté en conséquence.',
    en: 'The operator confirmed a payment first reported as failed. Your balance was adjusted accordingly.',
  },
  noticeDebtBody: {
    fr: 'L’opérateur a confirmé un envoi d’abord signalé comme échoué. Une partie est à rembourser au groupe : tu la retrouves dans tes dettes.',
    en: 'The operator confirmed a payment first reported as failed. Part of it is owed to the group: you will find it in your debts.',
  },
  sentFr: 'Envoi confirmé tardivement par l’opérateur, montant repris',
  sentEn: 'Send confirmed late by the operator, amount taken back',
  doneWithdrawalFr: 'Retrait effectué',
  doneWithdrawalEn: 'Withdrawal completed',
  doneLoanFr: 'Prêt versé',
  doneLoanEn: 'Loan paid out',
  doneSolidarityFr: 'Soutien de secours versé',
  doneSolidarityEn: 'Solidarity support paid',
} as const;
