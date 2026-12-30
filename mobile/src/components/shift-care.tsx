import { useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { Banner, Button, Card, H1, Input, Label, Muted, Pill, Screen, colors } from '@/components/ui';
import { useSession } from '@/hooks/use-session';
import { formatTime } from '@/lib/format';
import { parseError, rpc, supabase } from '@/lib/supabase';

/* ---------------------------------------------------------------- what the office wrote about a client */

export type InfoEntry = { client_id: string; body: string; updated_at: string; client_info_headings: { label: string; section: 'need_to_know' | 'good_to_know'; sort: number } | null };
export const infoSection = (info: InfoEntry[], key: 'need_to_know' | 'good_to_know') =>
  info.filter((e) => e.client_info_headings?.section === key).sort((a, b) => a.client_info_headings!.sort - b.client_info_headings!.sort);

export function InfoItem({ entry }: { entry: InfoEntry }) {
  const [now] = useState(() => Date.now());
  const fresh = now - new Date(entry.updated_at).getTime() < 7 * 86400000;
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <Text style={{ color: colors.text, fontWeight: '700', fontSize: 13 }}>{entry.client_info_headings!.label}</Text>
        {fresh && <Pill text="Updated this week" tone="brand" />}
      </View>
      <Text style={{ color: colors.text, lineHeight: 20 }}>{entry.body}</Text>
    </View>
  );
}

export type Brief = { id: string; name: string; allergies: string[]; need: InfoEntry[]; general?: string };

/** Read before the shift starts, one section per client. */
export function NeedToKnowModal({ briefs, visible, busy, error, onRead, onClose }: { briefs: Brief[]; visible: boolean; busy: boolean; error: string | null; onRead: () => void; onClose: () => void }) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <Screen>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
          <H1>Before you start</H1>
          <Muted>Read this about {briefs.length === 1 ? briefs[0].name : 'everyone on this shift'}.</Muted>
          {briefs.map((b) => (
            <Card key={b.id}>
              <Text style={{ fontSize: 17, fontWeight: '700', color: colors.text }}>{b.name}</Text>
              {b.allergies.length > 0 && <Banner tone="danger" text={`Allergies: ${b.allergies.join(', ')}`} />}
              {b.need.length > 0 && (
                <View style={{ borderLeftWidth: 4, borderLeftColor: colors.warn, borderRadius: 10, backgroundColor: `${colors.warn}14`, padding: 12, gap: 10 }}>
                  {b.need.map((e) => <InfoItem key={e.client_info_headings!.label} entry={e} />)}
                </View>
              )}
              {b.general && <View style={{ marginTop: 4 }}><Label>General information</Label><Text style={{ color: colors.text, lineHeight: 20 }}>{b.general}</Text></View>}
              {!b.allergies.length && !b.need.length && !b.general && <Muted>Nothing recorded for {b.name}.</Muted>}
            </Card>
          ))}
          {error && <Banner text={error} />}
          <Button title="I have read this, start shift" onPress={onRead} loading={busy} />
          <Button title="Not yet" kind="outline" onPress={onClose} disabled={busy} />
        </ScrollView>
      </Screen>
    </Modal>
  );
}

/* ---------------------------------------------------------------- care plans */

type Entry = { id?: string; outcome: 'done' | 'not_done' | null; progress?: number | null; note: string | null; at: string; by: string | null };
type CareTask = { id: string; name: string; description: string | null; times: string[]; mandatory: boolean; allow_multiple: boolean; goal: string; colour: string; entries: Entry[] };
type Strategy = { id: string; name: string; description: string | null; entry: { rating: number; note: string | null; at: string; by: string | null } | null };
type CareGoal = { id: string; name: string; description: string | null; colour: string; tracking: 'none' | 'percent' | 'per_shift'; comment_required: boolean; progress: number; focus: string; entry: Entry | null; strategies?: Strategy[] };
export type CarePlan = { client_id: string; plan_id: string; title: string; tasks: CareTask[]; goals: CareGoal[] };

type Question = { key: string; label: string; type: 'text' | 'yes_no' | 'number' | 'choice'; required: boolean; options?: string[] };
export type SiteForm = { id: string | null; title: string; mandatory: boolean; questions: Question[]; added_later: boolean; response: { answers: { key: string; label: string; value: string }[]; by: string | null; at: string } | null };

