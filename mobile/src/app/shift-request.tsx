import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { Banner, Button, Card, Input, Label, Muted, Screen, colors } from '@/components/ui';
import { useSession } from '@/hooks/use-session';
import { formatDay, formatTime, localDate } from '@/lib/format';
import {
  dayChip, flushEmails, fromMinutes, loadRequestOptions, toMinutes,
  type RequestOptions, type RequestPreview,
} from '@/lib/requests';
import { parseError, rpc, supabase } from '@/lib/supabase';

type Form = {
  clientId: string | null; date: string; start: string; end: string;
  typeId: string | null; family: string | null; address: string; addressTouched: boolean; note: string;
};
/** The shift (or pending request) being changed, as it is now. */
type Original = { date: string; start: string; end: string; typeId: string | null; family: string | null; address: string; label: string };

const chip = (on: boolean, brand: string) => ({
  paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, borderWidth: 1.5,
  borderColor: on ? brand : '#cbd5e1', backgroundColor: on ? `${brand}1a` : '#fff',
});

/**
 * Ask for a new shift, or a change to one of your shifts. Opened with ?shift=<id> to change a shift,
 * ?request=<id> to edit a request that is still waiting, or nothing for a new shift.
 */
export default function ShiftRequestScreen() {
  const { shift: shiftId, request: requestId } = useLocalSearchParams<{ shift?: string; request?: string }>();
  const router = useRouter();
  const navigation = useNavigation();
  const { org, me } = useSession();
  const tz = org.timezone;
  const [opts, setOpts] = useState<RequestOptions | null | undefined>(undefined);
  const [form, setForm] = useState<Form | null>(null);
  const [orig, setOrig] = useState<Original | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(requestId ?? null);
  const [preview, setPreview] = useState<RequestPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'send' | 'withdraw' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // Hours already worked (a shift in the past), rather than a shift still to come.
  const [worked, setWorked] = useState(false);
  // A finished shift that was never clocked in: sending the same times still records them.
  const [noClock, setNoClock] = useState(false);

  const isEdit = !!shiftId;
  useEffect(() => {
    navigation.setOptions({
      title: isEdit ? (worked ? 'Correct your hours' : 'Change this shift') : requestId ? 'Your request' : worked ? 'Hours you worked' : 'Ask for a shift',
    });
  }, [navigation, isEdit, requestId, worked]);

  // Load what the worker may ask for, and the shift or request being changed.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const o = await loadRequestOptions();
      if (!alive) return;
      setOpts(o);
      if (!o) return;
      const today = localDate(new Date(), tz);
      if (shiftId) {
        const [{ data: s }, { data: open }] = await Promise.all([
          supabase.from('shifts').select('id,start_time,end_time,shift_type_id,support_family,address,shift_clients(clients(id,first_name,last_name,address)),shift_workers(caregiver_id,clock_in_time,clock_out_time)').eq('id', shiftId).maybeSingle(),
          supabase.from('shift_requests').select('id,start_time,end_time,shift_type_id,support_family,address,note').eq('shift_id', shiftId).eq('status', 'pending').maybeSingle(),
        ]);
        if (!alive || !s) return;
        const c = (s as any).shift_clients?.[0]?.clients;
        const mine = ((s as any).shift_workers ?? []).find((w: any) => w.caregiver_id === me?.caregiverId);
        // finished (clocked out, or the end has passed): the worker sends the hours they actually worked
        const finished = !!mine?.clock_out_time || new Date(s.end_time).getTime() <= Date.now();
        const from = finished ? mine?.clock_in_time ?? s.start_time : s.start_time;
        const to = finished && mine?.clock_in_time ? mine?.clock_out_time ?? s.end_time : s.end_time;
        setWorked(finished);
        setNoClock(finished && !mine?.clock_in_time);
        const base: Original = {
          date: localDate(from, tz), start: formatTime(from, tz), end: formatTime(to, tz),
          typeId: s.shift_type_id, family: s.support_family, address: s.address ?? c?.address ?? '',
          label: `${formatDay(from, tz)}, ${formatTime(from, tz)}-${formatTime(to, tz)}${finished ? (mine?.clock_in_time ? ' (clocked)' : ' (rostered, not clocked in)') : ''}`,
        };
        setOrig(base);
        const src = open ?? { ...s, start_time: from, end_time: to };
        setPendingId(open?.id ?? null);
        setForm({
          clientId: c?.id ?? null, date: localDate(src.start_time, tz), start: formatTime(src.start_time, tz), end: formatTime(src.end_time, tz),
          typeId: src.shift_type_id, family: src.support_family, address: src.address ?? base.address,
          addressTouched: !!open && open.address !== s.address, note: open?.note ?? '',
        });
      } else if (requestId) {
        const { data: r } = await supabase.from('shift_requests').select('id,client_id,start_time,end_time,shift_type_id,support_family,address,note,status').eq('id', requestId).maybeSingle();
        if (!alive || !r) return;
        setWorked(new Date(r.start_time).getTime() < Date.now());
        setForm({
          clientId: r.client_id, date: localDate(r.start_time, tz), start: formatTime(r.start_time, tz), end: formatTime(r.end_time, tz),
          typeId: r.shift_type_id, family: o.choose_service ? r.support_family : null, address: r.address ?? '', addressTouched: true, note: r.note ?? '',
        });
      } else {
        const only = o.clients.length === 1 ? o.clients[0] : null;
        setForm({
          clientId: only?.id ?? null, date: today, start: '09:00', end: '11:00',
          typeId: o.types.find((t) => t.is_default)?.id ?? null, family: null, address: only?.address ?? '', addressTouched: false, note: '',
        });
      }
    })();
    return () => { alive = false; };
  }, [shiftId, requestId, tz, me?.caregiverId]);

  const client = opts?.clients.find((c) => c.id === form?.clientId) ?? null;
  const step = Math.max(1, opts?.interval ?? 15);

  const payload = useMemo(() => {
    if (!form) return null;
    const p: Record<string, unknown> = { date: form.date, start: form.start, end: form.end, shift_type_id: form.typeId ?? '', note: form.note };
    if (isEdit) p.shift_id = shiftId;
    else p.client_id = form.clientId;
    if (requestId && !isEdit) p.request_id = requestId;
    if (opts?.choose_service && form.family) p.support_family = form.family;
    // for a change, the address is only sent when the worker edits it
    if (!isEdit || form.addressTouched) p.address = form.address;
    return p;
  }, [form, isEdit, shiftId, requestId, opts?.choose_service]);

  // Live hint: which service it bills under, funding left, and clashes.
  useEffect(() => {
    if (!payload || (!isEdit && !payload.client_id)) return;
    let alive = true;
    const t = setTimeout(() => {
      rpc<RequestPreview>('staff_request_preview', { p: payload })
        .then((r) => { if (alive) { setPreview(r); setPreviewError(null); } })
        .catch((e) => { if (alive) { setPreview(null); setPreviewError(parseError(e).message); } });
    }, 350);
    return () => { alive = false; clearTimeout(t); };
  }, [payload, isEdit]);

  if (opts === undefined || (opts && !form)) return <Screen><Muted style={{ padding: 16 }}>Loading...</Muted></Screen>;
  const allowed = opts && (isEdit ? opts.edits : opts.create || !!requestId);
  if (!opts || !allowed) {
    return (
      <Screen>
        <View style={{ padding: 16 }}>
          <Banner tone="warn" text={isEdit ? 'Your organisation takes shift changes through the office. Contact them to change this shift.' : 'Your organisation does not take shift requests in the app. Contact the office.'} />
        </View>
      </Screen>
    );
  }
  if (!form) return null;
  const pastDays = opts.past_days ?? 0;
  if (isEdit && worked && pastDays === 0) {
    return (
      <Screen>
        <View style={{ padding: 16 }}>
          <Banner tone="warn" text="This shift has finished. Ask the office to correct the times." />
        </View>
      </Screen>
    );
  }

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const today = upcomingDays(tz, 1)[0];
  const days = worked ? recentDays(tz, pastDays + 1) : upcomingDays(tz, 42);
  if (!days.includes(form.date) && (worked ? form.date <= today : form.date >= today)) days.push(form.date);

  const services = client?.services.length ? client.services : opts.families;
  const overnight = toMinutes(form.end) <= toMinutes(form.start);
  const lengthMins = (toMinutes(form.end) - toMinutes(form.start) + (overnight ? 1440 : 0));
  const blocked = !!preview?.checked && preview.over && preview.mode === 'block';
  const changed = (k: keyof Original) => orig && String(orig[k] ?? '') !== String(form[k as keyof Form] ?? '');
  const anyChange = !isEdit || noClock || (['date', 'start', 'end', 'typeId', 'family'] as const).some((k) => changed(k)) || form.addressTouched;
  const shown = search.trim() ? opts.clients.filter((c) => c.name.toLowerCase().includes(search.trim().toLowerCase())) : opts.clients;

  async function send() {
    if (!payload) return;
    setError(null);
    setBusy('send');
    try {
      const r = await rpc<{ id: string; status: 'pending' | 'approved'; shift_id: string | null; warning: string | null }>('request_shift', { p: payload });
      void flushEmails();
      const title = r.status === 'approved' ? (isEdit ? 'Shift changed' : 'Shift added') : worked ? 'Hours sent' : 'Request sent';
      const body = r.status === 'approved'
        ? 'It is on your schedule now.'
        : worked
          ? 'The office will check your hours. You will get a message when they approve or decline them.'
          : 'The office will look at it. You will get a message when they approve or decline it.';
      Alert.alert(title, r.warning ? `${body}\n\n${r.warning}` : body, [{ text: 'OK', onPress: () => router.back() }]);
    } catch (e) {
      setError(parseError(e).message);
    } finally {
      setBusy(null);
    }
  }

  function withdraw() {
    if (!pendingId) return;
    Alert.alert('Withdraw this request?', isEdit ? 'The shift stays as it is.' : 'The office will not see it any more.', [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Withdraw', style: 'destructive', onPress: () => {
          setBusy('withdraw');
          rpc('withdraw_shift_request', { p_id: pendingId })
            .then(() => { void flushEmails(); router.back(); })
            .catch((e) => setError(parseError(e).message))
            .finally(() => setBusy(null));
        },
      },
    ]);
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        {isEdit && orig && (
          <Card>
            <Label>Shift now</Label>
            <Text style={{ color: colors.text, fontSize: 16, fontWeight: '700' }}>{orig.label}</Text>
            <Muted>{client?.name ?? ''}</Muted>
            {pendingId && <Banner tone="warn" text="You already asked to change this shift. Saving updates that request." />}
          </Card>
        )}

        {!isEdit && pastDays > 0 && !requestId && (
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 8 }}>
            {[{ on: false, text: 'A shift coming up' }, { on: true, text: 'Hours I already worked' }].map((o) => (
              <Pressable key={o.text} onPress={() => { setWorked(o.on); set({ date: today }); }} accessibilityRole="radio" accessibilityState={{ checked: worked === o.on }} accessibilityLabel={o.text}
                style={[chip(worked === o.on, org.brandColor), { flex: 1, alignItems: 'center' }]}>
                <Text style={{ color: colors.text, fontWeight: worked === o.on ? '700' : '500' }}>{o.text}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {worked && (
          <Banner tone="warn" text={`For time you already worked${pastDays ? ` in the last ${pastDays} day${pastDays === 1 ? '' : 's'}` : ''}. Enter the times you actually started and finished. The office checks them before they are paid.`} />
        )}

        {!isEdit && (
          <Card>
            <Label>Client</Label>
            {opts.clients.length === 0 && <Muted>You are not linked to any clients yet. Ask the office to add you to a client&apos;s support team.</Muted>}
            {opts.clients.length > 6 && <Input value={search} onChangeText={setSearch} placeholder="Search clients" accessibilityLabel="Search clients" />}
            {shown.map((c) => {
              const on = c.id === form.clientId;
              return (
                <Pressable
                  key={c.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={c.name}
                  onPress={() => set({ clientId: c.id, family: null, address: form.addressTouched ? form.address : c.address ?? '' })}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 }}
                >
                  <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? org.brandColor : '#94a3b8', alignItems: 'center', justifyContent: 'center' }}>
                    {on && <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: org.brandColor }} />}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colors.text, fontSize: 16, fontWeight: on ? '700' : '500' }}>{c.name}</Text>
                    {c.address ? <Muted>{c.address}</Muted> : null}
                  </View>
                </Pressable>
              );
            })}
          </Card>
        )}

        <Card>
          <Label>Day</Label>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {days.map((d) => {
              const on = d === form.date;
              const c = dayChip(d);
              return (
                <Pressable
                  key={d}
                  onPress={() => set({ date: d })}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={`${c.dow} ${c.day} ${c.month}${d === today ? ', today' : ''}`}
                  style={{ width: 58, paddingVertical: 8, borderRadius: 14, alignItems: 'center', borderWidth: 1.5, borderColor: on ? org.brandColor : '#cbd5e1', backgroundColor: on ? org.brandColor : '#fff' }}
                >
                  <Text style={{ color: on ? '#fff' : colors.muted, fontSize: 12, fontWeight: '600' }}>{d === today ? 'Today' : c.dow}</Text>
                  <Text style={{ color: on ? '#fff' : colors.text, fontSize: 20, fontWeight: '800' }}>{c.day}</Text>
                  <Text style={{ color: on ? '#fff' : colors.muted, fontSize: 11 }}>{c.month}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          {changed('date') && <Muted>Was {dayChip(orig!.date).dow} {dayChip(orig!.date).day} {dayChip(orig!.date).month}</Muted>}
        </Card>

        <Card>
          <TimeStepper label="Starts" value={form.start} step={step} onChange={(v) => set({ start: v })} was={changed('start') ? orig!.start : undefined} />
          <View style={{ height: 1, backgroundColor: '#e2e8f0', marginVertical: 6 }} />
          <TimeStepper label="Finishes" value={form.end} step={step} onChange={(v) => set({ end: v })} was={changed('end') ? orig!.end : undefined} />
          <Muted>
            {Math.round((lengthMins / 60) * 100) / 100} hours{overnight ? ', finishing the next day' : ''}
          </Muted>
        </Card>

        {opts.types.length > 0 && (
          <Card>
            <Label>Shift type</Label>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {opts.types.map((t) => {
                const on = t.id === form.typeId;
                return (
                  <Pressable key={t.id} onPress={() => set({ typeId: on ? null : t.id })} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={t.name}
                    style={[chip(on, org.brandColor), { flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
                    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: t.colour }} />
                    <Text style={{ color: colors.text, fontWeight: on ? '700' : '500' }}>{t.name}</Text>
                  </Pressable>
                );
              })}
            </View>
          </Card>
        )}

        <Card>
          <Label>Billed as</Label>
          {opts.choose_service && services.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Pressable onPress={() => set({ family: null })} accessibilityRole="radio" accessibilityState={{ checked: !form.family }} accessibilityLabel="Pick for me" style={chip(!form.family, org.brandColor)}>
                <Text style={{ color: colors.text, fontWeight: !form.family ? '700' : '500' }}>Pick for me</Text>
              </Pressable>
              {services.map((s) => {
                const on = s.family === form.family;
                return (
                  <Pressable key={s.family} onPress={() => set({ family: s.family })} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={s.label} style={chip(on, org.brandColor)}>
                    <Text style={{ color: colors.text, fontWeight: on ? '700' : '500' }}>{s.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <Text style={{ color: colors.text, fontWeight: '600' }}>
            {preview ? (preview.service ?? 'The office will choose') : '...'}
          </Text>
          {!opts.choose_service && <Muted>Chosen from the client&apos;s services and the shift type.</Muted>}
        </Card>

        <Card>
          <Label>Address</Label>
          <Input value={form.address} onChangeText={(v) => set({ address: v, addressTouched: true })} placeholder="Where the shift happens" accessibilityLabel="Address" maxLength={300} />
          {changed('address') && form.addressTouched && <Muted>Was {orig!.address || 'the client’s address'}</Muted>}
        </Card>

        <Card>
          <Label>Note for the office (optional)</Label>
          <Input value={form.note} onChangeText={(v) => set({ note: v })} multiline maxLength={500} placeholder={isEdit ? 'Why the change? For example: the client has an appointment' : 'Anything the office should know'} accessibilityLabel="Note for the office" />
        </Card>

        {preview?.checked && (
          preview.over ? (
            <Banner
              tone={preview.mode === 'block' ? 'danger' : 'warn'}
              text={`This is more than ${client?.name.split(' ')[0] ?? 'the client'} has funding left for${preview.hours_left != null ? ` (about ${Number(preview.hours_left)} hours left)` : ''}.${preview.mode === 'block' ? ' Choose a shorter time, or contact the office.' : ' You can still send it; the office will see the warning.'}`}
            />
          ) : (
            <Muted>{preview.hours_left != null ? `About ${Number(preview.hours_left)} hours of funding left for this kind of support.` : 'Within the client’s funding.'}</Muted>
          )
        )}
        {preview?.clash && <Banner tone="warn" text="You already have a shift at this time." />}
        {previewError && !preview && <Banner tone="warn" text={previewError} />}
        {error && <Banner text={error} />}

        <Button
          title={worked ? (pendingId ? 'Update hours' : 'Send hours') : opts.mode === 'auto' ? (isEdit ? 'Save change' : 'Add shift') : pendingId ? 'Update request' : 'Send request'}
          onPress={send}
          loading={busy === 'send'}
          disabled={!anyChange || (!isEdit && !form.clientId) || blocked || !!preview?.clash || busy !== null}
        />
        {(opts.mode === 'review' || worked) && <Muted style={{ textAlign: 'center' }}>Nothing changes until the office approves it.</Muted>}
        {pendingId && <Button title="Withdraw request" kind="outline" onPress={withdraw} loading={busy === 'withdraw'} disabled={busy !== null} />}
      </ScrollView>
    </Screen>
  );
}

/** The next n calendar days in the organisation's timezone, today first. */
function upcomingDays(tz: string, n: number): string[] {
  const now = Date.now();
  const out: string[] = [];
  for (let i = 0; out.length < n && i < n + 2; i++) {
    const d = localDate(new Date(now + i * 86_400_000), tz);
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

/** Today and the n-1 days before it, in the organisation's timezone, newest first. */
function recentDays(tz: string, n: number): string[] {
  const now = Date.now();
  const out: string[] = [];
  for (let i = 0; out.length < n && i < n + 2; i++) {
    const d = localDate(new Date(now - i * 86_400_000), tz);
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

/** Big, thumb-friendly time control: tap - or + to move by the organisation's time step, or by an hour. */
function TimeStepper({ label, value, step, onChange, was }: { label: string; value: string; step: number; onChange: (v: string) => void; was?: string }) {
  const { org } = useSession();
  const move = (d: number) => onChange(fromMinutes(Math.round((toMinutes(value) + d) / step) * step));
  const btn = (text: string, d: number, a11y: string) => (
    <Pressable onPress={() => move(d)} accessibilityRole="button" accessibilityLabel={a11y}
      style={({ pressed }) => ({ minWidth: 48, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: '#cbd5e1', backgroundColor: pressed ? '#e2e8f0' : '#fff' })}>
      <Text style={{ color: colors.text, fontWeight: '700' }}>{text}</Text>
    </Pressable>
  );
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Label>{label}</Label>
        {was && <Muted>Was {was}</Muted>}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {btn('-1h', -60, `${label} one hour earlier`)}
        {btn(`-${step}`, -step, `${label} ${step} minutes earlier`)}
        <Text accessibilityLabel={`${label} ${value}`} style={{ flex: 1, textAlign: 'center', fontSize: 28, fontWeight: '800', color: was ? org.brandColor : colors.text, fontVariant: ['tabular-nums'] }}>{value}</Text>
        {btn(`+${step}`, step, `${label} ${step} minutes later`)}
        {btn('+1h', 60, `${label} one hour later`)}
      </View>
    </View>
  );
}
