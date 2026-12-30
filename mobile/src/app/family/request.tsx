import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { Changes, Chip, MonthCalendar, say } from '@/components/family';
import { Banner, Button, Card, Input, Label, Muted, Screen, Toggle, colors } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { draftChanges, familyApi, readTime, shiftDate, spanLabel, type Draft, type FamilyClient, type TeamMember, type Visit } from '@/lib/family';
import { formatDay, formatTime, localDate } from '@/lib/format';
import { parseError } from '@/lib/supabase';

type Kind = 'new' | 'change' | 'cancel' | 'message';
const TITLE: Record<Kind, string> = { new: 'Ask for a visit', change: 'Ask for a change', cancel: 'Ask to cancel', message: 'Write to the office' };

export default function RequestScreen() {
  const p = useLocalSearchParams<{ kind?: Kind; shift?: string; date?: string }>();
  const nav = useNavigation();
  const { client } = useFamily();
  const kind: Kind = p.kind && p.kind in TITLE ? p.kind : 'new';
  const [visit, setVisit] = useState<Visit | null>(null);
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const clientId = client?.id, form = kind === 'new' || kind === 'change';
  useEffect(() => { nav.setOptions({ title: TITLE[kind] }); }, [nav, kind]);
  useEffect(() => {
    if (!clientId) return;
    let alive = true;
    Promise.all([p.shift ? familyApi.visit(clientId, p.shift) : null, form ? familyApi.staff(clientId) : []]).then(([v, t]) => { if (!alive) return; setVisit(v); setTeam(t); if (p.shift && !v) setError('This visit is no longer on the schedule.'); }, (e) => { if (alive) setError(say(e)); });
    return () => { alive = false; };
  }, [clientId, p.shift, form]);
  const ready = !!client && !error && !!team && (!p.shift || !!visit);
  return (
    <Screen>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
          {error && <Banner text={error} />}
          {!ready && !error && <Muted>Loading...</Muted>}
          {ready && (form ? <VisitForm client={client} visit={kind === 'change' ? visit : null} team={team} date={p.date} /> : <NoteForm client={client} visit={visit} kind={kind as 'cancel' | 'message'} />)}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

/** Sends a request, then shows it under Requests. */
function useSend() {
  const router = useRouter();
  const { org } = useSession();
  const { bump } = useFamily();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(body: Record<string, unknown>) {
    setBusy(true); setError(null);
    try {
      await familyApi.request(body);
      bump();
      Alert.alert('Sent', `${org.name} will answer. You can see it under Requests.`);
      if (router.canGoBack()) { router.back(); router.navigate('/family/requests'); } else router.replace('/family/requests');
    } catch (e) { setError(parseError(e).code === 'overlap' ? 'There is already a visit at that time. Choose another time.' : say(e)); }
    setBusy(false);
  }
  return { send, busy, error };
}

function NoteForm({ client, visit, kind }: { client: FamilyClient; visit: Visit | null; kind: 'cancel' | 'message' }) {
  const { org } = useSession();
  const { send, busy, error } = useSend();
  const [note, setNote] = useState('');
  const go = () => void send({ client_id: client.id, kind, shift_id: visit?.id ?? null, note: note.trim() });
  return (
    <Card>
      {visit && <><Muted>Visit</Muted><Text style={{ color: colors.text, fontWeight: '700' }}>{spanLabel(visit.start_time, visit.end_time, org.timezone)}</Text></>}
      {kind === 'cancel' && visit?.repeats && <Muted>This asks to cancel only this visit, not the ones after it.</Muted>}
      <Label>{kind === 'cancel' ? 'Why do you want to cancel?' : 'Your message'}</Label>
      <Input accessibilityLabel={kind === 'cancel' ? 'Why do you want to cancel?' : 'Your message'} value={note} onChangeText={setNote} multiline maxLength={2000} autoFocus />
      {kind === 'message' && <Muted>For anything urgent, call {org.name}.</Muted>}
      {error && <Banner text={error} />}
      <Button title={kind === 'cancel' ? 'Send cancellation request' : 'Send'} kind={kind === 'cancel' ? 'danger' : 'primary'} loading={busy} disabled={!note.trim()}
        onPress={() => (kind === 'message' ? go() : Alert.alert('Ask to cancel this visit?', visit ? `${spanLabel(visit.start_time, visit.end_time, org.timezone)}. The visit goes ahead unless ${org.name} agrees.` : undefined, [{ text: 'Keep the visit', style: 'cancel' }, { text: 'Ask to cancel', style: 'destructive', onPress: go }]))} />
    </Card>
  );
}

function VisitForm({ client, visit, team, date }: { client: FamilyClient; visit: Visit | null; team: TeamMember[]; date?: string }) {
  const { org } = useSession();
  const { home } = useFamily();
  const { send, busy, error } = useSend();
  const tz = org.timezone, today = localDate(new Date(), tz), types = home?.shift_types ?? [];
  const [d, setD] = useState<Draft>(() => visit
    ? { typeId: visit.type_id, staffId: visit.staff[0]?.id ?? null, date: localDate(visit.start_time, tz), start: formatTime(visit.start_time, tz), end: formatTime(visit.end_time, tz), nextDay: localDate(visit.start_time, tz) !== localDate(visit.end_time, tz), address: visit.address ?? '', tasks: visit.tasks.map((t) => ({ label: t.label, mandatory: t.mandatory })) }
    : { typeId: null, staffId: null, date: date && date >= today ? date : shiftDate(today, 1), start: '', end: '', nextDay: false, address: client.address ?? '', tasks: [] });
  const [month, setMonth] = useState(d.date.slice(0, 7));
  const [note, setNote] = useState('');
  const [editAddress, setEditAddress] = useState(false);
  const [review, setReview] = useState(false);
  const set = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setReview(false); };
  // Staff on this visit who have since left the list can still be shown as chosen.
  const people = [...team, ...(visit?.staff.filter((s) => !team.some((t) => t.id === s.id)) ?? [])];
  const a = readTime(d.start), b = readTime(d.end);
  const badTime = (d.start.trim() && !a) || (d.end.trim() && !b), backwards = !!a && !!b && !d.nextDay && b <= a, tooLong = !!a && !!b && d.nextDay && b > a;
  const problem = badTime ? 'Write times like 9:30 or 2pm.' : backwards ? 'The end must be after the start. Turn on "Ends the next day" for an overnight visit.' : tooLong ? 'A visit can be up to 24 hours.' : null;
  const ok = !!a && !!b && !problem;
  const changes = visit ? draftChanges(visit, d, { type: (id) => types.find((t) => t.id === id)?.name ?? null, staff: (id) => people.find((x) => x.id === id)?.name ?? null }, tz) : [];
  const go = () => {
    const tasks = d.tasks.filter((t) => t.label.trim()), moved = !visit || changes.some((c) => c.field === 'Staff');
    void send({ client_id: client.id, kind: visit ? 'change' : 'new', shift_id: visit?.id ?? null, shift_type_id: d.typeId, caregiver_id: moved ? d.staffId : null, date: d.date, start: a, end: b, next_day: d.nextDay, address: d.address.trim() || null, note: note.trim() || null, ...(visit?.shared ? {} : { tasks }) });
  };
  const time = (k: 'start' | 'end', label: string, hint: string) => <View style={{ flex: 1 }}><Label>{label}</Label><Input accessibilityLabel={label} value={d[k]} onChangeText={(t) => set({ [k]: t })} onBlur={() => { const t = readTime(d[k]); if (t) setD((x) => ({ ...x, [k]: t })); }} placeholder={hint} maxLength={8} autoCapitalize="none" /></View>;
  if (review) return (
    <Card>
      <Text style={{ fontSize: 18, fontWeight: '800', color: colors.text }}>{visit ? 'Send these changes?' : 'Send this request?'}</Text>
      {visit ? <Changes list={changes} /> : <Changes list={[{ field: 'When', from: null, to: `${formatDay(`${d.date}T12:00:00Z`, 'UTC')}, ${a} to ${b}${d.nextDay ? ' the next day' : ''}` }, { field: 'Type', from: null, to: types.find((t) => t.id === d.typeId)?.name ?? 'Any' }, { field: 'Staff', from: null, to: people.find((x) => x.id === d.staffId)?.name ?? 'Anyone' }, { field: 'Address', from: null, to: d.address.trim() || 'Not given' }, ...(d.tasks.some((t) => t.label.trim()) ? [{ field: 'Tasks', from: null, to: d.tasks.filter((t) => t.label.trim()).map((t) => t.label.trim() + (t.mandatory ? ' (required)' : '')).join(', ') }] : [])]} />}
      {note.trim() ? <><Muted>Note</Muted><Text style={{ color: colors.text }}>{note.trim()}</Text></> : null}
      {visit?.repeats && <Muted>Only this visit would change, not the ones after it.</Muted>}
      <Muted>Nothing changes until {org.name} agrees.</Muted>
      {error && <Banner text={error} />}
      <Button title="Send" onPress={go} loading={busy} /><Button title="Go back" kind="outline" onPress={() => setReview(false)} disabled={busy} />
    </Card>
  );
  return (
    <>
      <Card>
        <Label>Day</Label>
        <MonthCalendar month={month} onMonth={setMonth} day={d.date} onDay={(x) => set({ date: x })} min={today} />
        <View style={{ flexDirection: 'row', gap: 12 }}>{time('start', 'Start', '9:30')}{time('end', 'End', '14:00')}</View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}><Text style={{ flex: 1, color: colors.text }}>Ends the next day</Text><Toggle label="Ends the next day" value={d.nextDay} onChange={(nextDay) => set({ nextDay })} /></View>
        {problem && <Banner text={problem} />}
      </Card>
      {types.length > 0 && <Card><Label>Type of visit</Label><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{!visit?.type_id && <Chip label="Not sure" on={!d.typeId} onPress={() => set({ typeId: null })} />}{types.map((t) => <Chip key={t.id} label={t.name} colour={t.colour} on={d.typeId === t.id} onPress={() => set({ typeId: t.id })} />)}</View></Card>}
      {people.length > 0 && <Card><Label>Who would you like?</Label><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{!visit?.staff.length && <Chip label="Anyone" on={!d.staffId} onPress={() => set({ staffId: null })} />}{people.map((x) => <Chip key={x.id} label={x.name} on={d.staffId === x.id} onPress={() => set({ staffId: x.id })} />)}</View><Muted>{org.name} will check who is free.</Muted></Card>}
      <Card>
        <Label>Address</Label>
        {editAddress || !d.address ? <Input accessibilityLabel="Address" value={d.address} onChangeText={(address) => { setEditAddress(true); set({ address }); }} maxLength={300} /> : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}><Text style={{ flex: 1, color: colors.text }}>{d.address}</Text><Pressable accessibilityRole="button" onPress={() => setEditAddress(true)} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: org.brandColor, fontWeight: '800' }}>Change</Text></Pressable></View>}
      </Card>
      {!visit?.shared && <Card>
        <Label>Tasks</Label>
        {d.tasks.map((t, i) => (
          <View key={i} style={{ gap: 6, paddingBottom: 8 }}>
            <View style={{ flexDirection: 'row', gap: 8 }}><View style={{ flex: 1 }}><Input accessibilityLabel={`Task ${i + 1}`} value={t.label} onChangeText={(label) => set({ tasks: d.tasks.map((x, j) => (j === i ? { ...x, label } : x)) })} maxLength={200} placeholder="For example: help with lunch" /></View>
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove task ${i + 1}`} onPress={() => set({ tasks: d.tasks.filter((_, j) => j !== i) })} style={{ width: 44, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 20, color: colors.muted }}>✕</Text></Pressable></View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}><Toggle label={`Task ${i + 1} is required`} value={t.mandatory} onChange={(mandatory) => set({ tasks: d.tasks.map((x, j) => (j === i ? { ...x, mandatory } : x)) })} /><Muted>Must be done before the visit ends</Muted></View>
          </View>))}
        {d.tasks.length < 20 && <Button title="Add a task" kind="outline" onPress={() => set({ tasks: [...d.tasks, { label: '', mandatory: false }] })} />}
      </Card>}
      <Card><Label>Anything else? (optional)</Label><Input accessibilityLabel="Anything else?" value={note} onChangeText={setNote} multiline maxLength={2000} /></Card>
      {error && <Banner text={error} />}
      {visit && ok && changes.length === 0 && <Muted>Nothing is different yet.</Muted>}
      <Button title="Review" onPress={() => setReview(true)} disabled={!ok || (!!visit && changes.length === 0)} />
    </>
  );
}