/** Care plans and facility forms for a shift. An older database simply has none. */
export async function fetchCare(shiftId: string): Promise<{ plans: CarePlan[]; forms: SiteForm[] }> {
  const [plans, forms] = await Promise.all([supabase.rpc('shift_care', { p_shift: shiftId }), supabase.rpc('shift_forms', { p_shift: shiftId })]);
  return { plans: (plans.data ?? []) as CarePlan[], forms: (forms.data ?? []) as SiteForm[] };
}
export const requiredLeft = (plans: CarePlan[], forms: SiteForm[]) => ({
  tasks: plans.flatMap((p) => p.tasks).filter((t) => t.mandatory && t.entries.length === 0).length,
  forms: forms.filter((f) => f.mandatory && !f.response).length,
});

const Choice = ({ label, on, onPress, disabled }: { label: string; on: boolean; onPress: () => void; disabled?: boolean }) => (
  <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ selected: on, disabled }}
    style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12, borderWidth: 1.5, borderColor: on ? colors.text : 'rgba(15,23,42,0.18)', backgroundColor: on ? colors.text : '#fff', opacity: disabled ? 0.5 : 1 }}>
    <Text style={{ color: on ? '#fff' : colors.text, fontWeight: '600' }}>{label}</Text>
  </Pressable>
);

export function CarePlanCard({ shiftId, plan, clientName, canRecord, onChanged }: { shiftId: string; plan: CarePlan; clientName: string; canRecord: boolean; onChanged: () => Promise<void> }) {
  const goals = plan.goals.filter((g) => g.tracking !== 'none' || !!g.strategies?.length);
  const [open, setOpen] = useState(false);
  const done = plan.tasks.filter((t) => t.entries.length > 0).length;
  if (!plan.tasks.length && !plan.goals.length) return null;
  return (
    <Card>
      <Label>{clientName === 'the client' ? 'Care plan' : `${clientName}'s care plan`}</Label>
      {plan.tasks.length > 0 && <Muted>{done} of {plan.tasks.length} task{plan.tasks.length === 1 ? '' : 's'} recorded</Muted>}
      {plan.tasks.map((t) => <TaskRow key={t.id} shiftId={shiftId} task={t} canRecord={canRecord} onChanged={onChanged} />)}
      {goals.length > 0 && <View style={{ marginTop: 8 }}><Label>Goal progress</Label></View>}
      {goals.map((g) => <GoalRow key={g.id} shiftId={shiftId} goal={g} canRecord={canRecord} onChanged={onChanged} />)}
      {plan.goals.length > 0 && (
        <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" style={{ paddingVertical: 8 }}><Muted>{open ? 'Hide' : 'See'} what {clientName} is working towards</Muted></Pressable>
      )}
      {open && plan.goals.map((g) => (
        <View key={g.id} style={{ borderLeftWidth: 4, borderLeftColor: g.colour, paddingLeft: 10, marginBottom: 6 }}>
          <Muted>{g.focus}</Muted><Text style={{ color: colors.text, fontWeight: '700' }}>{g.name}</Text>{g.description && <Text style={{ color: colors.text }}>{g.description}</Text>}
        </View>
      ))}
      {!canRecord && plan.tasks.length > 0 && done === 0 && <Muted>Start the shift to record these.</Muted>}
    </Card>
  );
}

function useSave(onChanged: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (fn: string, args: Record<string, unknown>) => {
    setBusy(true); setError(null);
    try { await rpc(fn, args); await onChanged(); return true; }
    catch (e) { setError(parseError(e).message); return false; }
    finally { setBusy(false); }
  };
  return { busy, error, save };
}

