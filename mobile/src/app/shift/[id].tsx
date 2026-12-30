import Ionicons from '@expo/vector-icons/Ionicons';
import * as Location from 'expo-location';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { Banner, Button, Card, H1, Input, Label, Muted, Pill, Screen, TypeTag, colors } from '@/components/ui';
import { DocRow } from '@/components/documents';
import { ReadAndSignCard, fetchToSign, type ToSign } from '@/components/read-and-sign';
import { CarePlanCard, FacilityFormsCard, InfoItem, NeedToKnowModal, fetchCare, infoSection, requiredLeft, type CarePlan, type InfoEntry, type SiteForm } from '@/components/shift-care';
import { ShareWithFamily } from '@/components/share-with-family';
import { AwakeCard, ConfirmCard, HandBackCard, InstructionsCard, PartsCard, SignOffCard, TripsCard, type Attachment } from '@/components/shift-extras';
import { useSession } from '@/hooks/use-session';
import { DOC_SELECT, type Doc } from '@/lib/documents';
import { formatDay, formatTime, hoursLabel, localDate } from '@/lib/format';
import { loadRequestOptions } from '@/lib/requests';
import { parseError, rpc, supabase } from '@/lib/supabase';

type Client = { id: string; first_name: string; last_name: string; address: string | null; allergies: string[]; care_plan: string | null; emergency_contact: string | null; phone: string | null };
type Shift = {
  id: string; start_time: string; end_time: string; status: string; is_sleepover: boolean; ratio: string; notes: string | null;
  approval_status: string; reject_reason: string | null; approved_at: string | null; geofence_required: boolean | null;
  sites: { name: string; address: string | null } | null;
  shift_clients: { clients: Client | null }[];
  shift_workers: { caregiver_id: string; clock_in_time: string | null; clock_out_time: string | null; hours_worked: number | null }[];
  cancel_reason?: string | null;
  // Present once the scheduler upgrade is in the database.
  bonus_amount?: number | null;
  planned_break_minutes?: number | null;
  break_paid?: boolean | null;
  address?: string | null;
  dropoff_address?: string | null;
  cancelled_by?: 'client' | 'provider' | null;
  shift_types?: { name: string; colour: string } | null;
  shift_tasks?: Task[];
  require_client_signature?: boolean;
  require_worker_signature?: boolean;
  allow_handback?: boolean;
  kind?: 'client' | 'office';
  shift_attachments?: Attachment[];
  // this worker's own row: RLS only returns their own
  me?: { caregiver_id: string; confirmation: 'pending' | 'confirmed' | null; planned_start: string | null; planned_end: string | null }[];
};
type Place = { site_id: string | null; use_site_address: boolean; sites: { parent_id: string | null } | null };
type Task = { id: string; label: string; mandatory: boolean; done_at: string | null; sort: number };
type Note = { id: string; client_id: string; note: string; category: string; follow_up: boolean; timestamp: string };

const CATEGORIES = ['general', 'medication', 'mood', 'meal', 'activity', 'health', 'handover'] as const;

async function currentPosition(): Promise<{ lat: number; lng: number; accuracy: number | null } | null> {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return null;
    const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    return { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy ?? null };
  } catch {
    return null;
  }
}

const BASE = 'id,start_time,end_time,status,is_sleepover,ratio,notes,approval_status,reject_reason,approved_at,geofence_required,cancel_reason,sites(name,address),shift_clients(clients(id,first_name,last_name,address,allergies,care_plan,emergency_contact,phone)),shift_workers(caregiver_id,clock_in_time,clock_out_time,hours_worked)';
const EXTRA = ',bonus_amount,planned_break_minutes,break_paid,address,dropoff_address,cancelled_by,shift_types(name,colour),shift_tasks(id,label,mandatory,done_at,sort),' +
  'require_client_signature,require_worker_signature,shift_attachments(id,name,path,mime,size_bytes),me:shift_workers(caregiver_id,confirmation,planned_start,planned_end),allow_handback';

/** Asks for the newer columns first and falls back, so the app keeps working against an older database. */
async function fetchShiftRow(id: string) {
  const newest = await supabase.from('shifts').select(BASE + EXTRA + ',kind').eq('id', id).maybeSingle();
  if (!newest.error) return newest;
  const full = await supabase.from('shifts').select(BASE + EXTRA).eq('id', id).maybeSingle();
  return full.error ? supabase.from('shifts').select(BASE).eq('id', id).maybeSingle() : full;
}

