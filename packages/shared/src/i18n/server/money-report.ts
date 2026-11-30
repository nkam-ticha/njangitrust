// Words of the member's financial record (D34 extension): a formal, black-and-white PDF in the member's language.
// It speaks of "le membre" like the statements; only the one-line note under the title keeps the
// app's "tu". Every label of the document lives here, in both languages.
import type { Lang } from '../../lang';

export interface MoneyReportLabels {
  title: string;
  /** The one-line note under the title. */
  note: string;
  member: string;
  issued: string;
  summaryTitle: string;
  summary: { group: string; toPay: string; paid: string; received: string };
  group: { role: string; status: string; reliability: string };
  roles: { ADMIN: string; MEMBER: string };
  memberships: {
    INVITED: string;
    ACTIVE: string;
    LEAVING: string;
    LEFT: string;
    REMOVED: string;
  };
  reliabilityScore: string;
  reliabilityNew: string;
  none: string;
  /** Labels of the totals rows. */
  totals: {
    dues: string;
    payments: string;
    payouts: string;
    loans: string;
    ledger: string;
    walletBalance: string;
    walletTopUps: string;
    walletCashOuts: string;
  };
  dues: {
    title: string;
    due: string;
    what: string;
    round: string;
    amount: string;
    status: string;
    paidOn: string;
  };
  payments: { title: string; date: string; amount: string; fee: string; status: string };
  payouts: {
    title: string;
    date: string;
    kind: string;
    amount: string;
    fee: string;
    status: string;
  };
  loans: {
    title: string;
    date: string;
    amount: string;
    rate: string;
    months: string;
    interest: string;
    total: string;
    status: string;
    installmentsTitle: string;
    due: string;
    installment: string;
    paidOn: string;
  };
  bids: { title: string; date: string; round: string; amount: string; result: string };
  bidResult: { won: string; notWon: string };
  ledger: {
    title: string;
    caption: string;
    date: string;
    entry: string;
    available: string;
    debt: string;
  };
  wallet: {
    title: string;
    entries: string;
    date: string;
    entry: string;
    group: string;
    amount: string;
    topUps: string;
    cashOuts: string;
    operationAmount: string;
    status: string;
    settledOn: string;
  };
  walletTypes: {
    TOPUP: string;
    CASHOUT_SENT: string;
    CASHOUT_RETURNED: string;
    GROUP_PAYMENT: string;
    GROUP_PAYOUT: string;
    GROUP_PAYMENT_REVERSED: string;
  };
  kinds: {
    CONTRIBUTION: string;
    SOLIDARITY: string;
    FINE: string;
    LOAN_INSTALLMENT: string;
    BID: string;
    SHORTFALL_SHARE: string;
    CORRECTION: string;
  };
  obligationStatus: { DUE: string; PAID: string; SETTLED: string; CANCELLED: string };
  operationStatus: {
    CREATED: string;
    PENDING: string;
    SUCCESSFUL: string;
    REFUNDED: string;
    FAILED: string;
    EXPIRED: string;
  };
  payoutKinds: { WITHDRAWAL: string; LOAN: string; SOLIDARITY: string };
  loanStatus: {
    REQUESTED: string;
    APPROVED: string;
    REJECTED: string;
    DISBURSED: string;
    REPAID: string;
    OVERDUE: string;
    EXPIRED: string;
    REFUNDED: string;
  };
  /** The ledger's entry types as a member reads them; any other type reads `otherEntry`. */
  ledgerTypes: Record<string, string>;
  otherEntry: string;
  months: string;
  page: string;
  footerNote: string;
}