function TaskRow({ shiftId, task: t, canRecord, onChanged }: { shiftId: string; task: CareTask; canRecord: boolean; onChanged: () => Promise<void> }) {
  const { org, me } = useSession();
  const { busy, error, save } = useSave(onChanged);
  const [why, setWhy] = useState<string | null>(null);
  const record = async (outcome: string | null, note: string | null = null) => { if (await save('record_care_task', { p_shift: shiftId, p_task: t.id, p_outcome: outcome, p_note: note })) setWhy(null); };
  const answered = t.entries.length > 0;
  const ask = canRecord && (!answered || t.allow_multiple);
  return (
    <View style={{ borderLeftWidth: 4, borderLeftColor: t.colour, paddingLeft: 10, paddingVertical: 8, gap: 6 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Text style={{ color: colors.text, fontWeight: '700', flexShrink: 1 }}>{t.name}</Text>
        {t.mandatory && !answered && <Pill text="Required" tone="warn" />}
        {t.allow_multiple && t.entries.length > 1 && <Pill text={`${t.entries.length} times`} tone="ok" />}
      </View>
      {t.description && <Text style={{ color: colors.text, lineHeight: 20 }}>{t.description}</Text>}
      {t.entries.map((e, i) => (
        <Text key={e.id ?? i} style={{ color: e.outcome === 'done' ? colors.ok : colors.warn, fontWeight: '600' }}>
          {e.outcome === 'done' ? 'Done' : 'Not done'} at {formatTime(e.at, org.timezone)}{e.by && e.by !== me?.name ? ` by ${e.by}` : ''}{e.note ? `: ${e.note}` : ''}
        </Text>
      ))}
      {ask && why === null && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Choice label={answered ? 'Done again' : 'Done'} on={false} disabled={busy} onPress={() => void record('done')} />
          <Choice label="Could not do it" on={false} disabled={busy} onPress={() => setWhy('')} />
        </View>
      )}
      {ask && why !== null && (
        <View style={{ gap: 8 }}>
          <Input value={why} onChangeText={setWhy} placeholder="Why could it not be done?" accessibilityLabel={`Why ${t.name} could not be done`} maxLength={500} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Choice label="Save reason" on={!!why.trim()} disabled={busy || !why.trim()} onPress={() => void record('not_done', why)} />
            <Choice label="Back" on={false} disabled={busy} onPress={() => setWhy(null)} />
          </View>
        </View>
      )}
      {canRecord && answered && !t.allow_multiple && t.entries[0].by === me?.name && (
        <Pressable onPress={() => void record(null)} disabled={busy} accessibilityRole="button" accessibilityLabel={`Change answer for ${t.name}`} style={{ paddingVertical: 6 }}><Muted>Change answer</Muted></Pressable>
      )}
      {error && <Banner text={error} />}
    </View>
  );
}

function GoalRow({ shiftId, goal: g, canRecord, onChanged }: { shiftId: string; goal: CareGoal; canRecord: boolean; onChanged: () => Promise<void> }) {
  const { org } = useSession();
  const { busy, error, save } = useSave(onChanged);
  const [editing, setEditing] = useState(false);
  const [percent, setPercent] = useState(g.progress);
  const [worked, setWorked] = useState<boolean | null>(g.entry?.outcome ? g.entry.outcome === 'done' : null);
  const [note, setNote] = useState(g.entry?.note ?? '');
  const result = g.entry && (g.tracking === 'percent' ? `${g.entry.progress}%` : g.entry.outcome === 'done' ? 'Worked on' : 'Not worked on');
  const ready = (g.tracking === 'percent' || worked !== null) && (!g.comment_required || !!note.trim());
  const submit = async () => {
    if (await save('record_care_goal', { p_shift: shiftId, p_goal: g.id, p_progress: g.tracking === 'percent' ? percent : null, p_achieved: g.tracking === 'per_shift' ? worked : null, p_note: note.trim() || null })) setEditing(false);
  };
  return (
    <View style={{ borderLeftWidth: 4, borderLeftColor: g.colour, paddingLeft: 10, paddingVertical: 8, gap: 8 }}>
      <Text style={{ color: colors.text, fontWeight: '700' }}>{g.name}</Text>
      {g.tracking === 'percent' && !editing && (
        <View accessibilityLabel={`${g.progress} percent`} style={{ height: 8, borderRadius: 4, backgroundColor: 'rgba(15,23,42,0.1)', overflow: 'hidden' }}><View style={{ width: `${g.progress}%`, height: 8, backgroundColor: g.colour }} /></View>
      )}
      {g.entry && !editing && <Text style={{ color: colors.text }}>{result} at {formatTime(g.entry.at, org.timezone)}{g.entry.note ? `: ${g.entry.note}` : ''}</Text>}
      {canRecord && !editing && g.tracking !== 'none' && <View style={{ flexDirection: 'row' }}><Choice label={g.entry ? 'Change' : 'Record progress'} on={false} onPress={() => setEditing(true)} /></View>}
      {canRecord && editing && (
        <>
          {g.tracking === 'percent' ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Choice label="- 5" on={false} disabled={percent <= 0} onPress={() => setPercent(Math.max(0, percent - 5))} />
              <Text style={{ color: colors.text, fontSize: 20, fontWeight: '800', minWidth: 62, textAlign: 'center' }}>{percent}%</Text>
              <Choice label="+ 5" on={false} disabled={percent >= 100} onPress={() => setPercent(Math.min(100, percent + 5))} />
            </View>
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}><Choice label="Worked on it" on={worked === true} onPress={() => setWorked(true)} /><Choice label="Not this shift" on={worked === false} onPress={() => setWorked(false)} /></View>
          )}
          <Input value={note} onChangeText={setNote} multiline placeholder={g.comment_required ? 'What happened? (needed)' : 'What happened? (optional)'} accessibilityLabel={`Comment for ${g.name}`} maxLength={2000} />
          <Button title="Save progress" onPress={() => void submit()} loading={busy} disabled={!ready} />
          <Button title="Cancel" kind="outline" onPress={() => setEditing(false)} disabled={busy} />
        </>
      )}
      {error && <Banner text={error} />}
      {g.strategies?.map((s) => <StrategyRow key={s.id} shiftId={shiftId} strategy={s} canRecord={canRecord} onChanged={onChanged} />)}
    </View>
  );
}

