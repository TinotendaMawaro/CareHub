import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { Avatar, NobodyYet, VisitCard, VisitRow, WhenPill, say, staffNames } from '@/components/family';
import { Banner, Button, Card, Muted, Screen, TAB_BAR_SPACE, TypeTag, colors } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { familyApi, shiftDate, spanLabel, startOfDay, type FamilyClient, type Visit } from '@/lib/family';
import { localDate } from '@/lib/format';

const PAGE = 12, AHEAD_DAYS = 14;

export default function Timeline() {
  const { client, home } = useFamily();
  if (!home || !client) return <Screen><NobodyYet /></Screen>;
  return <Feed key={client.id} client={client} />;
}

/** What is next at the top, then what has happened, newest first. */
function Feed({ client }: { client: FamilyClient }) {
  const router = useRouter();
  const { org } = useSession();
  const { refresh, version } = useFamily();
  const [ahead, setAhead] = useState<Visit[]>([]);
  const [past, setPast] = useState<Visit[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<'pull' | 'more' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const run = useRef(0);

  const load = useCallback(async () => {
    const mine = ++run.current, tz = org.timezone, today = localDate(new Date(), tz), from = startOfDay(today, tz);
    try {
      const [near, old] = await Promise.all([familyApi.visits(client.id, { from, to: startOfDay(shiftDate(today, AHEAD_DAYS + 1), tz), limit: 200 }), familyApi.visits(client.id, { to: from, limit: PAGE })]);
      if (mine !== run.current) return;
      const now = Date.now(), isAhead = (v: Visit) => v.state === 'now' || (v.state !== 'done' && new Date(v.end_time).getTime() > now);
      const every = [...near, ...old];
      setAhead(every.filter(isAhead).reverse()); setPast(every.filter((v) => !isAhead(v))); setMore(old.length === PAGE); setError(null);
    } catch (e) { if (mine === run.current) { setError(say(e)); setPast((p) => p ?? []); } }
  }, [client.id, org.timezone]);
  useFocusEffect(useCallback(() => { void load(); void refresh(); }, [load, refresh, version])); // eslint-disable-line react-hooks/exhaustive-deps

  async function older() {
    const last = past?.[past.length - 1];
    if (!more || busy || !last) return;
    const mine = run.current;
    setBusy('more');
    try { const got = await familyApi.visits(client.id, { before: last.id, limit: PAGE }); if (mine === run.current) { setPast((p) => [...(p ?? []), ...got.filter((g) => !p?.some((x) => x.id === g.id))]); setMore(got.length === PAGE); } }
    catch (e) { setError(say(e)); setMore(false); }
    setBusy(null);
  }
  const next = ahead.find((v) => v.state !== 'cancelled'), later = ahead.filter((v) => v !== next), shown = all ? later : later.slice(0, 2);
  return (
    <Screen>
      <FlatList
        data={past ?? []} keyExtractor={(v) => v.id} contentContainerStyle={{ padding: 16, paddingBottom: TAB_BAR_SPACE, gap: 14 }}
        refreshControl={<RefreshControl refreshing={busy === 'pull'} onRefresh={() => { setBusy('pull'); void Promise.all([load(), refresh()]).then(() => setBusy(null)); }} tintColor={org.brandColor} />}
        onEndReached={() => void older()} onEndReachedThreshold={0.6}
        renderItem={({ item }) => <VisitCard visit={item} clientId={client.id} canAsk={client.can_request} />}
        ListHeaderComponent={
          <View style={{ gap: 14 }}>
            {error && <Banner text={error} />}
            {past && (next ? (
              <Card>
                <Pressable accessibilityRole="button" onPress={() => router.push(`/family/visit/${next.id}`)} style={{ gap: 10 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}><Text style={{ fontSize: 13, fontWeight: '800', color: colors.muted }}>{next.state === 'now' ? 'With them now' : 'Next visit'}</Text><WhenPill visit={next} /></View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                    <Avatar name={next.staff[0]?.name ?? '?'} photo={next.staff[0]?.photo} size={60} />
                    <View style={{ flex: 1, gap: 2 }}><Text style={{ fontSize: 20, fontWeight: '800', color: colors.text }}>{staffNames(next)}</Text><Text style={{ color: colors.text }}>{spanLabel(next.start_time, next.end_time, org.timezone)}</Text></View>
                  </View>
                  {next.type && <TypeTag name={next.type} colour={next.colour ?? '#64748b'} />}
                </Pressable>
                {shown.map((v) => <VisitRow key={v.id} visit={v} onPress={() => router.push(`/family/visit/${v.id}`)} />)}
                {later.length > 2 && <Pressable accessibilityRole="button" onPress={() => setAll(!all)} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: org.brandColor, fontWeight: '800' }}>{all ? 'Show fewer' : `Show ${later.length - 2} more in the next two weeks`}</Text></Pressable>}
              </Card>
            ) : <Card><Text style={{ fontWeight: '800', color: colors.text }}>No visits in the next two weeks</Text><Muted>Look at the schedule for later dates.</Muted>{client.can_request && <Button title="Ask for a visit" kind="outline" onPress={() => router.push('/family/request')} />}</Card>)}
            {!!past?.length && <Text style={{ fontSize: 18, fontWeight: '800', color: colors.text }}>Earlier visits</Text>}
          </View>
        }
        ListEmptyComponent={past ? <Muted style={{ textAlign: 'center' }}>Finished visits will appear here.</Muted> : <ActivityIndicator color={org.brandColor} style={{ marginTop: 40 }} />}
        ListFooterComponent={busy === 'more' ? <ActivityIndicator color={org.brandColor} /> : undefined}
      />
    </Screen>
  );
}
