import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Button, Card, Empty, Icon, Muted, Pill, Screen, SectionHeader, TAB_BAR_SPACE, TypeTag, accents, colors, readableOn, shade, type IconName } from '@/components/ui';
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

/** What this worker may do with an open shift. Missing on an older database, where every open shift is simply first come, first served. */
type OpenInfo = { shift_id: string; needs_approval: boolean; filled: boolean; my_state: 'applied' | 'waitlisted' | null; missing: string[] | null };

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
  const [info, setInfo] = useState<Map<string, OpenInfo> | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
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
    const [first, mayTake] = await Promise.all([query(SHIFT_SELECT + SHIFT_SELECT_EXTRA), supabase.rpc('open_shifts_for_me')]);
    let { data, error } = first;
    if (error) ({ data, error } = await query(SHIFT_SELECT));
    if (error) Alert.alert('Could not load shifts', error.message);
    const all = (data ?? []) as unknown as ShiftRow[];
    setRows(all.filter((s) => s.shift_workers.length > 0));
    const rules = mayTake.error ? null : new Map(((mayTake.data ?? []) as OpenInfo[]).map((o) => [o.shift_id, o]));
    setInfo(rules);
    setOpen(all.filter((s) => s.shift_workers.length === 0 && (rules ? rules.has(s.id) : s.shift_publish_state === 'offered')));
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

  async function act(s: ShiftRow, fn: string, failed: string) {
    setBusyId(s.id);
    try {
      await rpc(fn, { p_shift: s.id });
    } catch (e) {
      Alert.alert(failed, parseError(e).message);
    }
    await load();
    setBusyId(null);
  }
  const openButton = (s: ShiftRow) => {
    const o = info?.get(s.id);
    if (o?.my_state) return <Button title={o.my_state === 'waitlisted' ? 'Leave the waitlist' : 'Withdraw'} kind="outline" loading={busyId === s.id} onPress={() => act(s, 'withdraw_application', 'Could not withdraw')} style={{ marginTop: 6 }} />;
    return <Button title={o?.filled ? 'Join the waitlist' : o?.needs_approval ? 'Ask for this shift' : 'Take this shift'} loading={busyId === s.id} onPress={() => act(s, o ? 'apply_for_shift' : 'accept_offered_shift', 'Could not take this shift')} style={{ marginTop: 6 }} />;
  };
  const openPill = (s: ShiftRow) => {
    const o = info?.get(s.id);
    if (o?.my_state) return <Pill text={o.my_state === 'waitlisted' ? 'On the waitlist' : 'Waiting for the office'} tone="warn" />;
    return o?.filled ? <Pill text="Taken" tone="muted" /> : <Pill text="Open" tone="brand" />;
  };

  const today = localDate(new Date(), org.timezone);
  const nowIso = new Date().toISOString();
  const bySoonest = (a: ShiftRow, b: ShiftRow) => a.start_time.localeCompare(b.start_time);
  const byLatest = (a: ShiftRow, b: ShiftRow) => b.start_time.localeCompare(a.start_time);
  const live = rows.filter((s) => s.shift_workers.some((w) => w.clock_in_time && !w.clock_out_time));
  const pendingIds = new Set(rows.filter((s) => s.me?.[0]?.confirmation === 'pending' && !live.includes(s)).map((s) => s.id));
  const todaysAll = rows.filter((s) => !live.includes(s) && !pendingIds.has(s.id) && localDate(s.start_time, org.timezone) === today);
  const todays = [...todaysAll.filter((s) => s.end_time > nowIso).sort(bySoonest), ...todaysAll.filter((s) => s.end_time <= nowIso).sort(byLatest)];
  const upcoming = rows.filter((s) => !live.includes(s) && !pendingIds.has(s.id) && !todays.includes(s) && s.start_time > nowIso).sort(bySoonest);
  // most recent first
  const recent = rows.filter((s) => !live.includes(s) && !pendingIds.has(s.id) && !todays.includes(s) && !upcoming.includes(s)).sort(byLatest);
  const next = live[0] ?? todays.find((s) => s.end_time > nowIso) ?? upcoming[0] ?? null;

  const reply = rows.filter((s) => !live.includes(s) && s.me?.[0]?.confirmation === 'pending' && s.end_time > new Date().toISOString());
  const changeAsked = new Set(requests.filter((r) => r.status === 'pending' && r.shift_id).map((r) => r.shift_id));
  // requests for new shifts (changes show on the shift itself), and recent answers
  const myRequests = requests.filter((r) => (r.kind === 'new' && r.status !== 'approved') || (r.kind === 'edit' && r.status !== 'pending'));
  type Sec = { title: string; data: ShiftRow[]; icon: IconName; tint: string; adverts?: true; requests?: true; open?: true };
  const sections = ([
    { title: 'In progress', data: live, icon: 'radio-button-on', tint: accents.emerald },
    { title: 'Needs your reply', data: reply, icon: 'hand-left', tint: accents.amber },
    { title: 'Today', data: todays, icon: 'sunny', tint: org.brandColor },
    { title: 'Upcoming', data: upcoming, icon: 'calendar', tint: accents.indigo },
    // adverts carry shift_id, not id; the key below handles both
    { title: 'Shifts offered to you', data: adverts as unknown as ShiftRow[], adverts: true, icon: 'megaphone', tint: accents.pink },
    { title: 'Your requests', data: myRequests as unknown as ShiftRow[], requests: true, icon: 'paper-plane', tint: accents.sky },
    { title: 'Unassigned shifts you can take', data: open, open: true, icon: 'add-circle', tint: accents.teal },
    { title: 'Recent', data: recent, icon: 'time', tint: accents.violet },
  ] as Sec[]).filter((x) => x.data.length > 0);

  return (
    <Screen>
      <SectionList
        sections={sections}
        keyExtractor={(s) => s.id ?? `ad-${(s as unknown as Advert).shift_id}`}
        contentContainerStyle={{ padding: 16, paddingBottom: TAB_BAR_SPACE, gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={loaded ? <Empty text="No shifts coming up. Pull down to refresh." /> : undefined}
        stickySectionHeadersEnabled={false}
        ListHeaderComponent={<Hero name={me?.name} next={next} tz={org.timezone} brand={org.brandColor} counts={{ today: todays.length + live.length, upcoming: upcoming.length, reply: reply.length }} onOpen={(id) => router.push({ pathname: '/shift/[id]', params: { id } })} />}
        renderSectionHeader={({ section }) => <SectionHeader title={section.title} icon={section.icon} tint={section.tint} count={section.data.length} />}
        renderItem={({ item, section }) => {
          if ('adverts' in section) return <AdvertCard ad={item as unknown as Advert} tz={org.timezone} onDone={() => void load()} />;
          if ('requests' in section) return <RequestCard r={item as unknown as MyRequest} tz={org.timezone} onEdit={(r) => router.push({ pathname: '/shift-request', params: { request: r.id } })} />;
          const s = item;
          const mine = s.shift_workers.find((w) => w.caregiver_id === me?.caregiverId);
          return (
            <Card style={{ marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <DateTile iso={s.start_time} tz={org.timezone} colour={s.shift_types?.colour ?? section.tint} />
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <Text style={{ flex: 1, fontSize: 18, fontWeight: '800', color: colors.text, letterSpacing: -0.3 }}>
                      {formatTime(s.start_time, org.timezone)} – {formatTime(s.end_time, org.timezone)}
                    </Text>
                    {'open' in section ? openPill(s) : changeAsked.has(s.id) && !mine?.clock_in_time ? <Pill text="Change requested" tone="warn" /> : statusPill(s, mine)}
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Icon name={s.shift_clients.length ? 'person' : 'business'} size={14} color={section.tint} />
                    <Text style={{ flex: 1, color: colors.text, fontWeight: '600' }} numberOfLines={2}>{s.shift_clients.length ? clientNames(s) || 'Client' : 'Office shift'}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 2 }}>
                    {s.sites?.name ? <Meta icon="location-outline" text={s.sites.name} /> : null}
                    <Meta icon="hourglass-outline" text={hoursLabel(s.start_time, s.end_time)} />
                    {s.is_sleepover && <Meta icon="moon-outline" text="Sleepover" />}
                    {s.shift_clients.length > 1 && <Meta icon="people-outline" text={`${s.shift_clients.length} clients`} />}
                  </View>
                </View>
              </View>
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
                <>
                  {!!info?.get(s.id)?.missing?.length && <Muted>You do not have: {info.get(s.id)!.missing!.join(', ')}</Muted>}
                  {openButton(s)}
                </>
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
            paddingHorizontal: 18, height: 54, borderRadius: 27, backgroundColor: org.brandColor, overflow: 'hidden',
            shadowColor: org.brandColor, shadowOpacity: 0.5, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 8,
            transform: [{ scale: pressed ? 0.97 : 1 }],
          })}
        >
          <LinearGradient colors={[org.brandColor, accents.violet]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
          <Icon name="add-circle" size={22} color="#fff" />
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

const dayParts = (iso: string, tz: string) => {
  const p = new Intl.DateTimeFormat('en-AU', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return { wd: g('weekday'), d: g('day'), m: g('month') };
};

/** Day-of-month tile in a glossy gradient of the shift type's (or section's) colour. */
function DateTile({ iso, tz, colour }: { iso: string; tz: string; colour: string }) {
  const { wd, d, m } = dayParts(iso, tz);
  const fg = readableOn(colour);
  return (
    <View style={{ shadowColor: colour, shadowOpacity: 0.45, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 4, borderRadius: 16 }}>
      <LinearGradient colors={[colour, shade(colour, 0.7)]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
        style={{ width: 58, paddingVertical: 8, borderRadius: 16, alignItems: 'center', overflow: 'hidden' }}>
        <LinearGradient colors={['rgba(255,255,255,0.45)', 'rgba(255,255,255,0)']} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 30 }} />
        <Text style={{ color: fg, fontSize: 11, fontWeight: '800', textTransform: 'uppercase', opacity: 0.9 }}>{wd}</Text>
        <Text style={{ color: fg, fontSize: 24, fontWeight: '900', lineHeight: 28 }}>{d}</Text>
        <Text style={{ color: fg, fontSize: 11, fontWeight: '700', opacity: 0.9 }}>{m}</Text>
      </LinearGradient>
    </View>
  );
}

function Meta({ icon, text }: { icon: IconName; text: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Icon name={icon} size={13} color={colors.muted} />
      <Muted>{text}</Muted>
    </View>
  );
}

function greeting(tz: string) {
  const h = Number(new Intl.DateTimeFormat('en-AU', { timeZone: tz, hour: 'numeric', hour12: false }).format(new Date())) % 24;
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** Greeting, the next shift at a glance, and today's numbers. */
function Hero({ name, next, tz, brand, counts, onOpen }: {
  name?: string; next: ShiftRow | null; tz: string; brand: string; counts: { today: number; upcoming: number; reply: number }; onOpen: (id: string) => void;
}) {
  const first = name?.split(' ')[0];
  const live = !!next?.shift_workers.some((w) => w.clock_in_time && !w.clock_out_time);
  return (
    <View style={{ marginBottom: 4 }}>
      <View style={{ shadowColor: brand, shadowOpacity: 0.4, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 8, borderRadius: 26 }}>
        <LinearGradient colors={[brand, accents.violet, accents.pink]} locations={[0, 0.6, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
          style={{ borderRadius: 26, padding: 18, overflow: 'hidden', gap: 12 }}>
          <View style={{ position: 'absolute', top: -40, right: -30, width: 150, height: 150, borderRadius: 75, backgroundColor: 'rgba(255,255,255,0.14)' }} />
          <View style={{ position: 'absolute', bottom: -50, left: 60, width: 120, height: 120, borderRadius: 60, backgroundColor: 'rgba(255,255,255,0.08)' }} />
          <LinearGradient colors={['rgba(255,255,255,0.28)', 'rgba(255,255,255,0)']} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 60 }} />
          <View>
            <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 14, fontWeight: '600' }}>{greeting(tz)}{first ? ',' : ''}</Text>
            {first && <Text style={{ color: '#fff', fontSize: 26, fontWeight: '900', letterSpacing: -0.5 }}>{first}</Text>}
          </View>
          {next ? (
            <Pressable onPress={() => onOpen(next.id)} accessibilityRole="button" accessibilityLabel="Open your next shift"
              style={({ pressed }) => ({ backgroundColor: 'rgba(255,255,255,0.2)', borderColor: 'rgba(255,255,255,0.35)', borderWidth: 1, borderRadius: 18, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: pressed ? 0.85 : 1 })}>
              <Icon name={live ? 'pulse' : 'navigate'} size={18} bubble={['rgba(255,255,255,0.4)', 'rgba(255,255,255,0.15)']} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 }}>{live ? 'On shift now' : 'Next shift'}</Text>
                <Text style={{ color: '#fff', fontSize: 16, fontWeight: '800' }}>{formatDay(next.start_time, tz)}, {formatTime(next.start_time, tz)} – {formatTime(next.end_time, tz)}</Text>
                <Text style={{ color: 'rgba(255,255,255,0.9)' }} numberOfLines={1}>{next.shift_clients.length ? clientNames(next) || 'Client' : 'Office shift'}</Text>
              </View>
              <Icon name="chevron-forward" size={20} color="#fff" />
            </Pressable>
          ) : (
            <Text style={{ color: 'rgba(255,255,255,0.9)' }}>Nothing booked right now. Enjoy the break.</Text>
          )}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {[
              { k: 'Today', v: counts.today, i: 'sunny-outline' as IconName },
              { k: 'Upcoming', v: counts.upcoming, i: 'calendar-outline' as IconName },
              { k: 'To reply', v: counts.reply, i: 'hand-left-outline' as IconName },
            ].map((x) => (
              <View key={x.k} style={{ flex: 1, backgroundColor: 'rgba(255,255,255,0.16)', borderRadius: 14, paddingVertical: 8, paddingHorizontal: 10 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Icon name={x.i} size={12} color="rgba(255,255,255,0.85)" />
                  <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 11, fontWeight: '700' }}>{x.k}</Text>
                </View>
                <Text style={{ color: '#fff', fontSize: 20, fontWeight: '900' }}>{x.v}</Text>
              </View>
            ))}
          </View>
        </LinearGradient>
      </View>
    </View>
  );
}
