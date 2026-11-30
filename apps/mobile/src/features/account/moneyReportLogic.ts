// The financial record link (D34 extension): the request path and the checks done before the phone
// hands the address to the browser. No React Native here, so it is tested on its own.
import type { Lang } from '@njangi/shared';
import type { MoneyReportLink } from '@njangi/shared/contracts/money-report';

/** GET path asking for the member's PDF in the app's current language. */
export function moneyReportPath(lang: Lang): string {
  return `/v1/me/money-report?lang=${lang}`;
}

/** Only a web address of the record's file endpoint with its token is ever opened. */
export function isOpenableReportUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.pathname.endsWith('/v1/me/money-report/file') &&
      (parsed.searchParams.get('t') ?? '') !== ''
    );
  } catch {
    return false;
  }
}

/** The link works five minutes; a stored one is reused only while it still has time left. */
export function linkStillValid(link: Pick<MoneyReportLink, 'expiresAt'>, now: number): boolean {
  return Date.parse(link.expiresAt) - now > 10_000;
}
