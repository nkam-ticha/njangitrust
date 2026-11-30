// Server texts for the payment reminders (spec 1.8, 2.9 `reminders`, FSD NOT-01, R6.1, R12.3).
// French uses "tu". No phone number, no name of anyone else: only the member's own amount.
import type { Bilingual } from '../../lang';

export const paymentReminderTexts = {
  titleBefore: {
    fr: 'Rappel de paiement',
    en: 'Payment reminder',
  },
  titleLastDay: {
    fr: 'Dernier jour pour payer',
    en: 'Last day to pay',
  },
  titleLate: {
    fr: 'Paiement en retard',
    en: 'Payment overdue',
  },
  /** D-3: spec 1.8 "Tu dois 11 000 FCFA pour le tour 4. Payer maintenant ?" */
  bodyThreeDays: {
    fr: 'Tu dois {{amount}} pour {{item}}, à payer avant {{deadline}}. Payer maintenant ?',
    en: 'You owe {{amount}} for {{item}}, to pay before {{deadline}}. Pay now?',
  },
  bodyDayBefore: {
    fr: 'Demain est le dernier jour : tu dois {{amount}} pour {{item}}, avant {{deadline}}. Payer maintenant ?',
    en: 'Tomorrow is the last day: you owe {{amount}} for {{item}}, before {{deadline}}. Pay now?',
  },
  bodyDeadlineDay: {
    fr: 'C’est aujourd’hui : tu dois {{amount}} pour {{item}}, avant {{deadline}}. Payer maintenant ?',
    en: 'It is today: you owe {{amount}} for {{item}}, before {{deadline}}. Pay now?',
  },
  /** D+1 with the fine the late payment brought (R6.1). */
  bodyLateWithFine: {
    fr: 'Tu n’as pas payé {{item}} à temps : une amende de {{fine}} a été appliquée. Tu dois maintenant {{amount}}. Payer maintenant ?',
    en: 'You did not pay {{item}} in time: a fine of {{fine}} was applied. You now owe {{amount}}. Pay now?',
  },
  bodyLate: {
    fr: 'Tu n’as pas payé {{item}} à temps. Tu dois maintenant {{amount}}. Payer maintenant ?',
    en: 'You did not pay {{item}} in time. You now owe {{amount}}. Pay now?',
  },
  itemRound: { fr: 'le tour {{round}}', en: 'round {{round}}' },
  itemRounds: { fr: 'les tours {{rounds}}', en: 'rounds {{rounds}}' },
  itemLoan: { fr: 'ton prêt', en: 'your loan' },
} as const satisfies Record<string, Bilingual>;
