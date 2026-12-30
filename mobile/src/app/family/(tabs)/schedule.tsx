import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, Text } from 'react-native';
import { MonthCalendar, NobodyYet, VisitRow, say } from '@/components/family';
import { Banner, Button, Card, Muted, Screen, TAB_BAR_SPACE, colors } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { addMonth, familyApi, startOfDay, type FamilyClient, type Visit } from '@/lib/family';
import { formatDay, localDate } from '@/lib/format';

export default function Schedule() {
  const { client } = useFamily();
  if (!client) return <Screen><NobodyYet /></Screen>;
  return <Month key={client.id} client={client} />;
}

function Month({ client }: { client: FamilyClient }) {
  const router = useRouter();
  const { org } = useSession();
  const { version } = useFamily();
  const tz = org.timezone, today = localDate(new Date(), tz);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [day, setDay] = useState(today);
  const [data, setData] = useState<{ month: string; visits: Visit[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const load = useCallback(async () => {
    const mine = ++run.current;
    try { const visits = await familyApi.visits(client.id, { from: startOfDay(`${month}-01`, tz), to: startOfDay(`${addMonth(month, 1)}-01`, tz), limit: 400 }); if (mine === run.current) { setData({ month, visits: visits.reverse() }); setError(null); } }
    catch (e) { if (mine === run.current) setError(say(e)); }
  }, [client.id, month, tz]);
  useFocusEffect(useCallback(() => { void load(); }, [load, version])); // eslint-disable-line react-hooks/exhaustive-deps
  const visits = useMemo(() => (data?.month === month ? data.visits : null), [data, month]);
  const dots = useMemo(() => { const d: Record<string, string[]> = {}; visits?.forEach((v) => { if (v.state !== 'cancelled') (d[localDate(v.start_time, tz)] ??= []).push(v.colour ?? org.brandColor); }); return d; }, [visits, tz, org.brandColor]);
  const list = visits?.filter((v) => localDate(v.start_time, tz) === day) ?? [];
  const inMonth = day.startsWith(month);
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: TAB_BAR_SPACE, gap: 14 }}>
        <Card><MonthCalendar month={month} onMonth={setMonth} day={day} onDay={setDay} dots={dots} /></Card>
        {error && <Banner text={error} />}
        <Card>
          {inMonth ? <Text style={{ fontWeight: '800', fontSize: 16, color: colors.text }}>{day === today ? 'Today' : formatDay(`${day}T12:00:00Z`, 'UTC')}</Text> : <Muted>Choose a day.</Muted>}
          {inMonth && (!visits ? <Muted>{error ? 'Not loaded.' : 'Loading...'}</Muted> : list.length === 0 ? <Muted>No visits on this day.</Muted> : list.map((v) => <VisitRow key={v.id} visit={v} onPress={() => router.push(`/family/visit/${v.id}`)} />))}
          {client.can_request && <Button title={inMonth && day >= today ? 'Ask for a visit on this day' : 'Ask for a visit'} kind="outline" onPress={() => router.push({ pathname: '/family/request', params: inMonth && day >= today ? { date: day } : {} })} style={{ marginTop: 6 }} />}
        </Card>
      </ScrollView>
    </Screen>
  );
}
