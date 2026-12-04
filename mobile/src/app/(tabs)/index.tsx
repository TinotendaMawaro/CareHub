import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, RefreshControl, SectionList, Text, View } from 'react-native';
import { Button, Card, Empty, Muted, Pill, Screen, TAB_BAR_SPACE, TypeTag, colors } from '@/components/ui';
import { AdvertCard, loadAdverts, type Advert } from '@/components/advert-card';
import { useSession } from '@/hooks/use-session';
import { formatDay, formatTime, hoursLabel, localDate } from '@/lib/format';
import { REQUEST_STATUS, loadMyRequests, loadRequestOptions, type MyRequest } from '@/lib/requests';
import { parseError, rpc, supabase } from '@/lib/supabase';

export type ShiftRow = {
  id: string; start_time: string; end_time: string; status: string; is_sleepover: boolean; ratio: string;
  approval_status: string; reject_reason: string | null; shift_publish_state: string | null; notes: string | null;
  sites: { name: string } | null;
  // Present once the scheduler upgrade is in the database.
  bonus_amount?: number | null;
  planned_break_minutes?: number | null;
  shift_types?: { name: string; colour: string } | null;
  // this worker's own row (RLS returns only theirs)
  me?: { confirmation: 'pending' | 'confirmed' | null; planned_start: string | null; planned_end: string | null }[];
  shift_workers: { caregiver_id: string; clock_in_time: string | null; clock_out_time: string | null }[];
  shift_clients: { clients: { first_name: string; last_name: string; address: string | null } | null }[];
};

export const SHIFT_SELECT =
  'id,start_time,end_time,status,is_sleepover,ratio,approval_status,reject_reason,shift_publish_state,notes,' +
  'sites(name),shift_workers(caregiver_id,clock_in_time,clock_out_time),shift_clients(clients(first_name,last_name,address))';

/** Newer columns, asked for separately so the app keeps working against an older database. */
export const SHIFT_SELECT_EXTRA = ',bonus_amount,planned_break_minutes,shift_types(name,colour),me:shift_workers(confirmation,planned_start,planned_end)';

export function clientNames(s: ShiftRow): string {
  return s.shift_clients.map((c) => `${c.clients?.first_name ?? ''} ${c.clients?.last_name ?? ''}`.trim()).filter(Boolean).join(', ');
}

function statusPill(s: ShiftRow, mine?: ShiftRow['shift_workers'][number]) {
  if (s.approval_status === 'rejected') return <Pill text="Needs attention" tone="danger" />;
  if (!mine?.clock_in_time && s.me?.[0]?.confirmation === 'pending') return <Pill text="Please confirm" tone="warn" />;
  if (mine?.clock_out_time) return <Pill text="Finished" tone="ok" />;
  if (mine?.clock_in_time) return <Pill text="In progress" tone="brand" />;
  if (s.status === 'Cancelled') return <Pill text="Cancelled" tone="danger" />;
  if (s.status === 'Late') return <Pill text="Start now" tone="warn" />;
  if (s.status === 'No Show') return <Pill text="Missed" tone="danger" />;
  return <Pill text="Scheduled" tone="muted" />;
}