const RATED = ['', 'Did not help', 'Helped a little', 'Helped', 'Worked well', 'Worked very well'];
/** One to five stars for how well a strategy went this shift. Pressing the same star again takes the rating away. */
function StrategyRow({ shiftId, strategy: s, canRecord, onChanged }: { shiftId: string; strategy: Strategy; canRecord: boolean; onChanged: () => Promise<void> }) {
  const { org } = useSession();
  const { busy, error, save } = useSave(onChanged);
  const [note, setNote] = useState<string | null>(null);
  const rating = s.entry?.rating ?? 0;
  const rate = (n: number | null, text = s.entry?.note ?? null) => save('record_care_strategy', { p_shift: shiftId, p_strategy: s.id, p_rating: n, p_note: text?.trim() || null });
  if (!canRecord && !s.entry) return <View><Text style={{ color: colors.text }}>{s.name}</Text>{s.description && <Muted>{s.description}</Muted>}</View>;
  return (
    <View style={{ gap: 4, paddingTop: 6 }}>
      <Muted>Strategy</Muted>
      <Text style={{ color: colors.text, fontWeight: '600' }}>{s.name}</Text>
      {s.description && <Text style={{ color: colors.text, lineHeight: 20 }}>{s.description}</Text>}
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }} accessibilityLabel={`How well ${s.name} went`}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable key={n} disabled={!canRecord || busy} onPress={() => void rate(n === rating ? null : n)} accessibilityRole="button" accessibilityState={{ selected: n === rating, disabled: !canRecord || busy }} accessibilityLabel={`${n} star${n === 1 ? '' : 's'}, ${RATED[n].toLowerCase()}, for ${s.name}`}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: 28, lineHeight: 34, color: n <= rating ? '#d97706' : 'rgba(15,23,42,0.28)' }}>{n <= rating ? '★' : '☆'}</Text>
          </Pressable>
        ))}
      </View>
      {rating > 0 && <Muted>{RATED[rating]}{s.entry?.at ? ` at ${formatTime(s.entry.at, org.timezone)}` : ''}{s.entry?.note ? `: ${s.entry.note}` : ''}</Muted>}
      {canRecord && rating > 0 && note === null && <Pressable onPress={() => setNote(s.entry?.note ?? '')} accessibilityRole="button" style={{ minHeight: 40, justifyContent: 'center' }}><Muted>{s.entry?.note ? 'Change note' : 'Add a note'}</Muted></Pressable>}
      {note !== null && (
        <View style={{ gap: 8 }}>
          <Input value={note} onChangeText={setNote} multiline placeholder="What worked, or what got in the way?" accessibilityLabel={`Note for ${s.name}`} maxLength={2000} />
          <View style={{ flexDirection: 'row', gap: 8 }}><Choice label="Save note" on disabled={busy} onPress={() => void rate(rating, note).then((ok) => { if (ok) setNote(null); })} /><Choice label="Back" on={false} disabled={busy} onPress={() => setNote(null)} /></View>
        </View>
      )}
      {error && <Banner text={error} />}
    </View>
  );
}

