import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { Changes, NobodyYet, say } from '@/components/family';
import { Banner, Button, Card, Muted, Pill, Screen, TAB_BAR_SPACE, colors } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { familyApi, spanLabel, type FamilyClient, type Request } from '@/lib/family';
import { formatDay } from '@/lib/format';

const KIND = { new: 'New visit', change: 'Change a visit', cancel: 'Cancel a visit', message: 'Message' } as const;
const STATE = { pending: ['Waiting for an answer', 'warn'], approved: ['Approved', 'ok'], declined: ['Declined', 'danger'], withdrawn: ['You took this back', 'muted'] } as const;

export default function Requests() {
  const { client } = useFamily();
  if (!client) return <Screen><NobodyYet /></Screen>;
  return <List key={client.id} client={client} />;
}

function List({ client }: { client: FamilyClient }) {
  const router = useRouter();
  const { org } = useSession();
  const { version, bump } = useFamily();
  const [rows, setRows] = useState<Request[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => familyApi.requests(client.id).then((r) => { setRows(r); setError(null); }, (e) => setError(say(e))), [client.id]);
  useFocusEffect(useCallback(() => { void load(); }, [load, version])); // eslint-disable-line react-hooks/exhaustive-deps
  const withdraw = (r: Request) => Alert.alert('Take this request back?', `${org.name} will no longer see it as waiting.`, [{ text: 'Keep it', style: 'cancel' }, { text: 'Take it back', style: 'destructive', onPress: () => void familyApi.withdraw(r.id).then(bump, (e) => { Alert.alert('Could not take it back', say(e)); void load(); }) }]);
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: TAB_BAR_SPACE, gap: 14 }}>
        {client.can_request ? <View style={{ flexDirection: 'row', gap: 10 }}><Button title="Ask for a visit" onPress={() => router.push('/family/request')} style={{ flex: 1 }} /><Button title="Write to us" kind="outline" onPress={() => router.push({ pathname: '/family/request', params: { kind: 'message' } })} style={{ flex: 1 }} /></View>
          : <Banner tone="warn" text={`Call ${org.name} to change a visit. Requests in the app are turned off for you.`} />}
        {error && <Banner text={error} />}
        {!rows && !error && <Muted>Loading...</Muted>}
        {rows?.length === 0 && <Muted style={{ textAlign: 'center', padding: 24 }}>Your requests and the answers will be here.</Muted>}
        {rows?.map((r) => (
          <Card key={r.id}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}><Text style={{ fontSize: 16, fontWeight: '800', color: colors.text }}>{KIND[r.kind]}</Text><Pill text={r.kind === 'message' && r.state === 'approved' ? 'Answered' : STATE[r.state][0]} tone={STATE[r.state][1]} /></View>
            {r.start_time && r.end_time && r.kind !== 'change' && <Text style={{ color: colors.text }}>{spanLabel(r.start_time, r.end_time, org.timezone)}</Text>}
            {r.kind === 'new' && <Muted>{[r.type, r.staff ? `with ${r.staff}` : null, r.address].filter(Boolean).join(' | ')}</Muted>}
            <Changes list={r.changes} />
            {r.note && <Text style={{ color: colors.text, lineHeight: 21 }}>{r.note}</Text>}
            <Muted>Sent {formatDay(r.created_at, org.timezone)}</Muted>
            {r.reply && <View style={{ borderRadius: 14, padding: 12, backgroundColor: `${org.brandColor}14`, gap: 2 }}><Muted>{org.name}{r.decided_at ? `, ${formatDay(r.decided_at, org.timezone)}` : ''}</Muted><Text style={{ color: colors.text, lineHeight: 21 }}>{r.reply}</Text></View>}
            {r.state === 'pending' && <Button title="Take it back" kind="outline" onPress={() => withdraw(r)} />}
          </Card>
        ))}
      </ScrollView>
    </Screen>
  );
}