const mapsUrl = (address: string) => `https://maps.google.com/?q=${encodeURIComponent(address)}`;

const fetchShift = (id: string, caregiverId: string) =>
  Promise.all([
    fetchShiftRow(id),
    supabase.from('shift_team').select('caregiver_id,name,role').eq('shift_id', id),
    supabase.from('shift_notes').select('id,client_id,note,category,follow_up,timestamp').eq('shift_id', id).eq('caregiver_id', caregiverId).order('timestamp', { ascending: false }),
    // Row level security limits this to participants this worker supports.
    supabase.from('documents').select(DOC_SELECT).not('client_id', 'is', null).order('category'),
    // Separate from the shift query so an older database without these simply shows nothing.
    supabase.from('client_info').select('client_id,body,updated_at,client_info_headings(label,section,sort)').neq('body', ''),
    supabase.from('clients').select('id,general_info').not('general_info', 'is', null),
    fetchToSign(id),
    fetchCare(id),
    supabase.from('shifts').select('site_id,use_site_address,sites(parent_id)').eq('id', id).maybeSingle(),
    supabase.from('documents').select(`${DOC_SELECT},site_id`).not('site_id', 'is', null).order('title'),
  ]);

export default function ShiftScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { me, org } = useSession();
  const [shift, setShift] = useState<Shift | null>(null);
  const [team, setTeam] = useState<{ caregiver_id: string; name: string; role: string }[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [info, setInfo] = useState<InfoEntry[]>([]);
  const [general, setGeneral] = useState<Record<string, string>>({});
  const [care, setCare] = useState<{ plans: CarePlan[]; forms: SiteForm[] }>({ plans: [], forms: [] });
  const [place, setPlace] = useState<Place | null>(null);
  const [siteDocs, setSiteDocs] = useState<Doc[]>([]);
  const [reading, setReading] = useState(false);
  const [toSign, setToSign] = useState<ToSign[]>([]);
  const [signing, setSigning] = useState<ToSign | null>(null);
  const [busy, setBusy] = useState<'start' | 'end' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [brk, setBrk] = useState('0');
  const [brkTouched, setBrkTouched] = useState(false);
  const [taskBusy, setTaskBusy] = useState<string | null>(null);
  const [sigMissing, setSigMissing] = useState(0);
  // the worker's own open change request for this shift, and whether they may ask for changes
  const [change, setChange] = useState<{ id: string; start_time: string; end_time: string } | null>(null);
  const [canChange, setCanChange] = useState(false);
  // staff may send the hours they actually worked on a finished shift
  const [canFix, setCanFix] = useState(false);
  const [focusedAt, setFocusedAt] = useState(0);

  const caregiverId = me?.caregiverId ?? '';
  const apply = useCallback(([s, t, n, d, i, g, sign, records, where, atSite]: Awaited<ReturnType<typeof fetchShift>>) => {
    setShift(s.data as unknown as Shift | null);
    setTeam((t.data ?? []) as typeof team);
    setNotes((n.data ?? []) as Note[]);
    setDocs((d.data ?? []) as Doc[]);
    setInfo(((i.data ?? []) as unknown as InfoEntry[]).filter((e) => e.client_info_headings));
    setGeneral(Object.fromEntries((g.data ?? []).map((r) => [r.id, r.general_info as string])));
    setToSign(sign);
    setCare(records);
    const p = where.data as unknown as Place | null;
    setPlace(p);
    // Staff can open documents for every facility they are rostered at. Show only this one's.
    setSiteDocs(((atSite.data ?? []) as unknown as (Doc & { site_id: string })[]).filter((x) => p?.site_id && [p.site_id, p.sites?.parent_id].includes(x.site_id)));
  }, []);
  const load = useCallback(async () => apply(await fetchShift(id, caregiverId)), [id, caregiverId, apply]);

  useEffect(() => {
    let alive = true;
    void fetchShift(id, caregiverId).then((r) => { if (alive) apply(r); });
    return () => { alive = false; };
  }, [id, caregiverId, apply]);

  // Re-read on focus: coming back from the request screen shows the request straight away.
  useFocusEffect(useCallback(() => {
    let alive = true;
    void Promise.all([
      supabase.from('shift_requests').select('id,start_time,end_time').eq('shift_id', id).eq('status', 'pending').maybeSingle(),
      loadRequestOptions(),
    ]).then(([r, o]) => {
      if (!alive) return;
      setChange(r.error ? null : (r.data as typeof change));
      setCanChange(!!o?.edits);
      setCanFix(!!o?.edits && (o?.past_days ?? 0) > 0);
      setFocusedAt(Date.now());
    });
    return () => { alive = false; };
  }, [id]));

  // The planned unpaid break is filled in until the worker types their own.
  const plannedUnpaid = shift && !shift.break_paid ? Number(shift.planned_break_minutes ?? 0) : 0;
  const breakValue = !brkTouched && plannedUnpaid > 0 ? String(plannedUnpaid) : brk;

  const mine = shift?.shift_workers.find((w) => w.caregiver_id === me?.caregiverId);
  const locked = !!shift?.approved_at;
  const clients = (shift?.shift_clients ?? []).map((c) => c.clients).filter((c): c is Client => !!c);

  const briefs = clients.map((c) => ({ id: c.id, name: `${c.first_name} ${c.last_name}`, allergies: c.allergies, need: infoSection(info.filter((e) => e.client_id === c.id), 'need_to_know'), general: general[c.id] }));

  /** When the office asks for it, staff read the need-to-know first. Skipped when there is nothing to read. */
  function begin() {
    if (org.clockInNeedToKnow && briefs.some((b) => b.allergies.length || b.need.length || b.general)) { setError(null); setReading(true); }
    else void start();
  }

  async function start(read = false) {
    setError(null);
    setBusy('start');
    try {
      if (read) await rpc('read_need_to_know', { p_shift: id });
      const pos = await currentPosition();
      await rpc('start_shift', { p_shift: id, p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null, p_accuracy: pos?.accuracy ?? null });
      setReading(false);
      await load();
    } catch (e) {
      setError(parseError(e).message);
    } finally {
      setBusy(null);
    }
  }

  /** Office rule per document type: "block" is enforced by the server too, "warn" lets the worker decide. */
  function askThenStart() {
    const warn = toSign.filter((d) => d.enforcement === 'warn');
    if (warn.length === 0) return begin();
    Alert.alert('Read and sign first?', `${warn.length === 1 ? `"${warn[0].title}" has` : `${warn.length} documents have`} not been signed yet.`, [
      { text: 'Read now', onPress: () => setSigning(warn[0]) },
      { text: 'Start anyway', onPress: begin },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  async function finish() {
    setError(null);
    const minutes = Math.max(0, parseInt(breakValue, 10) || 0);
    setBusy('end');
    try {
      const pos = await currentPosition();
      const r = await rpc<{ hours_worked: number }>('end_shift', { p_shift: id, p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null, p_break_minutes: minutes });
      await load();
      Alert.alert('Shift finished', `You worked ${Number(r.hours_worked ?? 0).toFixed(2)} hours. The office will approve it.`, [{ text: 'OK', onPress: () => router.back() }]);
    } catch (e) {
      setError(parseError(e).message);
    } finally {
      setBusy(null);
    }
  }

  async function toggleTask(t: Task) {
    setError(null);
    setTaskBusy(t.id);
    try {
      await rpc('complete_shift_task', { p_task: t.id, p_done: !t.done_at });
      await load();
    } catch (e) {
      setError(parseError(e).message);
    } finally {
      setTaskBusy(null);
    }
  }

  function confirmEnd() {
    Alert.alert('End this shift?', 'Make sure your notes are written. You cannot undo this.', [
      { text: 'Not yet', style: 'cancel' }, { text: 'End shift', style: 'destructive', onPress: () => void finish() },
    ]);
  }

  if (!shift) return <Screen><Muted style={{ padding: 16 }}>Loading...</Muted></Screen>;

  const started = !!mine?.clock_in_time;
  const ended = !!mine?.clock_out_time;
  // over: clocked out, or the end time has passed without a clock-in
  const finished = ended || (!started && focusedAt > 0 && new Date(shift.end_time).getTime() <= focusedAt);
  const atSite = !!shift.sites && place?.use_site_address !== false;
  const address = shift.address ?? (atSite ? shift.sites?.address : null) ?? clients[0]?.address ?? null;
  const canRecord = started && !ended && !locked;
  const left = requiredLeft(care.plans, care.forms);
  const tasks = [...(shift.shift_tasks ?? [])].sort((a, b) => a.sort - b.sort);
  const openRequired = tasks.filter((t) => t.mandatory && !t.done_at).length;
  const mustSign = toSign.filter((d) => d.enforcement === 'block').length;
  const cancelled = shift.status === 'Cancelled';
  const plannedBreak = Number(shift.planned_break_minutes ?? 0);
  const myRow = shift.me?.find((w) => w.caregiver_id === me?.caregiverId);
  const pending = myRow?.confirmation === 'pending' && !started && !cancelled;
  const needClientSig = !!shift.require_client_signature && clients.length === 1;
  const needWorkerSig = !!shift.require_worker_signature;
  // office work (training, admin): no client, and the system clocks you in and out at the rostered times
  const office = shift.kind === 'office';

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
        <View style={{ gap: 4 }}>
          <H1>{formatDay(shift.start_time, org.timezone)}, {formatTime(shift.start_time, org.timezone)}-{formatTime(shift.end_time, org.timezone)}</H1>
          <Muted>{hoursLabel(shift.start_time, shift.end_time)} | {office ? `Office shift${shift.sites?.name ? ` at ${shift.sites.name}` : ''}` : `${shift.is_sleepover ? 'Sleepover' : 'Active'} | ratio ${shift.ratio}`}</Muted>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
            {shift.shift_types && <TypeTag name={shift.shift_types.name} colour={shift.shift_types.colour} />}
            {ended ? <Pill text="You finished" tone="ok" /> : started ? <Pill text="In progress" tone="brand" /> : <Pill text={shift.status} tone={cancelled ? 'danger' : 'muted'} />}
            {locked && <Pill text="Approved" tone="ok" />}
            {Number(shift.bonus_amount) > 0 && <Pill text={`+$${Number(shift.bonus_amount).toFixed(0)} bonus`} tone="ok" />}
          </View>
          {plannedBreak > 0 && <Muted>Includes a {plannedBreak} minute {shift.break_paid ? 'paid' : 'unpaid'} break.</Muted>}
          {myRow?.planned_start && myRow.planned_end && (
            <Text style={{ color: colors.text, fontWeight: '700' }}>Your time: {formatTime(myRow.planned_start, org.timezone)}-{formatTime(myRow.planned_end, org.timezone)}</Text>
          )}
          {myRow?.confirmation === 'confirmed' && !started && <Muted>You confirmed this shift.</Muted>}
        </View>

        {pending && <ConfirmCard shiftId={shift.id} onConfirmed={() => void load()} onDeclined={() => router.back()} />}
        {!pending && !started && !cancelled && !locked && myRow && org.handbackEnabled && shift.allow_handback !== false && new Date(shift.start_time).getTime() > focusedAt && (
          <HandBackCard shiftId={shift.id} startTime={shift.start_time} hours={org.handbackHours ?? 48} tz={org.timezone} now={focusedAt} officePhone={org.phone} onDone={() => router.back()} />
        )}

        {change && finished && (
          <Card style={{ borderLeftWidth: 4, borderLeftColor: colors.warn }}>
            <Label>Hours sent to the office</Label>
            <Text style={{ color: colors.text, fontWeight: '700' }}>
              {formatDay(change.start_time, org.timezone)}, {formatTime(change.start_time, org.timezone)}-{formatTime(change.end_time, org.timezone)}
            </Text>
            <Muted>Waiting for the office to check them.</Muted>
            <Button title="View, update or withdraw" kind="outline" onPress={() => router.push({ pathname: '/shift-request', params: { shift: shift.id } })} />
          </Card>
        )}
        {!change && canFix && finished && !locked && !cancelled && clients.length === 1 && team.length <= 1 && (
          <Pressable onPress={() => router.push({ pathname: '/shift-request', params: { shift: shift.id } })} accessibilityRole="button" accessibilityLabel="Send the hours you actually worked">
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontWeight: '700' }}>{started ? 'Times wrong?' : 'Forgot to clock in?'}</Text>
                <Muted>Send the office the hours you actually worked.</Muted>
              </View>
              <Text style={{ color: colors.muted, fontSize: 22 }}>›</Text>
            </Card>
          </Pressable>
        )}
        {change && !started && !finished && (
          <Card style={{ borderLeftWidth: 4, borderLeftColor: colors.warn }}>
            <Label>Change requested</Label>
            <Text style={{ color: colors.text, fontWeight: '700' }}>
              {formatDay(change.start_time, org.timezone)}, {formatTime(change.start_time, org.timezone)}-{formatTime(change.end_time, org.timezone)}
            </Text>
            <Muted>Waiting for the office. The times above stay until they approve it, and you can&apos;t start the shift until then.</Muted>
            <Button title="View, update or withdraw" kind="outline" onPress={() => router.push({ pathname: '/shift-request', params: { shift: shift.id } })} />
          </Card>
        )}
        {!change && canChange && !started && !finished && !locked && !cancelled && clients.length === 1 && team.length <= 1 && (
          <Pressable onPress={() => router.push({ pathname: '/shift-request', params: { shift: shift.id } })} accessibilityRole="button" accessibilityLabel="Request a change to this shift">
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontWeight: '700' }}>Need a different time?</Text>
                <Muted>Ask the office to change the day, times, type or address.</Muted>
              </View>
              <Text style={{ color: colors.muted, fontSize: 22 }}>›</Text>
            </Card>
          </Pressable>
        )}

        {!cancelled && !ended && <ReadAndSignCard items={toSign} item={signing} onOpen={setSigning} onSigned={load} />}

        {cancelled && (
          <Banner text={`This shift was cancelled${shift.cancel_reason ? `: ${shift.cancel_reason}` : '.'}${shift.cancelled_by === 'client' ? ' You will still be paid for it.' : ''}`} />
        )}
        {shift.reject_reason && <Banner tone="warn" text={`The office sent this back: ${shift.reject_reason}`} />}
        <InstructionsCard text={shift.notes} files={shift.shift_attachments ?? []} />
        <PartsCard shiftId={shift.id} clients={clients} tz={org.timezone} />

        {address && (
          <Card>
            <Label>{shift.dropoff_address ? 'Start at' : 'Where'}</Label>
            <Text style={{ color: colors.text }}>{atSite && !shift.address ? `${shift.sites!.name}, ` : ''}{address}</Text>
            <Button title="Open in Maps" kind="outline" onPress={() => void Linking.openURL(mapsUrl(address))} />
            {shift.dropoff_address && (
              <View style={{ marginTop: 10, gap: 6 }}>
                <Label>Finish at (drop-off)</Label>
                <Text style={{ color: colors.text }}>{shift.dropoff_address}</Text>
                <Muted>You can end the shift wherever you drop the client off.</Muted>
                {shift.dropoff_address !== 'To be confirmed' && (
                  <Button title="Drop-off in Maps" kind="outline" onPress={() => void Linking.openURL(mapsUrl(shift.dropoff_address!))} />
                )}
              </View>
            )}
          </Card>
        )}

        {tasks.length > 0 && (
          <Card>
            <Label>Tasks ({tasks.filter((t) => t.done_at).length} of {tasks.length} done)</Label>
            {tasks.map((t) => {
              const canTick = started && !ended && !locked;
              return (
                <Pressable
                  key={t.id}
                  onPress={() => canTick && void toggleTask(t)}
                  disabled={!canTick || taskBusy === t.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: !!t.done_at, disabled: !canTick }}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, opacity: taskBusy === t.id ? 0.5 : 1 }}
                >
                  <View style={{ width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: t.done_at ? colors.ok : colors.muted, backgroundColor: t.done_at ? colors.ok : '#fff', alignItems: 'center', justifyContent: 'center' }}>
                    {t.done_at && <Ionicons name="checkmark" size={16} color="#fff" />}
                  </View>
                  <Text style={{ flex: 1, color: colors.text, textDecorationLine: t.done_at ? 'line-through' : 'none' }}>{t.label}</Text>
                  {t.mandatory && !t.done_at && <Pill text="Required" tone="warn" />}
                </Pressable>
              );
            })}
            {!started && <Muted>Start the shift to tick tasks off.</Muted>}
          </Card>
        )}

        {!cancelled && <FacilityFormsCard shiftId={shift.id} forms={care.forms} canFill={canRecord} onChanged={load} />}

        {siteDocs.length > 0 && (
          <Card>
            <Label>{shift.sites?.name ?? 'Facility'} documents</Label>
            {siteDocs.map((d) => <DocRow key={d.id} doc={d} today={localDate(new Date(), org.timezone)} showStatus={false} />)}
          </Card>
        )}

        {!cancelled && care.plans.map((p) => {
          const c = clients.find((x) => x.id === p.client_id);
          return <CarePlanCard key={p.plan_id} shiftId={shift.id} plan={p} clientName={c?.first_name ?? 'the client'} canRecord={canRecord} onChanged={load} />;
        })}

        {!cancelled && <TripsCard shiftId={shift.id} canEdit={!locked} odometerRequired={!!org.tripOdometerRequired} />}

        {started && (
          <SignOffCard
            shiftId={shift.id}
            needClient={needClientSig}
            needWorker={needWorkerSig}
            clientName={clients[0] ? `${clients[0].first_name} ${clients[0].last_name}` : ''}
            workerName={me?.name ?? ''}
            canSign={started && !ended && !locked}
            onChanged={setSigMissing}
          />
        )}

        {team.length > 1 && (
          <Card>
            <Label>Working with</Label>
            {team.filter((t) => t.caregiver_id !== me?.caregiverId).map((t) => <Text key={t.caregiver_id} style={{ color: colors.text }}>{t.name}</Text>)}
          </Card>
        )}

        {error && <Banner text={error} />}

        {office && !cancelled && (
          <Banner tone="ok" text={ended ? 'Office shift done. You were clocked out automatically.' : started ? "Office shift: you're clocked in. You'll be clocked out automatically at the end time." : "Office shift: no need to clock in. You're clocked in and out automatically at the rostered times."} />
        )}

        {shift.is_sleepover && !office && !cancelled && (started || ended) && (
          <AwakeCard shiftId={shift.id} start={shift.start_time} end={shift.end_time} tz={org.timezone} canAdd={!locked} />
        )}

        {!office && !started && !ended && (
          <>
            {mustSign > 0 && !cancelled && <Banner tone="warn" text={`Read and sign ${mustSign === 1 ? 'the required document' : `${mustSign} required documents`} above before you start.`} />}
            <Button title="Start shift" onPress={askThenStart} loading={busy === 'start'} disabled={cancelled || mustSign > 0 || !!change} />
          </>
        )}
        {!office && !started && !ended && !cancelled && shift.geofence_required !== false && (
          <Muted>Starting needs your location: you must be at {atSite ? shift.sites!.name : <>the client&apos;s address</>}.</Muted>
        )}

        {clients.map((c) => (
          <ParticipantCard
            key={c.id} client={c} shiftId={shift.id} started={started} disabled={locked}
            notes={notes.filter((n) => n.client_id === c.id)} onSaved={load}
            docs={docs.filter((d) => d.client_id === c.id)}
            info={info.filter((e) => e.client_id === c.id)} general={general[c.id]}
            onIncident={() => router.push({ pathname: '/incident/new', params: { shiftId: shift.id, clientId: c.id } })}
          />
        ))}

        {!office && started && !locked && <ShareWithFamily shiftId={shift.id} clients={clients} />}

        {!office && started && !ended && (
          <Card>
            <Label>Unpaid break taken (minutes)</Label>
            <Input value={breakValue} onChangeText={(v) => { setBrkTouched(true); setBrk(v); }} keyboardType="number-pad" style={{ width: 120 }} />
            {plannedBreak > 0 && shift.break_paid && <Muted>Your {plannedBreak} minute break is paid, so leave this at 0 unless you took extra unpaid time.</Muted>}
            {openRequired > 0 && <Banner tone="warn" text={`Tick off ${openRequired} required task${openRequired === 1 ? '' : 's'} before ending the shift.`} />}
            {left.tasks > 0 && <Banner tone="warn" text={`Record ${left.tasks} required care plan task${left.tasks === 1 ? '' : 's'} before ending the shift.`} />}
            {left.forms > 0 && <Banner tone="warn" text={`Fill in ${left.forms} required form${left.forms === 1 ? '' : 's'} before ending the shift.`} />}
            {sigMissing > 0 && <Banner tone="warn" text={`Collect ${sigMissing === 1 ? 'the signature' : 'both signatures'} in Sign-off before ending the shift.`} />}
            <Button title="End shift" kind="danger" onPress={confirmEnd} loading={busy === 'end'} disabled={openRequired > 0 || sigMissing > 0 || left.tasks > 0 || left.forms > 0} style={{ marginTop: 8 }} />
          </Card>
        )}
        {ended && !office && <Banner tone="ok" text={`You worked ${Number(mine?.hours_worked ?? 0).toFixed(2)} hours on this shift.`} />}
      </ScrollView>
      <NeedToKnowModal briefs={briefs} visible={reading} busy={busy === 'start'} error={error} onRead={() => void start(true)} onClose={() => setReading(false)} />
    </Screen>
  );
}

