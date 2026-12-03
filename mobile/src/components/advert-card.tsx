import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { Button, Card, Input, Muted, Pill, TypeTag, colors } from '@/components/ui';
import { formatDay, formatTime, hoursLabel } from '@/lib/format';
import { parseError, rpc, supabase } from '@/lib/supabase';

export type Advert = {
  shift_id: string; start_time: string; end_time: string; is_sleepover: boolean;
  message: string | null; state: 'offered' | 'interested' | 'declined'; reply: string | null; offered_at: string;
  auto: boolean; type: { name: string; colour: string } | null; site: string | null; clients: string | null;
};

/** Adverts the office sent this worker. Empty when the database has not been updated yet. */
export async function loadAdverts(): Promise<Advert[]> {
  const { data, error } = await supabase.rpc('my_adverts');
  return error ? [] : ((data ?? []) as Advert[]);
}

/**
 * A shift the office asked this worker about. "I can do it" tells the office (or, when the
 * organisation allows it, puts them straight on the shift); "Can't" can carry a short note.
 */
export function AdvertCard({ ad, tz, onDone }: { ad: Advert; tz: string; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [noting, setNoting] = useState(false);
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);

  async function answer(yes: boolean) {
    setBusy(yes ? 'yes' : 'no');
    try {
      const r = await rpc<string>('answer_advert', { p_shift: ad.shift_id, p_yes: yes, p_reply: note.trim() || null });
      if (r === 'assigned') Alert.alert('The shift is yours', 'It is now in your upcoming shifts.');
      else if (r === 'interested') Alert.alert('Sent', 'The office knows you can do it. You will hear back once they choose.');
      setNote('');
      setNoting(false);
      onDone();
    } catch (e) {
      Alert.alert('Could not reply', parseError(e).message);
      onDone();
    } finally {
      setBusy(null);
    }
  }

  const answered = ad.state !== 'offered';
  return (
    <Card style={{ marginBottom: 10, borderLeftWidth: 4, borderLeftColor: ad.type?.colour ?? colors.muted }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text style={{ flex: 1, fontSize: 16, fontWeight: '700', color: colors.text }}>
          {formatDay(ad.start_time, tz)} {formatTime(ad.start_time, tz)}-{formatTime(ad.end_time, tz)}
        </Text>
        {ad.state === 'interested' ? <Pill text="You said yes" tone="ok" /> : ad.state === 'declined' ? <Pill text="You said no" tone="muted" /> : <Pill text="Offered to you" tone="brand" />}
      </View>
      {ad.clients ? <Text style={{ color: colors.text }}>With {ad.clients}</Text> : null}
      <Muted>
        {ad.site ? `${ad.site} | ` : ''}{hoursLabel(ad.start_time, ad.end_time)}{ad.is_sleepover ? ' | Sleepover' : ''}
      </Muted>
      {ad.type && <View style={{ flexDirection: 'row', marginTop: 2 }}><TypeTag name={ad.type.name} colour={ad.type.colour} /></View>}
      {ad.message ? (
        <View style={{ marginTop: 6, padding: 10, borderRadius: 12, backgroundColor: '#f1f5fb' }}>
          <Text style={{ color: colors.text }}>{ad.message}</Text>
        </View>
      ) : null}
      {ad.reply ? <Muted style={{ marginTop: 4 }}>Your note: &ldquo;{ad.reply}&rdquo;</Muted> : null}

      {noting && (
        <Input value={note} onChangeText={setNote} placeholder="Add a note for the office (optional)" maxLength={300} style={{ marginTop: 8 }} />
      )}
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        {ad.state !== 'interested' && (
          <Button title={ad.auto ? 'Take this shift' : 'I can do it'} loading={busy === 'yes'} disabled={!!busy} onPress={() => void answer(true)} style={{ flex: 1 }} />
        )}
        {ad.state !== 'declined' && (
          <Button title={answered ? 'Actually, I can\'t' : 'Can\'t this time'} kind="outline" loading={busy === 'no'} disabled={!!busy} onPress={() => void answer(false)} style={{ flex: 1 }} />
        )}
      </View>
      {!noting && (
        <Text onPress={() => setNoting(true)} style={{ color: colors.muted, marginTop: 6, textAlign: 'center', fontSize: 13 }}>Add a note</Text>
      )}
      {ad.auto && ad.state === 'offered' && <Muted style={{ marginTop: 2, textAlign: 'center' }}>The first person to say yes gets it.</Muted>}
    </Card>
  );
}
