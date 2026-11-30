// The member's financial record as a PDF (D34 extension): the server answers a signed link valid five
// minutes, and the phone opens it in the browser (Linking.openURL; works on web and on phones), whose
// viewer lets the member save or share the file. The link is personal and short-lived, so it is not
// kept beyond the sheet that shows it.
import { Linking } from 'react-native';
import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import type { Lang } from '@njangi/shared';
import { moneyReportLinkSchema, type MoneyReportLink } from '@njangi/shared/contracts/money-report';
import { api } from '@/api/client';
import { isOpenableReportUrl, moneyReportPath } from './moneyReportLogic';

/** Asks for the link in the app's language, then opens it. Returns the link for a re-open. */
export function useMoneyReport(): UseMutationResult<MoneyReportLink, Error, Lang> {
  return useMutation({
    mutationFn: async (lang) => {
      const link = await api.get(moneyReportPath(lang), { schema: moneyReportLinkSchema });
      if (!isOpenableReportUrl(link.url)) throw new Error('Unexpected money report address');
      await Linking.openURL(link.url);
      return link;
    },
  });
}

/** Opens a link already obtained, from a tap (a browser only allows a new tab from one). */
export function openMoneyReport(link: MoneyReportLink): Promise<void> {
  return Linking.openURL(link.url);
}