function ParticipantCard({
  client, shiftId, started, disabled, notes, docs, info, general, onSaved, onIncident,
}: { client: Client; shiftId: string; started: boolean; disabled: boolean; notes: Note[]; docs: Doc[]; info: InfoEntry[]; general?: string; onSaved: () => Promise<void>; onIncident: () => void }) {
  const { me, org } = useSession();
  const today = localDate(new Date(), org.timezone);
  const [text, setText] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('general');
  const [follow, setFollow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const need = infoSection(info, 'need_to_know');
  const good = infoSection(info, 'good_to_know');

  async function save() {
    if (!text.trim() || !me) return;
    setSaving(true);
    const { error } = await supabase.from('shift_notes').insert({
      shift_id: shiftId, client_id: client.id, caregiver_id: me.caregiverId, note: text.trim(), category, follow_up: follow,
    });
    setSaving(false);
    if (error) return Alert.alert('Could not save the note', error.message);
    setText(''); setFollow(false); setCategory('general');
    await onSaved();
  }

  return (
    <Card>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button">
        <Text style={{ fontSize: 17, fontWeight: '700', color: colors.text }}>{client.first_name} {client.last_name}</Text>
        <Muted>{open ? 'Hide details' : `Tap for care details${docs.length ? ` and ${docs.length} document${docs.length === 1 ? '' : 's'}` : ''}`}</Muted>
      </Pressable>
      {/* Safety information is never hidden behind a tap. */}
      {client.allergies.length > 0 && <Banner tone="danger" text={`Allergies: ${client.allergies.join(', ')}`} />}
      {need.length > 0 && (
        <View style={{ borderLeftWidth: 4, borderLeftColor: colors.warn, borderRadius: 10, backgroundColor: `${colors.warn}14`, padding: 12, gap: 10 }}>
          <Text style={{ color: colors.text, fontWeight: '800' }}>Need to know</Text>
          {need.map((e) => <InfoItem key={e.client_info_headings!.label} entry={e} />)}
        </View>
      )}
      {open && (
        <View style={{ gap: 10 }}>
          {general && <View><Label>About {client.first_name}</Label><Text style={{ color: colors.text }}>{general}</Text></View>}
          {good.map((e) => <InfoItem key={e.client_info_headings!.label} entry={e} />)}
          {client.care_plan ? <Text style={{ color: colors.text }}>{client.care_plan}</Text> : <Muted>No care plan recorded.</Muted>}
          {client.emergency_contact && <Muted>Emergency contact: {client.emergency_contact}</Muted>}
          {docs.length > 0 && (
            <View style={{ marginTop: 6 }}>
              <Label>Documents</Label>
              {docs.map((d) => <DocRow key={d.id} doc={d} today={today} showStatus={false} />)}
            </View>
          )}
        </View>
      )}

      <Label>Shift notes{notes.length ? ` (${notes.length})` : ''}</Label>
      {notes.map((n) => (
        <View key={n.id} style={{ backgroundColor: '#f1f5f9', borderRadius: 8, padding: 8 }}>
          <Muted>{formatTime(n.timestamp)} | {n.category}{n.follow_up ? ' | follow up' : ''}</Muted>
          <Text style={{ color: colors.text }}>{n.note}</Text>
        </View>
      ))}
      {started && !disabled && (
        <View style={{ gap: 8 }}>
          <Input value={text} onChangeText={setText} multiline placeholder={`What happened with ${client.first_name}? Be factual.`} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {CATEGORIES.map((c) => (
              <Pressable key={c} onPress={() => setCategory(c)} style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: category === c ? colors.text : colors.border, backgroundColor: category === c ? colors.text : '#fff' }}>
                <Text style={{ color: category === c ? '#fff' : colors.text, fontSize: 13 }}>{c}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <Pressable onPress={() => setFollow(!follow)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: colors.text, backgroundColor: follow ? colors.text : '#fff' }} />
            <Text style={{ color: colors.text }}>Needs follow-up from the office</Text>
          </Pressable>
          <Button title="Save note" onPress={save} loading={saving} disabled={!text.trim()} />
          <Button title="Report an incident" kind="outline" onPress={onIncident} />
        </View>
      )}
      {!started && <Muted>Start the shift to write notes.</Muted>}
    </Card>
  );
}