export default function MyShifts() {
  const router = useRouter();
  const { me, org } = useSession();
  const [rows, setRows] = useState<ShiftRow[]>([]);
  const [open, setOpen] = useState<ShiftRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [requests, setRequests] = useState<MyRequest[]>([]);
  const [canAsk, setCanAsk] = useState(false);
  const [adverts, setAdverts] = useState<Advert[]>([]);

  const load = useCallback(async () => {
    const from = new Date(Date.now() - 36 * 3_600_000).toISOString();
    const to = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const query = (cols: string) => supabase
      .from('shifts').select(cols).eq('deleted', false).neq('status', 'Cancelled')
      .gte('end_time', from).lte('start_time', to).order('start_time');
    let { data, error } = await query(SHIFT_SELECT + SHIFT_SELECT_EXTRA);
    if (error) ({ data, error } = await query(SHIFT_SELECT));
    if (error) Alert.alert('Could not load shifts', error.message);
    const all = (data ?? []) as unknown as ShiftRow[];
    setRows(all.filter((s) => s.shift_workers.length > 0));
    setOpen(all.filter((s) => s.shift_workers.length === 0 && s.shift_publish_state === 'offered'));
    const [reqs, opts, ads] = await Promise.all([loadMyRequests(), loadRequestOptions(), loadAdverts()]);
    setAdverts(ads);
    setRequests(reqs);
    setCanAsk(!!opts?.create);
    setLoaded(true);
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => {
    const ch = supabase.channel(`my-shifts-${Math.random()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' }, () => void load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shift_workers' }, () => void load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shift_requests' }, () => void load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shift_offers' }, () => void load())
      .subscribe();
    return () => { void supabase.removeChannel(ch); };
  }, [load]);

  async function accept(s: ShiftRow) {
    try {
      await rpc('accept_offered_shift', { p_shift: s.id });
      await load();
    } catch (e) {
      Alert.alert('Could not take this shift', parseError(e).message);
      await load();
    }
  }

  const today = localDate(new Date(), org.timezone);
  const live = rows.filter((s) => s.shift_workers.some((w) => w.clock_in_time && !w.clock_out_time));
  const pendingIds = new Set(rows.filter((s) => s.me?.[0]?.confirmation === 'pending' && !live.includes(s)).map((s) => s.id));
  const todays = rows.filter((s) => !live.includes(s) && !pendingIds.has(s.id) && localDate(s.start_time, org.timezone) === today);
  const upcoming = rows.filter((s) => !live.includes(s) && !pendingIds.has(s.id) && !todays.includes(s) && s.start_time > new Date().toISOString());
  const recent = rows.filter((s) => !live.includes(s) && !pendingIds.has(s.id) && !todays.includes(s) && !upcoming.includes(s));

  const reply = rows.filter((s) => !live.includes(s) && s.me?.[0]?.confirmation === 'pending' && s.end_time > new Date().toISOString());
  const changeAsked = new Set(requests.filter((r) => r.status === 'pending' && r.shift_id).map((r) => r.shift_id));
  // requests for new shifts (changes show on the shift itself), and recent answers
  const myRequests = requests.filter((r) => (r.kind === 'new' && r.status !== 'approved') || (r.kind === 'edit' && r.status !== 'pending'));
  const sections = [
    { title: 'Needs your reply', data: reply },
    // adverts carry shift_id, not id; the key below handles both
    { title: 'Shifts offered to you', data: adverts as unknown as ShiftRow[], adverts: true },
    { title: 'Your requests', data: myRequests as unknown as ShiftRow[], requests: true },
    { title: 'In progress', data: live }, { title: 'Today', data: todays }, { title: 'Upcoming', data: upcoming },
    { title: 'Unassigned shifts you can take', data: open, open: true }, { title: 'Recent', data: recent },
  ].filter((x) => x.data.length > 0);

  return (
    <Screen>
      <SectionList
        sections={sections}
        keyExtractor={(s) => s.id ?? `ad-${(s as unknown as Advert).shift_id}`}
        contentContainerStyle={{ padding: 16, paddingBottom: TAB_BAR_SPACE, gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={loaded ? <Empty text="No shifts coming up. Pull down to refresh." /> : undefined}
        renderSectionHeader={({ section }) => (
          <Text style={{ fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', marginTop: 10, marginBottom: 6 }}>{section.title}</Text>
        )}
        renderItem={({ item, section }) => {
          if ('adverts' in section) return <AdvertCard ad={item as unknown as Advert} tz={org.timezone} onDone={() => void load()} />;
          if ('requests' in section) return <RequestCard r={item as unknown as MyRequest} tz={org.timezone} onEdit={(r) => router.push({ pathname: '/shift-request', params: { request: r.id } })} />;
          const s = item;
          const mine = s.shift_workers.find((w) => w.caregiver_id === me?.caregiverId);
          return (
            <Card style={{ marginBottom: 10, borderLeftWidth: s.shift_types ? 4 : undefined, borderLeftColor: s.shift_types?.colour }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <Text style={{ flex: 1, fontSize: 16, fontWeight: '700', color: colors.text }}>
                  {formatDay(s.start_time, org.timezone)} {formatTime(s.start_time, org.timezone)}-{formatTime(s.end_time, org.timezone)}
                </Text>
                {'open' in section ? <Pill text="Unassigned" tone="brand" /> : changeAsked.has(s.id) && !mine?.clock_in_time ? <Pill text="Change requested" tone="warn" /> : statusPill(s, mine)}
              </View>
              <Text style={{ color: colors.text }} numberOfLines={2}>{s.shift_clients.length ? clientNames(s) || 'Client' : 'Office shift'}</Text>
              <Muted>
                {s.sites?.name ? `${s.sites.name} | ` : ''}{hoursLabel(s.start_time, s.end_time)}{s.is_sleepover ? ' | Sleepover' : ''}{s.shift_clients.length > 1 ? ` | ${s.shift_clients.length} clients` : ''}
              </Muted>
              {(s.shift_types || Number(s.bonus_amount) > 0) && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                  {s.shift_types && <TypeTag name={s.shift_types.name} colour={s.shift_types.colour} />}
                  {Number(s.bonus_amount) > 0 && <Pill text={`+$${Number(s.bonus_amount).toFixed(0)} bonus`} tone="ok" />}
                </View>
              )}
              {s.me?.[0]?.planned_start && s.me[0].planned_end && (
                <Text style={{ color: colors.text, fontWeight: '600' }}>Your time: {formatTime(s.me[0].planned_start, org.timezone)}-{formatTime(s.me[0].planned_end, org.timezone)}</Text>
              )}
              {s.reject_reason && <Text style={{ color: colors.danger }}>Office: {s.reject_reason}</Text>}
              {'open' in section ? (
                <Button title="Take this shift" onPress={() => accept(s)} style={{ marginTop: 6 }} />
              ) : (
                <Button title={mine?.clock_in_time && !mine.clock_out_time ? 'Open shift' : s.me?.[0]?.confirmation === 'pending' ? 'Confirm or decline' : 'View'} kind={s.me?.[0]?.confirmation === 'pending' && !mine?.clock_in_time ? 'primary' : 'outline'} onPress={() => router.push({ pathname: '/shift/[id]', params: { id: s.id } })} style={{ marginTop: 6 }} />
              )}
            </Card>
          );
        }}
      />
      {canAsk && (
        <Pressable
          onPress={() => router.push('/shift-request')}
          accessibilityRole="button"
          accessibilityLabel="Request a shift"
          style={({ pressed }) => ({
            position: 'absolute', right: 18, bottom: TAB_BAR_SPACE - 10, flexDirection: 'row', alignItems: 'center', gap: 8,
            paddingHorizontal: 18, height: 52, borderRadius: 26, backgroundColor: org.brandColor,
            shadowColor: '#0b1220', shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 6,
            transform: [{ scale: pressed ? 0.97 : 1 }],
          })}
        >
          <Text style={{ color: '#fff', fontSize: 24, fontWeight: '700', marginTop: -2 }}>+</Text>
          <Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>Request a shift</Text>
        </Pressable>
      )}
    </Screen>
  );
}

function RequestCard({ r, tz, onEdit }: { r: MyRequest; tz: string; onEdit: (r: MyRequest) => void }) {
  const st = REQUEST_STATUS[r.status];
  const who = r.clients ? `${r.clients.first_name} ${r.clients.last_name}` : 'Client';
  return (
    <Card style={{ marginBottom: 10, borderLeftWidth: 4, borderLeftColor: r.status === 'pending' ? colors.warn : r.status === 'declined' ? colors.danger : '#cbd5e1' }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text style={{ flex: 1, fontSize: 16, fontWeight: '700', color: colors.text }}>
          {formatDay(r.start_time, tz)} {formatTime(r.start_time, tz)}-{formatTime(r.end_time, tz)}
        </Text>
        <Pill text={st.text} tone={st.tone} />
      </View>
      <Text style={{ color: colors.text }}>{r.kind === 'new' ? 'New shift with ' : 'Change to your shift with '}{who}</Text>
      {r.decision_note && <Muted>Office: {r.decision_note}</Muted>}
      {r.status === 'pending' && r.kind === 'new' && <Button title="View or withdraw" kind="outline" onPress={() => onEdit(r)} style={{ marginTop: 6 }} />}
    </Card>
  );
}
