// The privacy part of Moi (S-35; spec 1.4, Part 7): what other members see of me, what happens to what
// members send (messages and files are deleted after three months, D33), and my financial record:
// "Exporter mon dossier financier (PDF)", my money only in tables (MoneyReportSheet). D46: the owner
// removed the button for the complete JSON file; the server endpoint stays for a formal request.
// Account deletion keeps its own button at the end of the screen.
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { FileText } from 'lucide-react-native';
import { space } from '@/theme';
import { Button, SectionHeader, Txt } from '@/ui';
import { MoneyReportSheet } from './MoneyReportSheet';

export function PrivacySection() {
  const { t } = useTranslation();
  const [reportOpen, setReportOpen] = useState(false);

  return (
    <>
      <SectionHeader title={t('moi.privacy')} />
      <View style={styles.notes}>
        <Txt variant="secondary" color="textSecondary">
          {t('privacy.whatOthersSeeBody')}
        </Txt>
        <Txt variant="secondary" color="textSecondary">
          {t('privacy.retention')}
        </Txt>
      </View>
      <Button
        variant="secondary"
        fullWidth
        icon={FileText}
        label={t('privacy.moneyReport.title')}
        accessibilityHint={t('privacy.moneyReport.hint')}
        onPress={() => setReportOpen(true)}
      />
      <MoneyReportSheet visible={reportOpen} onClose={() => setReportOpen(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  notes: { gap: space.s3, paddingHorizontal: space.s4 },
});
