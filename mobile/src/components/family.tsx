import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Image, Linking, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card, Glass, Muted, Pill, TypeTag, colors, readableOn } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { addMonth, familyApi, monthCells, monthName, spanLabel, whenLabel, type Visit, type VisitFile } from '@/lib/family';
import { formatDay, formatTime, localDate } from '@/lib/format';
import { parseError, supabase } from '@/lib/supabase';

/** A database message as a sentence. */
export function say(e: unknown): string {
  const m = parseError(e).message.trim();
  return m ? m[0].toUpperCase() + m.slice(1) + (/[.!?]$/.test(m) ? '' : '.') : 'Something went wrong. Try again.';
}

export function Avatar({ name, photo, size = 40 }: { name: string; photo?: string | null; size?: number }) {
  const { org } = useSession();
  const [broken, setBroken] = useState<string | null>(null);
  const p = name.trim().split(/\s+/);
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: org.brandColor, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#fff' }}>
      {photo && broken !== photo ? <Image source={{ uri: photo }} style={{ width: size, height: size }} onError={() => setBroken(photo)} accessibilityLabel={name} />
        : <Text style={{ color: readableOn(org.brandColor), fontSize: size * 0.36, fontWeight: '800' }}>{((p[0]?.[0] ?? '?') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase()}</Text>}
    </View>
  );
}

