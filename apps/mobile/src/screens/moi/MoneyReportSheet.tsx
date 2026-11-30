// "Exporter mon dossier financier (PDF)" (Moi > Privacy, D34 extension): a PDF of my own money only,
// in tables. The server answers a link valid five minutes; the browser opens it, and its viewer lets
// the member save or share the file. Nothing is stored on the phone.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText } from 'lucide-react-native';
import { BottomSheet, Button, Txt, useLang } from '@/ui';
import { useConnectivity } from '@/state/connectivity';
import { openMoneyReport, useMoneyReport } from '@/features/account/useMoneyReport';
import { linkStillValid } from '@/features/account/moneyReportLogic';
import { errorMessage } from '@/features/errors/errorMessage';

export function MoneyReportSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const lang = useLang();
  const online = useConnectivity((s) => s.online);
  const report = useMoneyReport();
  const [openFailed, setOpenFailed] = useState(false);

  const close = () => {
    setOpenFailed(false);
    report.reset();
    onClose();
  };

  const run = () => {
    setOpenFailed(false);
    report.mutate(lang);
  };

  // A tap opens a new tab where an automatic open may have been blocked (web); a link past its five
  // minutes is asked for again.
  const reopen = () => {
    const link = report.data;
    if (!link || !linkStillValid(link, Date.now())) return run();
    setOpenFailed(false);
    openMoneyReport(link).catch(() => setOpenFailed(true));
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={close}
      title={t('privacy.moneyReport.sheetTitle')}
      footer={
        <Button
          fullWidth
          icon={FileText}
          label={t('privacy.moneyReport.action')}
          offline={!online}
          loading={report.isPending}
          onPress={run}
        />
      }
    >
      <Txt>{t('privacy.moneyReport.body')}</Txt>
      <Txt variant="secondary" color="textSecondary">
        {t('privacy.moneyReport.ownOnly')}
      </Txt>
      {report.isPending ? (
        <Txt variant="secondary" accessibilityLiveRegion="polite">
          {t('privacy.moneyReport.preparing')}
        </Txt>
      ) : null}
      {report.isSuccess ? (
        <>
          <Txt variant="secondary" accessibilityLiveRegion="polite">
            {t('privacy.moneyReport.opened')}
          </Txt>
          <Button variant="text" label={t('privacy.moneyReport.reopen')} onPress={reopen} />
        </>
      ) : null}
      {report.error ? (
        <Txt variant="secondary" color="textDanger" accessibilityLiveRegion="assertive">
          {errorMessage(report.error, t, lang)}
        </Txt>
      ) : null}
      {openFailed ? (
        <Txt variant="secondary" color="textDanger" accessibilityLiveRegion="assertive">
          {t('privacy.moneyReport.openFailed')}
        </Txt>
      ) : null}
    </BottomSheet>
  );
}
