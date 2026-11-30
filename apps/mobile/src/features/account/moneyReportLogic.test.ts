import { describe, expect, it } from 'vitest';
import { moneyReportLinkSchema } from '@njangi/shared/contracts/money-report';
import { isOpenableReportUrl, linkStillValid, moneyReportPath } from './moneyReportLogic';

const URL_OK =
  'https://njangitrust-api.vercel.app/v1/me/money-report/file?t=11111111-1111-4111-8111-111111111111.1788000000.fr.' +
  'a'.repeat(64);

describe('financial record link', () => {
  it('asks for the app’s language', () => {
    expect(moneyReportPath('fr')).toBe('/v1/me/money-report?lang=fr');
    expect(moneyReportPath('en')).toBe('/v1/me/money-report?lang=en');
  });

  it('parses the server’s answer strictly', () => {
    const link = {
      url: URL_OK,
      expiresAt: '2026-11-30T10:05:00.000Z',
      filename: 'njangi-dossier-financier-2026-11-30.pdf',
    };
    expect(moneyReportLinkSchema.parse(link)).toEqual(link);
    expect(() => moneyReportLinkSchema.parse({ ...link, extra: 1 })).toThrow();
    expect(() => moneyReportLinkSchema.parse({ ...link, filename: '../x.pdf' })).toThrow();
  });

  it('opens only the record’s file address with a token', () => {
    expect(isOpenableReportUrl(URL_OK)).toBe(true);
    expect(isOpenableReportUrl('http://192.168.1.5:4000/v1/me/money-report/file?t=abc')).toBe(true);
    expect(isOpenableReportUrl('https://example.com/other?t=abc')).toBe(false);
    expect(isOpenableReportUrl('https://x.test/v1/me/money-report/file')).toBe(false);
    expect(isOpenableReportUrl('javascript:alert(1)')).toBe(false);
    expect(isOpenableReportUrl('not a url')).toBe(false);
  });

  it('reuses a stored link only while it has time left', () => {
    const link = { expiresAt: '2026-11-30T10:05:00.000Z' };
    const at = (iso: string) => Date.parse(iso);
    expect(linkStillValid(link, at('2026-11-30T10:00:00.000Z'))).toBe(true);
    expect(linkStillValid(link, at('2026-11-30T10:04:55.000Z'))).toBe(false);
    expect(linkStillValid(link, at('2026-11-30T10:06:00.000Z'))).toBe(false);
  });
});