export function Chip({ label, on, onPress, colour }: { label: string; on: boolean; onPress: () => void; colour?: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: on ? colors.text : '#cbd5e1', backgroundColor: on ? colors.text : '#fff' }}>
      {colour && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colour }} />}
      <Text style={{ color: on ? '#fff' : colors.text, fontSize: 14, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

/** Top of every family tab: whose care this is, a switcher when there is more than one person, and notifications. */
export function FamilyHeader() {
  const router = useRouter();
  const { home, client, pick } = useFamily();
  const { org } = useSession();
  const [open, setOpen] = useState(false);
  const many = (home?.clients.length ?? 0) > 1, unread = home?.unread ?? 0;
  return (
    <SafeAreaView edges={['top']} style={{ backgroundColor: '#eef3fa' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 }}>
        <Pressable disabled={!many} onPress={() => setOpen(true)} accessibilityRole={many ? 'button' : undefined} accessibilityLabel={many ? `Showing ${client?.first_name}. Switch person` : undefined} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
          {client && <Avatar name={`${client.first_name} ${client.last_name}`} photo={client.photo} />}
          <View style={{ flexShrink: 1 }}>
            <Text numberOfLines={1} style={{ fontSize: 18, fontWeight: '800', color: colors.text }}>{client ? `${client.first_name} ${client.last_name}` : org.name}{many ? '  ▾' : ''}</Text>
            <Muted>{org.name}</Muted>
          </View>
        </Pressable>
        <Pressable onPress={() => router.push('/family/notifications')} accessibilityRole="button" accessibilityLabel={unread ? `Notifications, ${unread} new` : 'Notifications'} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontSize: 22 }}>{'\u{1F514}'}</Text>
          {unread > 0 && <View style={{ position: 'absolute', top: 2, right: 0, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#fff', fontSize: 11, fontWeight: '800' }}>{unread > 9 ? '9+' : unread}</Text></View>}
        </Pressable>
      </View>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable onPress={() => setOpen(false)} accessibilityLabel="Close" style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(11,18,32,0.45)' }}>
          <View style={{ backgroundColor: colors.card, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, paddingBottom: 36, gap: 8, maxHeight: '75%' }}>
            <Text style={{ fontSize: 18, fontWeight: '800', color: colors.text, marginBottom: 6 }}>Whose visits?</Text>
            <ScrollView>{home?.clients.map((c) => (
              <Pressable key={c.id} accessibilityRole="button" accessibilityLabel={`${c.first_name} ${c.last_name}`} onPress={() => { pick(c.id); setOpen(false); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 }}>
                <Avatar name={`${c.first_name} ${c.last_name}`} photo={c.photo} size={44} />
                <View style={{ flex: 1 }}><Text style={{ fontSize: 16, fontWeight: '700', color: colors.text }}>{c.first_name} {c.last_name}</Text>{c.relationship && <Muted>You are their {c.relationship.toLowerCase()}</Muted>}</View>
                {c.id === client?.id && <Text style={{ color: org.brandColor, fontSize: 18, fontWeight: '800' }}>✓</Text>}
              </Pressable>))}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

export function WhenPill({ visit }: { visit: Visit }) {
  const { org } = useSession();
  if (visit.state === 'cancelled') return <Pill text="Cancelled" tone="danger" />;
  return <Pill text={whenLabel(visit, org.timezone)} tone={visit.state === 'now' ? 'ok' : visit.state === 'upcoming' ? 'brand' : 'muted'} />;
}

const isImage = (f: VisitFile) => f.mime.startsWith('image/');
/** Private files are opened with links that last an hour. */
export async function openFile(f: VisitFile, save = false) {
  const { data, error } = await supabase.storage.from('shift-files').createSignedUrl(f.path, 3600, save ? { download: f.name } : undefined);
  if (error || !data) return Alert.alert('Could not open the file', 'It may no longer be shared with you.');
  await Linking.openURL(data.signedUrl).catch(() => Alert.alert('Could not open the file'));
}

/** Photos from a visit: swipe through them, tap one to see it full screen. */
export function Photos({ files }: { files: VisitFile[] }) {
  const photos = useMemo(() => files.filter(isImage), [files]);
  const key = photos.map((p) => p.path).join('|');
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState(0);
  const [full, setFull] = useState<VisitFile | null>(null);
  useEffect(() => {
    if (!key) return;
    let alive = true;
    void supabase.storage.from('shift-files').createSignedUrls(key.split('|'), 3600).then(({ data }) => {
      if (!alive) return;
      const got = Object.fromEntries((data ?? []).flatMap((d) => (d.signedUrl && d.path ? [[d.path, d.signedUrl]] : [])));
      setUrls(got); setFailed(Object.keys(got).length === 0);
    });
    return () => { alive = false; };
  }, [key]);
  if (!photos.length) return null;
  if (failed) return <Muted>The photos could not be loaded.</Muted>;
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ borderRadius: 16, overflow: 'hidden', backgroundColor: '#e2e8f0' }}>
      <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} scrollEventThrottle={64} onScroll={(e) => width && setAt(Math.round(e.nativeEvent.contentOffset.x / width))}>
        {photos.map((p, i) => <Pressable key={p.id} onPress={() => setFull(p)} accessibilityRole="imagebutton" accessibilityLabel={`Photo ${i + 1} of ${photos.length}`} style={{ width: width || 1, height: 220 }}>{urls[p.path] && <Image source={{ uri: urls[p.path] }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />}</Pressable>)}
      </ScrollView>
      {photos.length > 1 && <View style={{ position: 'absolute', right: 10, top: 10, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: 'rgba(11,18,32,0.65)' }}><Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>{at + 1} / {photos.length}</Text></View>}
      <Modal visible={!!full} animationType="fade" onRequestClose={() => setFull(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#0b1220', padding: 16, gap: 12 }}>
          {full && urls[full.path] && <Image source={{ uri: urls[full.path] }} style={{ flex: 1 }} resizeMode="contain" accessibilityLabel="Photo" />}
          <View style={{ flexDirection: 'row', gap: 10 }}><Button title="Save" onPress={() => full && void openFile(full, true)} style={{ flex: 1 }} /><Button title="Close" kind="outline" onPress={() => setFull(null)} style={{ flex: 1, backgroundColor: '#fff' }} /></View>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

function Note({ note }: { note: Visit['notes'][number] }) {
  const { org } = useSession();
  const [open, setOpen] = useState(false);
  const long = note.text.length > 160;
  return (
    <View style={{ borderLeftWidth: 3, borderLeftColor: `${org.brandColor}66`, paddingLeft: 10, gap: 2 }}>
      <Text style={{ color: colors.text, lineHeight: 21 }}>
        {long && !open ? `${note.text.slice(0, 150).trimEnd()}… ` : note.text}
        {long && <Text accessibilityRole="button" onPress={() => setOpen(!open)} style={{ color: colors.muted, fontWeight: '700' }}>{open ? ' less' : 'more'}</Text>}
      </Text>
      <Muted>{note.by ? `${note.by}, ` : ''}{formatTime(note.at, org.timezone)}</Muted>
    </View>
  );
}
export function Notes({ notes, first }: { notes: Visit['notes']; first?: number }) {
  return <>{(first ? notes.slice(0, first) : notes).map((n, i) => <Note key={i} note={n} />)}{first && notes.length > first ? <Muted>{notes.length - first} more in the details</Muted> : null}</>;
}

export const staffNames = (v: Visit) => v.staff.map((s) => s.name).join(', ') || (v.state === 'cancelled' ? 'No staff' : 'Staff to be confirmed');

export function Thanks({ visit, clientId }: { visit: Visit; clientId: string }) {
  const [on, setOn] = useState(visit.thanked);
  async function toggle() {
    setOn(!on);
    try { await familyApi.thank(clientId, visit.id, !on); } catch (e) { setOn(on); Alert.alert('Could not send that', say(e)); }
  }
  return (
    <Pressable onPress={() => void toggle()} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={on ? 'Thanks sent. Take it back' : 'Say thanks'} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingRight: 10 }}>
      <Text style={{ fontSize: 18, color: on ? colors.danger : colors.muted }}>{on ? '♥' : '♡'}</Text><Text style={{ color: colors.text, fontWeight: '700' }}>{on ? 'Thanked' : 'Say thanks'}</Text>
    </Pressable>
  );
}

/** One visit in the timeline. */
export function VisitCard({ visit, clientId, canAsk }: { visit: Visit; clientId: string; canAsk: boolean }) {
  const router = useRouter();
  const { org } = useSession();
  const open = () => router.push(`/family/visit/${visit.id}`);
  const off = visit.state === 'cancelled', ticked = visit.tasks.filter((t) => t.done).length, other = visit.files.filter((f) => !isImage(f)).length;
  return (
    <Card>
      <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={`${formatDay(visit.start_time, org.timezone)}, ${staffNames(visit)}. View details`} style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Avatar name={visit.staff[0]?.name ?? '?'} photo={visit.staff[0]?.photo} size={46} />
          <View style={{ flex: 1 }}>
            <Text numberOfLines={2} style={{ fontSize: 16, fontWeight: '800', color: colors.text }}>{staffNames(visit)}</Text>
            <Text style={{ color: colors.text, textDecorationLine: off ? 'line-through' : 'none' }}>{spanLabel(visit.start_time, visit.end_time, org.timezone)}</Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <WhenPill visit={visit} />
          {visit.type && <TypeTag name={visit.type} colour={visit.colour ?? '#64748b'} />}
          {visit.request && <Pill text={visit.request.kind === 'cancel' ? 'Cancellation requested' : 'Change requested'} tone="warn" />}
        </View>
        {visit.address && <Muted>{visit.address}</Muted>}
      </Pressable>
      <Photos files={visit.files} />
      <Notes notes={visit.notes} first={1} />
      {visit.state === 'done' && visit.tasks.length > 0 && <Muted>{ticked} of {visit.tasks.length} tasks done</Muted>}
      {other > 0 && <Muted>{other} file{other === 1 ? '' : 's'} attached</Muted>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, borderTopWidth: 1, borderColor: 'rgba(15,23,42,0.07)', marginTop: 4 }}>
        {visit.state === 'done' && <Thanks key={String(visit.thanked)} visit={visit} clientId={clientId} />}
        {canAsk && !off && <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/family/request', params: { kind: 'message', shift: visit.id } })} style={{ minHeight: 44, justifyContent: 'center', paddingRight: 10 }}><Text style={{ color: colors.text, fontWeight: '700' }}>{'\u{1F4AC}'} Ask</Text></Pressable>}
        <Pressable accessibilityRole="button" onPress={open} style={{ minHeight: 44, justifyContent: 'center', marginLeft: 'auto' }}><Text style={{ color: org.brandColor, fontWeight: '800' }}>Details</Text></Pressable>
      </View>
    </Card>
  );
}

/** A short row for lists of visits. */
export function VisitRow({ visit, onPress }: { visit: Visit; onPress: () => void }) {
  const { org } = useSession();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 }}>
      <View style={{ width: 4, alignSelf: 'stretch', borderRadius: 2, backgroundColor: visit.state === 'cancelled' ? '#cbd5e1' : visit.colour ?? org.brandColor }} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.text, fontWeight: '700', textDecorationLine: visit.state === 'cancelled' ? 'line-through' : 'none' }}>{formatDay(visit.start_time, org.timezone)}, {formatTime(visit.start_time, org.timezone)}-{formatTime(visit.end_time, org.timezone)}</Text>
        <Muted>{[staffNames(visit), visit.type].filter(Boolean).join(' | ')}</Muted>
      </View>
      {visit.request ? <Pill text="Asked" tone="warn" /> : visit.state === 'cancelled' ? <Pill text="Cancelled" tone="danger" /> : visit.state === 'done' ? <Pill text="Done" tone="ok" /> : null}
    </Pressable>
  );
}