export const moneyReportLabels: Record<Lang, MoneyReportLabels> = {
  fr: {
    title: 'Mon dossier financier',
    note: 'Document personnel : il ne contient que tes données financières.',
    member: 'Membre',
    issued: 'Édité le',
    summaryTitle: 'Résumé par groupe',
    summary: {
      group: 'Groupe',
      toPay: 'Reste à payer',
      paid: 'Total payé',
      received: 'Total reçu',
    },
    group: { role: 'Rôle', status: 'Statut', reliability: 'Fiabilité' },
    roles: { ADMIN: 'Administrateur', MEMBER: 'Membre' },
    memberships: {
      INVITED: 'Invité',
      ACTIVE: 'Actif',
      LEAVING: 'Départ annoncé',
      LEFT: 'A quitté le groupe',
      REMOVED: 'Retiré du groupe',
    },
    reliabilityScore: '{{percent}} % ({{onTime}} sur {{total}} à temps)',
    reliabilityNew: 'Nouveau membre (moins de 3 échéances)',
    none: 'Aucune opération',
    totals: {
      dues: 'Reste à payer',
      payments: 'Total des paiements réussis',
      payouts: 'Total des versements réussis',
      loans: 'Total des prêts versés',
      ledger: 'Solde des mouvements',
      walletBalance: 'Solde du portefeuille',
      walletTopUps: 'Total des recharges réussies',
      walletCashOuts: 'Total des retraits réussis',
    },
    dues: {
      title: 'Cotisations et dettes',
      due: 'Échéance',
      what: 'Nature',
      round: 'Tour',
      amount: 'Montant',
      status: 'Statut',
      paidOn: 'Payé le',
    },
    payments: {
      title: 'Paiements effectués',
      date: 'Date',
      amount: 'Montant',
      fee: 'Frais',
      status: 'Statut',
    },
    payouts: {
      title: 'Versements et retraits reçus',
      date: 'Date',
      kind: 'Nature',
      amount: 'Montant',
      fee: 'Frais',
      status: 'Statut',
    },
    loans: {
      title: 'Prêts',
      date: 'Date',
      amount: 'Montant',
      rate: 'Taux',
      months: 'Durée',
      interest: 'Intérêts',
      total: 'À rembourser',
      status: 'Statut',
      installmentsTitle: 'Échéances de remboursement',
      due: 'Échéance',
      installment: 'Montant',
      paidOn: 'Payé le',
    },
    bids: {
      title: 'Enchères',
      date: 'Date',
      round: 'Tour',
      amount: 'Montant',
      result: 'Résultat',
    },
    bidResult: { won: 'Gagnée', notWon: 'Non gagnée ou en cours' },
    ledger: {
      title: 'Mouvements du registre me concernant',
      caption:
        'Disponible : un montant positif augmente la somme que le membre peut retirer. Dette : un montant positif augmente ce que le membre doit au groupe.',
      date: 'Date',
      entry: 'Opération',
      available: 'Disponible',
      debt: 'Dette',
    },
    wallet: {
      title: 'Mon portefeuille',
      entries: 'Mouvements du portefeuille',
      date: 'Date',
      entry: 'Opération',
      group: 'Groupe',
      amount: 'Montant',
      topUps: 'Recharges Mobile Money',
      cashOuts: 'Retraits vers Mobile Money',
      operationAmount: 'Montant',
      status: 'Statut',
      settledOn: 'Terminé le',
    },
    walletTypes: {
      TOPUP: 'Recharge',
      CASHOUT_SENT: 'Retrait vers Mobile Money',
      CASHOUT_RETURNED: 'Retrait refusé, somme rendue',
      GROUP_PAYMENT: 'Paiement à un groupe',
      GROUP_PAYOUT: 'Somme reçue d’un groupe',
      GROUP_PAYMENT_REVERSED: 'Paiement annulé, somme rendue',
    },
    kinds: {
      CONTRIBUTION: 'Cotisation',
      SOLIDARITY: 'Caisse de secours',
      FINE: 'Amende',
      LOAN_INSTALLMENT: 'Remboursement de prêt',
      BID: 'Enchère',
      SHORTFALL_SHARE: 'Part de remboursement',
      CORRECTION: 'Correction',
    },
    obligationStatus: { DUE: 'À payer', PAID: 'Payé', SETTLED: 'Réglé', CANCELLED: 'Annulé' },
    operationStatus: {
      CREATED: 'Créé',
      PENDING: 'En cours',
      SUCCESSFUL: 'Réussi',
      REFUNDED: 'Remboursé',
      FAILED: 'Échoué',
      EXPIRED: 'Expiré',
    },
    payoutKinds: {
      WITHDRAWAL: 'Retrait',
      LOAN: 'Prêt reçu',
      SOLIDARITY: 'Soutien de la caisse de secours',
    },
    loanStatus: {
      REQUESTED: 'Demandé',
      APPROVED: 'Approuvé',
      REJECTED: 'Refusé',
      DISBURSED: 'Versé',
      REPAID: 'Remboursé',
      OVERDUE: 'En retard',
      EXPIRED: 'Expiré',
      REFUNDED: 'Annulé et rendu',
    },
    ledgerTypes: {
      PAYMENT_RECEIVED: 'Paiement reçu',
      FINE_ASSESSED: 'Amende',
      BID_ASSESSED: 'Enchère gagnée',
      AUTO_SETTLEMENT: 'Dette réglée sur un versement',
      DISBURSEMENT_SENT: 'Retrait envoyé',
      WITHDRAWAL_COMPLETED: 'Retrait terminé',
      LOAN_DISBURSED: 'Prêt versé',
      SOLIDARITY_DISBURSED: 'Soutien versé',
      DISBURSEMENT_RETURNED: 'Envoi rendu',
      DISBURSEMENT_REFUNDED: 'Envoi remboursé',
      LEAVER_REFUND: 'Remboursement de départ',
      FUND_DISTRIBUTION: 'Part de la caisse générale',
      POT_ASSIGNED: 'Mise gagnante reçue',
      POT_CORRECTION: 'Correction de la mise',
      CLAWBACK: 'Somme à rendre',
      CLAWBACK_RELEASE: 'Somme rendue par la caisse de secours',
      REVERSAL: 'Annulation',
      EVENT: 'Événement du groupe',
    },
    otherEntry: 'Opération',
    months: '{{count}} mois',
    page: 'Page {{page}} / {{pages}}',
    footerNote: 'Montants en francs CFA entiers. Dates et heures du Cameroun.',
  },
  en: {
    title: 'My financial record',
    note: 'Personal document: it holds only your financial data.',
    member: 'Member',
    issued: 'Issued on',
    summaryTitle: 'Summary by group',
    summary: {
      group: 'Group',
      toPay: 'Still to pay',
      paid: 'Total paid',
      received: 'Total received',
    },
    group: { role: 'Role', status: 'Status', reliability: 'Reliability' },
    roles: { ADMIN: 'Administrator', MEMBER: 'Member' },
    memberships: {
      INVITED: 'Invited',
      ACTIVE: 'Active',
      LEAVING: 'Leaving',
      LEFT: 'Left the group',
      REMOVED: 'Removed from the group',
    },
    reliabilityScore: '{{percent}}% ({{onTime}} of {{total}} on time)',
    reliabilityNew: 'New member (fewer than 3 due items)',
    none: 'No transactions',
    totals: {
      dues: 'Still to pay',
      payments: 'Total of successful payments',
      payouts: 'Total of successful payouts',
      loans: 'Total of loans paid out',
      ledger: 'Net of the movements',
      walletBalance: 'Wallet balance',
      walletTopUps: 'Total of successful top-ups',
      walletCashOuts: 'Total of successful cash-outs',
    },
    dues: {
      title: 'Contributions and debts',
      due: 'Due date',
      what: 'Type',
      round: 'Round',
      amount: 'Amount',
      status: 'Status',
      paidOn: 'Paid on',
    },
    payments: {
      title: 'Payments made',
      date: 'Date',
      amount: 'Amount',
      fee: 'Fee',
      status: 'Status',
    },
    payouts: {
      title: 'Payouts and withdrawals received',
      date: 'Date',
      kind: 'Type',
      amount: 'Amount',
      fee: 'Fee',
      status: 'Status',
    },
    loans: {
      title: 'Loans',
      date: 'Date',
      amount: 'Amount',
      rate: 'Rate',
      months: 'Length',
      interest: 'Interest',
      total: 'To repay',
      status: 'Status',
      installmentsTitle: 'Loan installments',
      due: 'Due date',
      installment: 'Amount',
      paidOn: 'Paid on',
    },
    bids: {
      title: 'Bids',
      date: 'Date',
      round: 'Round',
      amount: 'Amount',
      result: 'Result',
    },
    bidResult: { won: 'Won', notWon: 'Not won or still open' },
    ledger: {
      title: 'Ledger entries about me',
      caption:
        'Available: a positive amount increases what the member can withdraw. Debt: a positive amount increases what the member owes the group.',
      date: 'Date',
      entry: 'Entry',
      available: 'Available',
      debt: 'Debt',
    },
    wallet: {
      title: 'My wallet',
      entries: 'Wallet movements',
      date: 'Date',
      entry: 'Entry',
      group: 'Group',
      amount: 'Amount',
      topUps: 'Mobile Money top-ups',
      cashOuts: 'Cash-outs to Mobile Money',
      operationAmount: 'Amount',
      status: 'Status',
      settledOn: 'Completed on',
    },
    walletTypes: {
      TOPUP: 'Top-up',
      CASHOUT_SENT: 'Cash-out to Mobile Money',
      CASHOUT_RETURNED: 'Cash-out refused, money returned',
      GROUP_PAYMENT: 'Payment to a group',
      GROUP_PAYOUT: 'Money received from a group',
      GROUP_PAYMENT_REVERSED: 'Payment cancelled, money returned',
    },
    kinds: {
      CONTRIBUTION: 'Contribution',
      SOLIDARITY: 'Solidarity fund',
      FINE: 'Fine',
      LOAN_INSTALLMENT: 'Loan repayment',
      BID: 'Bid',
      SHORTFALL_SHARE: 'Refund share',
      CORRECTION: 'Correction',
    },
    obligationStatus: { DUE: 'To pay', PAID: 'Paid', SETTLED: 'Settled', CANCELLED: 'Cancelled' },
    operationStatus: {
      CREATED: 'Created',
      PENDING: 'In progress',
      SUCCESSFUL: 'Successful',
      REFUNDED: 'Refunded',
      FAILED: 'Failed',
      EXPIRED: 'Expired',
    },
    payoutKinds: {
      WITHDRAWAL: 'Withdrawal',
      LOAN: 'Loan received',
      SOLIDARITY: 'Solidarity fund support',
    },
    loanStatus: {
      REQUESTED: 'Requested',
      APPROVED: 'Approved',
      REJECTED: 'Refused',
      DISBURSED: 'Paid out',
      REPAID: 'Repaid',
      OVERDUE: 'Overdue',
      EXPIRED: 'Expired',
      REFUNDED: 'Cancelled and returned',
    },
    ledgerTypes: {
      PAYMENT_RECEIVED: 'Payment received',
      FINE_ASSESSED: 'Fine',
      BID_ASSESSED: 'Winning bid',
      AUTO_SETTLEMENT: 'Debt settled from a payout',
      DISBURSEMENT_SENT: 'Withdrawal sent',
      WITHDRAWAL_COMPLETED: 'Withdrawal completed',
      LOAN_DISBURSED: 'Loan paid out',
      SOLIDARITY_DISBURSED: 'Support paid out',
      DISBURSEMENT_RETURNED: 'Sending returned',
      DISBURSEMENT_REFUNDED: 'Sending refunded',
      LEAVER_REFUND: 'Leaving refund',
      FUND_DISTRIBUTION: 'General fund share',
      POT_ASSIGNED: 'Winning bid pot received',
      POT_CORRECTION: 'Pot correction',
      CLAWBACK: 'Amount to give back',
      CLAWBACK_RELEASE: 'Amount returned by the solidarity fund',
      REVERSAL: 'Reversal',
      EVENT: 'Group event',
    },
    otherEntry: 'Entry',
    months: '{{count}} months',
    page: 'Page {{page}} / {{pages}}',
    footerNote: 'Amounts in whole CFA francs. Cameroon dates and times.',
  },
};
