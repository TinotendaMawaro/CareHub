import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { Banner, Button, Card, H1, Input, Label, Muted, Pill, Screen, colors } from '@/components/ui';
import { RichText } from '@/components/rich-text';
import { SignaturePad, type Signature } from '@/components/signature-pad';
import { formatTime } from '@/lib/format';
import { parseError, rpc, supabase } from '@/lib/supabase';

export type Attachment = { id: string; name: string; path: string; mime: string; size_bytes: number };
type Trip = { id: string; trip_kind: 'to_shift' | 'in_shift' | 'return' | null; distance: number; purpose: string | null; vehicle_type: string | null; odometer_start: number | null; odometer_end: number | null; travel_minutes?: number | null };
type SignatureRow = { signer: 'client' | 'worker'; signer_name: string; signed_at: string };

const TRIP_KINDS = [
  { value: 'to_shift', label: 'To the shift' },
  { value: 'in_shift', label: 'During' },
  { value: 'return', label: 'Home' },
] as const;

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }}
      style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: on ? colors.text : '#cbd5e1', backgroundColor: on ? colors.text : '#fff' }}>
      <Text style={{ color: on ? '#fff' : colors.text, fontSize: 13, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/** The office asked this worker to confirm. Confirming keeps the shift; declining hands it back. */
export function ConfirmCard({ shiftId, onConfirmed, onDeclined }: { shiftId: string; onConfirmed: () => void; onDeclined: () => void }) {
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');

  async function respond(accept: boolean) {
    setBusy(accept ? 'yes' : 'no');
    try {
      await rpc('respond_to_shift', { p_shift: shiftId, p_accept: accept, p_reason: accept ? null : reason.trim() || null });
      if (accept) onConfirmed();
      else Alert.alert('Shift declined', 'The office has been told so they can find someone else.', [{ text: 'OK', onPress: onDeclined }]);
    } catch (e) {
      Alert.alert('Could not send your reply', parseError(e).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card style={{ borderWidth: 2, borderColor: colors.warn }}>
      <Label>Can you do this shift?</Label>
      <Muted>The office asked you to confirm.</Muted>
      {!declining ? (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
          <Button title="Yes, I'll be there" onPress={() => void respond(true)} loading={busy === 'yes'} style={{ flex: 1 }} />
          <Button title="I can't" kind="outline" onPress={() => setDeclining(true)} style={{ flex: 1 }} />
        </View>
      ) : (
        <View style={{ gap: 8, marginTop: 6 }}>
          <Input value={reason} onChangeText={setReason} placeholder="Reason (optional), e.g. away that day" maxLength={200} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="Decline shift" kind="danger" onPress={() => void respond(false)} loading={busy === 'no'} style={{ flex: 1 }} />
            <Button title="Back" kind="outline" onPress={() => setDeclining(false)} style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/** A confirmed shift the worker can no longer do: hand it back with a reason, up to the cut-off. */
export function HandBackCard({ shiftId, startTime, hours, tz, now, officePhone, onDone }: {
  shiftId: string; startTime: string; hours: number; tz: string; now: number; officePhone?: string; onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const deadline = new Date(new Date(startTime).getTime() - hours * 3_600_000);
  const tooLate = now > deadline.getTime();
  const when = `${deadline.toLocaleDateString('en-AU', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' })}, ${formatTime(deadline.toISOString(), tz)}`;

  function confirm() {
    Alert.alert('Hand back this shift?', 'You will come off the shift and the office will find someone else.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Hand it back', style: 'destructive', onPress: () => void send() },
    ]);
  }
  async function send() {
    setBusy(true);
    try {
      const r = await rpc<{ board: boolean; told: number }>('hand_back_shift', { p_shift: shiftId, p_reason: reason.trim() });
      Alert.alert('Shift handed back', r.board ? 'The office has been told and the shift is open for others to take.' : 'The office has been told so they can find someone else.', [{ text: 'OK', onPress: onDone }]);
    } catch (e) {
      Alert.alert('Could not hand it back', parseError(e).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Can't make it? Hand back this shift">
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.text, fontWeight: '700' }}>{"Can't make it?"}</Text>
            <Muted>{tooLate ? 'It is too close to the start to hand back in the app.' : `You can hand this shift back until ${when}.`}</Muted>
          </View>
          <Text style={{ color: colors.muted, fontSize: 18 }}>›</Text>
        </Card>
      </Pressable>
    );
  }
  return (
    <Card style={{ borderWidth: 2, borderColor: colors.danger }}>
      <Label>Hand back this shift</Label>
      {tooLate ? (
        <>
          <Muted>Shifts can be handed back up to {hours} hours before they start. Please call the office so they can cover it.</Muted>
          {officePhone ? <Button title={`Call the office (${officePhone})`} onPress={() => void Linking.openURL(`tel:${officePhone.replace(/s+/g, '')}`)} style={{ marginTop: 6 }} /> : null}
          <Button title="Back" kind="outline" onPress={() => setOpen(false)} style={{ marginTop: 6 }} />
        </>
      ) : (
        <View style={{ gap: 8, marginTop: 4 }}>
          <Muted>{"Handing back may disrupt the client's care. The office sees your reason."}</Muted>
          <Input value={reason} onChangeText={setReason} placeholder="Why can't you make it?" maxLength={500} multiline />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="Hand back" kind="danger" onPress={confirm} loading={busy} disabled={reason.trim().length < 3} style={{ flex: 1 }} />
            <Button title="Back" kind="outline" onPress={() => setOpen(false)} style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------------------------------------- */

const fileSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function InstructionsCard({ text, files }: { text: string | null; files: Attachment[] }) {
  const [opening, setOpening] = useState<string | null>(null);
  if (!text?.trim() && files.length === 0) return null;

  async function open(f: Attachment) {
    setOpening(f.id);
    const { data, error } = await supabase.storage.from('shift-files').createSignedUrl(f.path, 300);
    setOpening(null);
    if (error || !data) return Alert.alert('Could not open the file', error?.message ?? 'Try again.');
    await Linking.openURL(data.signedUrl);
  }

  return (
    <Card style={{ borderLeftWidth: 4, borderLeftColor: colors.warn }}>
      <Label>Instructions from the office</Label>
      {text?.trim() ? <RichText text={text} /> : null}
      {files.length > 0 && (
        <View style={{ gap: 6, marginTop: 4 }}>
          {files.map((f) => (
            <Pressable key={f.id} onPress={() => void open(f)} accessibilityRole="link" accessibilityLabel={`Open ${f.name}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#cbd5e1', backgroundColor: '#fff', opacity: opening === f.id ? 0.5 : 1 }}>
              <Ionicons name={f.mime.startsWith('image/') ? 'image' : 'document-text'} size={20} color="#6366f1" />
              <Text style={{ flex: 1, color: colors.text, fontWeight: '600' }} numberOfLines={1}>{f.name}</Text>
              <Muted>{fileSize(f.size_bytes)}</Muted>
            </Pressable>
          ))}
        </View>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------------------------------------- */

type FleetVehicle = { id: string; rego: string; description: string | null; rego_expiry: string | null };

export function TripsCard({ shiftId, canEdit, odometerRequired = false }: { shiftId: string; canEdit: boolean; odometerRequired?: boolean }) {
  const [trips, setTrips] = useState<Trip[]>([]);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<(typeof TRIP_KINDS)[number]['value']>('to_shift');
  const [picked, setMode] = useState<'km' | 'odo'>('km');
  const mode = odometerRequired ? 'odo' : picked;
  const [fleet, setFleet] = useState<FleetVehicle[]>([]);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [km, setKm] = useState('');
  const [odoStart, setOdoStart] = useState('');
  const [odoEnd, setOdoEnd] = useState('');
  const [vehicle, setVehicle] = useState('Own car');
  const [purpose, setPurpose] = useState('');
  const [minutes, setMinutes] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data } = await supabase.from('mileage').select('id,trip_kind,distance,purpose,vehicle_type,odometer_start,odometer_end,travel_minutes').eq('shift_id', shiftId).order('created_at');
    return (data ?? []) as Trip[];
  }, [shiftId]);
  useEffect(() => {
    let alive = true;
    void load().then((t) => { if (alive) setTrips(t); });
    return () => { alive = false; };
  }, [load]);
  // company vehicles staff can choose (only active ones are visible to staff)
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void supabase.from('vehicles').select('id,rego,description,rego_expiry').order('rego').then(({ data }) => { if (alive) setFleet((data ?? []) as FleetVehicle[]); });
    return () => { alive = false; };
  }, [open]);

  async function save() {
    setBusy(true);
    try {
      await rpc('log_trip', {
        p_shift: shiftId, p_kind: kind,
        p_km: mode === 'km' ? Number(km.replace(',', '.')) : null,
        p_vehicle: vehicleId ? null : vehicle, p_vehicle_id: vehicleId, p_purpose: purpose || null,
        p_odometer_start: mode === 'odo' ? Number(odoStart) : null,
        p_odometer_end: mode === 'odo' ? Number(odoEnd) : null,
        ...(kind !== 'in_shift' && Number(minutes) > 0 ? { p_minutes: Math.round(Number(minutes)) } : {}),
      });
      setKm(''); setOdoStart(''); setOdoEnd(''); setPurpose(''); setMinutes(''); setOpen(false);
      setTrips(await load());
    } catch (e) {
      Alert.alert('Could not save the trip', parseError(e).message);
    } finally {
      setBusy(false);
    }
  }

  function remove(t: Trip) {
    Alert.alert('Remove this trip?', `${Number(t.distance).toFixed(1)} km`, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => {
        try { await rpc('delete_trip', { p_id: t.id }); setTrips(await load()); }
        catch (e) { Alert.alert('Could not remove it', parseError(e).message); }
      } },
    ]);
  }

  const total = trips.reduce((a, t) => a + Number(t.distance), 0);
  const ready = mode === 'km' ? Number(km.replace(',', '.')) > 0 : Number(odoEnd) > Number(odoStart) && odoStart !== '';

  return (
    <Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Label>Travel{trips.length ? ` (${total.toFixed(1)} km)` : ''}</Label>
        {canEdit && !open && <Pressable onPress={() => setOpen(true)} accessibilityRole="button"><Text style={{ color: '#2563eb', fontWeight: '700' }}>+ Log a trip</Text></Pressable>}
      </View>
      {trips.length === 0 && !open && <Muted>Log kilometres driven to the shift, during it with the client, and home.</Muted>}
      {trips.map((t) => (
        <Pressable key={t.id} onLongPress={() => canEdit && remove(t)} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}>
          <Text style={{ color: colors.text, flex: 1 }}>
            {TRIP_KINDS.find((k) => k.value === t.trip_kind)?.label ?? 'Trip'}{t.purpose ? ` · ${t.purpose}` : ''}
          </Text>
          <Text style={{ color: colors.text, fontWeight: '700' }}>{Number(t.distance).toFixed(1)} km{t.travel_minutes ? ` · ${t.travel_minutes} min` : ''}</Text>
        </Pressable>
      ))}
      {trips.length > 0 && canEdit && !open && <Muted>Press and hold a trip to remove it.</Muted>}
      {open && (
        <View style={{ gap: 8, marginTop: 4 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {TRIP_KINDS.map((k) => <Chip key={k.value} label={k.label} on={kind === k.value} onPress={() => setKind(k.value)} />)}
          </View>
          {odometerRequired ? (
            <Muted>Enter the odometer at the start and end of the trip.</Muted>
          ) : (
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Chip label="Distance" on={mode === 'km'} onPress={() => setMode('km')} />
              <Chip label="Odometer" on={mode === 'odo'} onPress={() => setMode('odo')} />
            </View>
          )}
          {mode === 'km' ? (
            <Input value={km} onChangeText={setKm} keyboardType="decimal-pad" placeholder="Kilometres, e.g. 12.5" />
          ) : (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Input value={odoStart} onChangeText={setOdoStart} keyboardType="number-pad" placeholder="Start reading" style={{ flex: 1 }} />
              <Input value={odoEnd} onChangeText={setOdoEnd} keyboardType="number-pad" placeholder="End reading" style={{ flex: 1 }} />
            </View>
          )}
          {kind !== 'in_shift' && (
            <Input value={minutes} onChangeText={(v) => setMinutes(v.replace(/[^0-9]/g, ''))} keyboardType="number-pad" maxLength={3}
              placeholder="Travel time in minutes (optional)" accessibilityLabel="Travel time in minutes" />
          )}
          {fleet.length > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Chip label="My own car" on={!vehicleId} onPress={() => setVehicleId(null)} />
              {fleet.map((v) => {
                const expired = !!v.rego_expiry && v.rego_expiry < new Date().toISOString().slice(0, 10);
                return <Chip key={v.id} label={`${v.rego}${v.description ? ` · ${v.description}` : ''}${expired ? ' (unregistered)' : ''}`} on={vehicleId === v.id} onPress={() => setVehicleId(v.id)} />;
              })}
            </View>
          )}
          {!vehicleId && <Input value={vehicle} onChangeText={setVehicle} placeholder="Vehicle" maxLength={60} />}
          {vehicleId && <Muted>{"Company vehicle trips aren't paid back to you."}</Muted>}
          <Input value={purpose} onChangeText={setPurpose} placeholder="What for (optional), e.g. shopping with the client" maxLength={120} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="Save trip" onPress={() => void save()} loading={busy} disabled={!ready} style={{ flex: 1 }} />
            <Button title="Cancel" kind="outline" onPress={() => setOpen(false)} style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/** Sign-off before ending: the client and/or the worker sign on the phone. */
export function SignOffCard({ shiftId, needClient, needWorker, clientName, workerName, canSign, onChanged }: {
  shiftId: string; needClient: boolean; needWorker: boolean; clientName: string; workerName: string; canSign: boolean;
  onChanged: (missing: number) => void;
}) {
  const [rows, setRows] = useState<SignatureRow[]>([]);
  const [signing, setSigning] = useState<'client' | 'worker' | null>(null);

  const load = useCallback(async () => {
    const { data } = await supabase.from('shift_signatures').select('signer,signer_name,signed_at').eq('shift_id', shiftId);
    return (data ?? []) as SignatureRow[];
  }, [shiftId]);
  useEffect(() => {
    let alive = true;
    void load().then((r) => { if (alive) setRows(r); });
    return () => { alive = false; };
  }, [load]);

  const has = (who: 'client' | 'worker') => rows.find((r) => r.signer === who);
  const missing = (needClient && !has('client') ? 1 : 0) + (needWorker && !has('worker') ? 1 : 0);
  useEffect(() => { onChanged(missing); }, [missing, onChanged]);
  if (!needClient && !needWorker) return null;

  const line = (who: 'client' | 'worker', label: string) => {
    const r = has(who);
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.text, fontWeight: '600' }}>{label}</Text>
          {r ? <Muted>Signed by {r.signer_name} at {formatTime(r.signed_at)}</Muted> : <Muted>Not signed yet</Muted>}
        </View>
        {r ? <Pill text="Signed" tone="ok" /> : <Pill text="Required" tone="warn" />}
        {canSign && <Button title={r ? 'Redo' : 'Sign'} kind={r ? 'outline' : 'primary'} onPress={() => setSigning(who)} />}
      </View>
    );
  };

  return (
    <Card>
      <Label>Sign-off</Label>
      {needClient && line('client', 'Client signature')}
      {needWorker && line('worker', 'Your signature')}
      {!canSign && missing > 0 && <Muted>Signatures are collected at the end of the shift.</Muted>}
      <SignModal
        who={signing}
        shiftId={shiftId}
        defaultName={signing === 'client' ? clientName : workerName}
        onClose={() => setSigning(null)}
        onSaved={async () => { setSigning(null); setRows(await load()); }}
      />
    </Card>
  );
}

function SignModal({ who, shiftId, defaultName, onClose, onSaved }: {
  who: 'client' | 'worker' | null; shiftId: string; defaultName: string; onClose: () => void; onSaved: () => void;
}) {
  return (
    <Modal visible={!!who} animationType="slide" onRequestClose={onClose}>
      {who && <SignForm key={who} who={who} shiftId={shiftId} defaultName={defaultName} onClose={onClose} onSaved={onSaved} />}
    </Modal>
  );
}

function SignForm({ who, shiftId, defaultName, onClose, onSaved }: {
  who: 'client' | 'worker'; shiftId: string; defaultName: string; onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(defaultName);
  const [sig, setSig] = useState<Signature | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!sig) return;
    setBusy(true);
    setError(null);
    try {
      await rpc('sign_shift', { p_shift: shiftId, p_signer: who, p_name: name, p_strokes: sig.strokes, p_width: sig.width, p_height: sig.height });
      onSaved();
    } catch (e) {
      setError(parseError(e).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} scrollEnabled={false} keyboardShouldPersistTaps="handled">
        <H1>{who === 'client' ? 'Client signature' : 'Your signature'}</H1>
        <Muted>{who === 'client' ? 'Hand the phone to the client to confirm the support was delivered.' : 'Sign to confirm the shift details are correct.'}</Muted>
        <Label>Name</Label>
        <Input value={name} onChangeText={setName} placeholder="Full name" maxLength={120} />
        <SignaturePad onChange={setSig} />
        {error && <Banner text={error} />}
        <Button title="Save signature" onPress={() => void save()} loading={busy} disabled={!sig || !name.trim()} />
        <Button title="Cancel" kind="outline" onPress={onClose} />
      </ScrollView>
    </Screen>
  );
}

type Part = { id: string; client_id: string; start_time: string; end_time: string; support_family: string | null; label: string | null };
const familyName = (f: string | null) => (f ? f.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Other support');

/**
 * A shift the office has split into parts (for example personal care, then community access).
 * Read only for staff: it tells them what each part of the visit is for.
 */
export function PartsCard({ shiftId, clients, tz }: { shiftId: string; clients: { id: string; first_name: string; last_name: string }[]; tz: string }) {
  const [parts, setParts] = useState<Part[]>([]);
  useEffect(() => {
    let alive = true;
    void supabase.from('shift_splits').select('id,client_id,start_time,end_time,support_family,label').eq('shift_id', shiftId).order('start_time')
      .then(({ data }) => { if (alive) setParts((data ?? []) as Part[]); });
    return () => { alive = false; };
  }, [shiftId]);
  if (!parts.length) return null;
  const many = new Set(parts.map((p) => p.client_id)).size > 1;
  const nameOf = (id: string) => { const c = clients.find((x) => x.id === id); return c ? `${c.first_name} ${c.last_name}` : 'Client'; };
  return (
    <Card>
      <Label>Parts of this shift</Label>
      <Muted>The visit has different kinds of support at different times.</Muted>
      {parts.map((p) => (
        <View key={p.id} style={{ flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 6, borderTopWidth: 1, borderTopColor: '#e6ebf2' }}>
          <Text style={{ color: colors.text, fontWeight: '700', fontVariant: ['tabular-nums'], minWidth: 96 }}>{formatTime(p.start_time, tz)}-{formatTime(p.end_time, tz)}</Text>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.text }}>{p.label || familyName(p.support_family)}</Text>
            {(many || (p.label && p.support_family)) && <Muted>{[many ? nameOf(p.client_id) : '', p.label && p.support_family ? familyName(p.support_family) : ''].filter(Boolean).join(' · ')}</Muted>}
          </View>
        </View>
      ))}
    </Card>
  );
}

/* ---------------------------------------------------------------------------------------------- */

type Awake = { id: string; started_at: string; ended_at: string; note: string | null; status: 'pending' | 'approved' | 'declined'; decision_note: string | null };

/** "HH:MM" inside the sleepover, as an instant. Times before the start are the next morning. */
function inShift(start: string, hhmm: string, tz: string): string | null {
  const m = /^(\d{1,2}):?(\d{2})$/.exec(hhmm.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const [h0, m0] = formatTime(start, tz).split(':').map(Number);
  const diff = (((Number(m[1]) * 60 + Number(m[2])) - (h0 * 60 + m0)) % 1440 + 1440) % 1440;
  return new Date(new Date(start).getTime() + diff * 60_000).toISOString();
}

/**
 * Sleepover: time you were woken and had to work. The office approves it and it's paid at the
 * hourly rate on top of the sleepover allowance.
 */
export function AwakeCard({ shiftId, start, end, tz, canAdd }: { shiftId: string; start: string; end: string; tz: string; canAdd: boolean }) {
  const [rows, setRows] = useState<Awake[]>([]);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data } = await supabase.from('shift_awake').select('id,started_at,ended_at,note,status,decision_note').eq('shift_id', shiftId).order('started_at');
    return (data ?? []) as Awake[];
  }, [shiftId]);
  useEffect(() => {
    let alive = true;
    void load().then((r) => { if (alive) setRows(r); });
    return () => { alive = false; };
  }, [load]);

  async function save() {
    const s = inShift(start, from, tz);
    let e = inShift(start, to, tz);
    if (!s || !e) return Alert.alert('Check the times', 'Use 24-hour times like 02:15.');
    if (new Date(e) <= new Date(s)) e = new Date(new Date(e).getTime() + 86_400_000).toISOString();
    setBusy(true);
    try {
      await rpc('log_awake', { p_shift: shiftId, p_start: s, p_end: e, p_note: note.trim() || null, p_caregiver: null });
      setFrom(''); setTo(''); setNote(''); setOpen(false);
      setRows(await load());
    } catch (err) {
      Alert.alert('Could not save', parseError(err).message);
    } finally { setBusy(false); }
  }

  async function remove(id: string) {
    try { await rpc('remove_awake', { p_id: id }); setRows(await load()); }
    catch (err) { Alert.alert('Could not remove', parseError(err).message); }
  }

  const tone = { pending: 'warn', approved: 'ok', declined: 'muted' } as const;
  return (
    <Card>
      <Label>Awake time</Label>
      {rows.length === 0 && !open && <Muted>Woken up and had to help? Log it here. Once the office approves it, it&apos;s paid at your hourly rate on top of the sleepover.</Muted>}
      {rows.map((a) => (
        <View key={a.id} style={{ gap: 2, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: '#eef2f7' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ color: colors.text, fontWeight: '700' }}>{formatTime(a.started_at, tz)}-{formatTime(a.ended_at, tz)}</Text>
            <Pill text={a.status === 'pending' ? 'Waiting for the office' : a.status === 'approved' ? 'Approved' : 'Declined'} tone={tone[a.status]} />
            {a.status === 'pending' && (
              <Pressable onPress={() => Alert.alert('Remove this awake time?', undefined, [{ text: 'Keep' }, { text: 'Remove', style: 'destructive', onPress: () => void remove(a.id) }])}
                accessibilityRole="button" accessibilityLabel="Remove awake time" style={{ marginLeft: 'auto', padding: 4 }}>
                <Text style={{ color: colors.danger, fontWeight: '600' }}>Remove</Text>
              </Pressable>
            )}
          </View>
          {a.note ? <Muted>{a.note}</Muted> : null}
          {a.decision_note ? <Muted>Office: {a.decision_note}</Muted> : null}
        </View>
      ))}
      {open ? (
        <View style={{ gap: 8, marginTop: 6 }}>
          <Muted>Between {formatTime(start, tz)} and {formatTime(end, tz)}, 24-hour time.</Muted>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Input value={from} onChangeText={setFrom} placeholder="From 02:15" keyboardType="numbers-and-punctuation" accessibilityLabel="Awake from" style={{ flex: 1 }} />
            <Input value={to} onChangeText={setTo} placeholder="To 03:00" keyboardType="numbers-and-punctuation" accessibilityLabel="Awake until" style={{ flex: 1 }} />
          </View>
          <Input value={note} onChangeText={setNote} placeholder="What happened (optional)" maxLength={500} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="Cancel" kind="outline" onPress={() => setOpen(false)} style={{ flex: 1 }} />
            <Button title="Save" onPress={() => void save()} loading={busy} disabled={!from || !to} style={{ flex: 1 }} />
          </View>
        </View>
      ) : canAdd && <Button title="Log awake time" kind="outline" onPress={() => setOpen(true)} style={{ marginTop: 6 }} />}
    </Card>
  );
}