/* ---------------------------------------------------------------- facility forms */

export function FacilityFormsCard({ shiftId, forms, canFill, onChanged }: { shiftId: string; forms: SiteForm[]; canFill: boolean; onChanged: () => Promise<void> }) {
  const { org } = useSession();
  const [open, setOpen] = useState<SiteForm | null>(null);
  if (!forms.length) return null;
  return (
    <Card>
      <Label>Forms for this facility</Label>
      {forms.map((f, i) => (
        <View key={f.id ?? `old-${i}`} style={{ gap: 6, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderColor: colors.border }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <Text style={{ color: colors.text, fontWeight: '700', flexShrink: 1 }}>{f.title}</Text>
            {f.mandatory && !f.response && <Pill text="Required" tone="warn" />}
            {f.added_later && !f.response && <Pill text="New" tone="brand" />}
            {f.response && <Pill text="Filled in" tone="ok" />}
          </View>
          {f.response && <Muted>{f.response.by ?? 'Staff'} at {formatTime(f.response.at, org.timezone)}</Muted>}
          {canFill && f.id && <Button title={f.response ? 'Change answers' : 'Fill in'} kind={f.response ? 'outline' : 'primary'} onPress={() => setOpen(f)} />}
        </View>
      ))}
      {!canFill && forms.some((f) => !f.response) && <Muted>Start the shift to fill these in.</Muted>}
      <Modal visible={!!open} animationType="slide" onRequestClose={() => setOpen(null)}>
        {open && <FillForm key={open.id} shiftId={shiftId} form={open} onClose={() => setOpen(null)} onChanged={onChanged} />}
      </Modal>
    </Card>
  );
}

function FillForm({ shiftId, form, onClose, onChanged }: { shiftId: string; form: SiteForm; onClose: () => void; onChanged: () => Promise<void> }) {
  const { busy, error, save } = useSave(onChanged);
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries((form.response?.answers ?? []).map((a) => [a.key, a.value])));
  const set = (key: string, value: string) => setV((x) => ({ ...x, [key]: value }));
  const missing = form.questions.filter((q) => q.required && !(v[q.key] ?? '').trim()).length;
  const badNumber = form.questions.some((q) => q.type === 'number' && (v[q.key] ?? '').trim() !== '' && !Number.isFinite(Number(v[q.key])));
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
        <H1>{form.title}</H1>
        {form.questions.map((q) => (
          <Card key={q.key}>
            <Label>{q.label}{q.required ? '' : ' (optional)'}</Label>
            {q.type === 'yes_no' || q.type === 'choice' ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {(q.type === 'yes_no' ? [['yes', 'Yes'], ['no', 'No']] : (q.options ?? []).map((o) => [o, o])).map(([value, label]) => <Choice key={value} label={label} on={v[q.key] === value} onPress={() => set(q.key, v[q.key] === value ? '' : value)} />)}
              </View>
            ) : (
              <Input value={v[q.key] ?? ''} onChangeText={(t) => set(q.key, t)} multiline={q.type === 'text'} keyboardType={q.type === 'number' ? 'decimal-pad' : 'default'} accessibilityLabel={q.label} maxLength={4000} />
            )}
          </Card>
        ))}
        {error && <Banner text={error} />}
        {badNumber && <Banner tone="warn" text="Use only digits where a number is asked for." />}
        {missing > 0 && <Muted>{missing} question{missing === 1 ? '' : 's'} still to answer.</Muted>}
        <Button title="Save form" loading={busy} disabled={missing > 0 || badNumber} onPress={() => void save('submit_shift_form', { p_shift: shiftId, p_form: form.id, p_answers: v }).then((ok) => { if (ok) onClose(); })} />
        <Button title="Close" kind="outline" disabled={busy} onPress={onClose} />
      </ScrollView>
    </Screen>
  );
}