/** A month to pick a day from, with a coloured dot for each visit. */
export function MonthCalendar({ month, onMonth, day, onDay, dots, min }: { month: string; onMonth: (m: string) => void; day: string | null; onDay: (d: string) => void; dots?: Record<string, string[]>; min?: string }) {
  const { org } = useSession();
  const today = localDate(new Date(), org.timezone);
  const arrow = (n: number, label: string, glyph: string) => <Pressable onPress={() => onMonth(addMonth(month, n))} accessibilityRole="button" accessibilityLabel={label} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 24, color: colors.text }}>{glyph}</Text></Pressable>;
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text style={{ flex: 1, fontSize: 17, fontWeight: '800', color: colors.text }}>{monthName(month)}</Text>
        <Pressable accessibilityRole="button" onPress={() => { onMonth(today.slice(0, 7)); onDay(today); }} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}><Text style={{ color: org.brandColor, fontWeight: '800' }}>Today</Text></Pressable>
        {arrow(-1, 'Previous month', '‹')}{arrow(1, 'Next month', '›')}
      </View>
      <View style={{ flexDirection: 'row' }}>{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <Text key={i} style={{ flex: 1, textAlign: 'center', color: colors.muted, fontSize: 12, fontWeight: '700' }}>{d}</Text>)}</View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {monthCells(month).map((d, i) => {
          if (!d) return <View key={`b${i}`} style={{ width: `${100 / 7}%`, height: 46 }} />;
          const on = d === day, off = !!min && d < min, marks = dots?.[d] ?? [];
          return (
            <Pressable key={d} disabled={off} onPress={() => onDay(d)} accessibilityRole="button" accessibilityState={{ selected: on, disabled: off }} accessibilityLabel={`${formatDay(`${d}T12:00:00Z`, 'UTC')}${marks.length ? `, ${marks.length} visit${marks.length === 1 ? '' : 's'}` : ''}`} style={{ width: `${100 / 7}%`, height: 46, alignItems: 'center', opacity: off ? 0.35 : 1 }}>
              <View style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? org.brandColor : 'transparent', borderWidth: d === today && !on ? 1.5 : 0, borderColor: org.brandColor }}><Text style={{ color: on ? readableOn(org.brandColor) : colors.text, fontWeight: on || d === today ? '800' : '500' }}>{Number(d.slice(8))}</Text></View>
              <View style={{ flexDirection: 'row', gap: 3, marginTop: 2 }}>{marks.slice(0, 3).map((c, j) => <View key={j} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c }} />)}</View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function Changes({ list }: { list: { field: string; from: string | null; to: string | null }[] }) {
  return <>{list.map((c) => <View key={c.field}><Muted>{c.field}</Muted><Text style={{ color: colors.text }}>{c.from ? <Text style={{ textDecorationLine: 'line-through', color: colors.muted }}>{c.from}</Text> : null}{c.from ? '  →  ' : ''}<Text style={{ fontWeight: '700' }}>{c.to}</Text></Text></View>)}</>;
}

/** Shown when a login has nobody linked to it. */
export function NobodyYet() {
  const { org } = useSession();
  return <Glass style={{ margin: 16 }}><Text style={{ fontWeight: '800', color: colors.text, fontSize: 16 }}>Nobody is linked to you yet</Text><Muted>Ask {org.name} to connect you to the person you follow.</Muted></Glass>;
}
