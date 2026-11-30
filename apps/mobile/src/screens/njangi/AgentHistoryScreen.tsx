// "Historique de l'assistant" (spec 4.10; D46): the member's own conversations with Njangi in the
// active group, like a chat assistant. Each row is a past conversation (its first words and when it
// was last used); tapping it reopens it in the Njangi tab exactly where it was left, and "+" starts
// a fresh one with a clean context. Only the member sees their conversations.
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { CircleAlert, MessageSquare, Plus } from 'lucide-react-native';
import { formatDateTime } from '@njangi/shared';
import { space } from '@/theme';
import {
  AppHeader,
  Button,
  EmptyState,
  GroupedList,
  ListRow,
  SkeletonRows,
  Txt,
  useLang,
} from '@/ui';
import { useConnectivity } from '@/state/connectivity';
import { useAgentThread } from '@/state/agentThread';
import { useActiveGroup } from '@/features/groups/useGroups';
import { useAgentThreads, useStartThread } from '@/features/agent/useAgent';
import { errorMessage } from '@/features/errors/errorMessage';
import { Screen } from '../shared/Screen';

export function AgentHistoryScreen() {
  const { t } = useTranslation();
  const lang = useLang();
  const router = useRouter();
  const online = useConnectivity((s) => s.online);
  const { group } = useActiveGroup();
  const groupId = group?.groupId ?? null;
  const threads = useAgentThreads(groupId);
  const start = useStartThread();
  const select = useAgentThread((s) => s.select);
  const selected = useAgentThread((s) => (groupId ? s.selected[groupId] : undefined));

  /** Opens a conversation in the Njangi tab. */
  const open = (conversationId: string) => {
    if (!groupId) return;
    select(groupId, conversationId);
    router.navigate('/');
  };

  const list = threads.data ?? [];
  // The conversation on screen in the Njangi tab: the one chosen, else the server's current one.
  const shownId = selected ?? list.find((thread) => thread.current)?.id ?? null;

  return (
    <Screen
      header={
        <AppHeader
          kind="pushed"
          title={t('agentHistory.title')}
          onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        />
      }
    >
      {group ? (
        <Txt color="textSecondary">{t('agent.threads.help', { group: group.name })}</Txt>
      ) : null}
      {group ? (
        <Button
          fullWidth
          icon={Plus}
          label={t('agent.threads.new')}
          loading={start.isPending}
          offline={!online}
          onPress={() => start.mutate(group.groupId, { onSuccess: (thread) => open(thread.id) })}
        />
      ) : null}
      {start.error ? (
        <Txt variant="secondary" color="textDanger" accessibilityLiveRegion="polite">
          {errorMessage(start.error, t, lang)}
        </Txt>
      ) : null}
      {threads.isPending && groupId ? <SkeletonRows rows={5} /> : null}
      {threads.isError ? (
        <EmptyState
          icon={CircleAlert}
          title={t('emptyStates.loadFailed.title')}
          body={errorMessage(threads.error, t, lang)}
          actionLabel={t('common.actions.retry')}
          onAction={() => void threads.refetch()}
        />
      ) : null}
      {threads.isSuccess && !list.length ? (
        <EmptyState
          icon={MessageSquare}
          title={t('agent.threads.history')}
          body={t('agent.threads.empty')}
        />
      ) : null}
      {list.length ? (
        <View style={styles.flush}>
          <GroupedList>
            {list.map((thread) => (
              <ListRow
                key={thread.id}
                titleWeight={thread.id === shownId ? 'strong' : 'regular'}
                title={thread.title ?? t('agent.threads.untitled')}
                subtitle={[
                  formatDateTime(thread.lastMessageAt ?? thread.createdAt, lang),
                  thread.id === shownId ? t('agent.threads.current') : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                chevron
                onPress={() => open(thread.id)}
              />
            ))}
          </GroupedList>
        </View>
      ) : null}
      <View style={styles.spacer} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flush: { marginHorizontal: -space.s4 },
  spacer: { height: space.s4 },
});
