import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { Avatar, Notes, Photos, Thanks, WhenPill, openFile, say } from '@/components/family';
import { Banner, Button, Card, H1, Label, Muted, Pill, Screen, TypeTag, colors } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { familyApi, type Visit } from '@/lib/family';
import { formatDay, formatTime, hoursLabel } from '@/lib/format';

const maps = (a: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}`;

export default function VisitDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { org } = useSession();
  const { client, home, version } = useFamily();
  const [visit, setVisit] = useState<Visit | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const clientId = client?.id;
  useFocusEffect(useCallback(() => {
    if (!clientId) return;
    let alive = true;
    familyApi.visit(clientId, id).then((v) => { if (alive) { setVisit(v); setError(null); } }, (e) => { if (alive) setError(say(e)); });
    return () => { alive = false; };
  }, [clientId, id, version])); // eslint-disable-line react-hooks/exhaustive-deps

  if (error || !visit || !client) return <Screen><View style={{ padding: 16 }}>{error ? <Banner text={error} /> : <Muted>{visit === null ? 'This visit is no longer on the schedule.' : 'Loading...'}</Muted>}</View></Screen>;
  const tz = org.timezone, photos = visit.files.filter((f) => f.mime.startsWith('image/')), files = visit.files.filter((f) => !f.mime.startsWith('image/'));
  const ask = (kind: string) => router.push({ pathname: '/family/request', params: { kind, shift: visit.id } });
  const phone = home?.org.phone;
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }}>
        <View style={{ gap: 6 }}>
          <H1>{formatDay(visit.start_time, tz)}, {formatTime(visit.start_time, tz)}-{formatTime(visit.end_time, tz)}</H1>
          <Muted>{hoursLabel(visit.start_time, visit.end_time)} with {client.first_name}{visit.repeats ? ' | repeats' : ''}</Muted>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}><WhenPill visit={visit} />{visit.type && <TypeTag name={visit.type} colour={visit.colour ?? '#64748b'} />}{visit.state === 'done' && <Pill text="Finished" tone="ok" />}</View>
        </View>
        {visit.request && <Banner tone="warn" text={`${visit.request.kind === 'cancel' ? 'A cancellation' : 'A change'} was requested. ${org.name} has not answered yet.`} />}
        {visit.state === 'unconfirmed' && <Banner tone="warn" text="This visit has not been marked as finished yet." />}
        <Card>
          <Label>Who is coming</Label>
          {visit.staff.length === 0 ? <Muted>Staff to be confirmed.</Muted> : visit.staff.map((s) => <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 }}><Avatar name={s.name} photo={s.photo} size={48} /><Text style={{ fontSize: 16, fontWeight: '700', color: colors.text, flex: 1 }}>{s.name}</Text></View>)}
          {visit.state === 'done' && <Thanks key={String(visit.thanked)} visit={visit} clientId={client.id} />}
        </Card>
        {visit.address && <Card><Label>{visit.dropoff ? 'Starts at' : 'Where'}</Label><Text style={{ color: colors.text }}>{visit.address}</Text>{visit.dropoff && <><Label>Finishes at</Label><Text style={{ color: colors.text }}>{visit.dropoff}</Text></>}<Button title="Open in Maps" kind="outline" onPress={() => void Linking.openURL(maps(visit.address!))} /></Card>}
        {photos.length > 0 && <Card><Label>Photos</Label><Photos files={photos} /><Muted>Tap a photo to see it full size or save it.</Muted></Card>}
        {visit.notes.length > 0 && <Card><Label>Notes</Label><Notes notes={visit.notes} /></Card>}
        {visit.tasks.length > 0 && <Card><Label>Tasks</Label>{visit.tasks.map((t, i) => <View key={i} style={{ flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 4 }}><Text accessibilityLabel={t.done ? 'Done' : 'Not done'} style={{ width: 22, color: t.done ? colors.ok : colors.muted, fontWeight: '800', fontSize: 16 }}>{t.done ? '✓' : '○'}</Text><Text style={{ flex: 1, color: colors.text }}>{t.label}</Text>{t.mandatory && !t.done && <Pill text="Required" tone="warn" />}</View>)}</Card>}
        {files.length > 0 && <Card><Label>Files</Label>{files.map((f) => <Pressable key={f.id} accessibilityRole="button" onPress={() => void openFile(f)} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: org.brandColor, fontWeight: '700' }}>{f.name}</Text></Pressable>)}</Card>}
        {client.can_request && visit.state === 'upcoming' && !visit.request && <View style={{ gap: 10 }}><Button title="Ask for a change" onPress={() => ask('change')} /><Button title="Ask to cancel" kind="outline" onPress={() => ask('cancel')} /></View>}
        {client.can_request && visit.state !== 'cancelled' && <Button title="Ask about this visit" kind="outline" onPress={() => ask('message')} />}
        {visit.state === 'now' && phone && <Button title={`Call ${org.name}`} kind="outline" onPress={() => void Linking.openURL(`tel:${phone.replace(/[^+\d]/g, '')}`)} />}
      </ScrollView>
    </Screen>
  );
}
