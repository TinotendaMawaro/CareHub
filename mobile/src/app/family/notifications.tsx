import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { say } from '@/components/family';
import { Banner, Button, Card, Muted, Screen, colors } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { NOTICES, familyApi } from '@/lib/family';
import { formatDateTime } from '@/lib/format';
import { supabase } from '@/lib/supabase';

type Row = { id: string; title: string; message: string; read: boolean; timestamp: string; type: string; data: { shift_id?: string; client_id?: string; request_id?: string } | null };

export default function Notifications() {
  const router = useRouter();
  const { org } = useSession();
  const { home, pick, refresh } = useFamily();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    void (async () => {
      const { data, error: e } = await supabase.from('notifications').select('id,title,message,read,timestamp,type,data').order('timestamp', { ascending: false }).limit(100);
      if (e) return setError(say(e));
      setRows(data as Row[]); setError(null);
      const unread = data.filter((r) => !r.read).map((r) => r.id);
      // Marked as read once seen; the bold stays until the screen is next opened.
      if (unread.length) { await supabase.from('notifications').update({ read: true }).in('id', unread); void refresh(); }
    })();
  }, [refresh]));

  function open(r: Row) {
    if (r.data?.client_id && home?.clients.some((c) => c.id === r.data!.client_id)) pick(r.data.client_id);
    if (r.type === 'request_update' || !r.data?.shift_id) router.navigate('/family/requests');
    else router.push(`/family/visit/${r.data.shift_id}`);
  }
  async function remove(ids: string[]) {
    const { error: e } = await supabase.from('notifications').delete().in('id', ids);
    if (e) return Alert.alert('Could not delete', say(e));
    setRows((x) => x?.filter((r) => !ids.includes(r.id)) ?? null);
  }
  function options(r: Row) {
    const kind = NOTICES.find((n) => n.type === r.type), muted = home?.me.muted ?? [];
    Alert.alert(r.title, undefined, [
      { text: 'Delete', style: 'destructive', onPress: () => void remove([r.id]) },
      ...(kind && !muted.includes(kind.type) ? [{ text: 'Turn off this kind', onPress: () => void familyApi.saveProfile({ muted: [...muted, kind.type] }).then(async () => { await refresh(); Alert.alert('Turned off', `You can turn "${kind.label}" back on under You.`); }, (e) => Alert.alert('Could not turn it off', say(e))) }] : []),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  }
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}>
        {error && <Banner text={error} />}
        {!rows && !error && <Muted>Loading...</Muted>}
        {rows?.length === 0 && <Muted style={{ textAlign: 'center', padding: 32 }}>Nothing new.</Muted>}
        {rows?.map((r) => (
          <Card key={r.id}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Pressable onPress={() => open(r)} accessibilityRole="button" style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: colors.text, fontSize: 16, fontWeight: r.read ? '600' : '800' }}>{r.read ? '' : '● '}{r.title}</Text>
                <Text style={{ color: colors.text, lineHeight: 20 }}>{r.message}</Text>
                <Muted>{formatDateTime(r.timestamp, org.timezone)}</Muted>
              </Pressable>
              <Pressable onPress={() => options(r)} accessibilityRole="button" accessibilityLabel={`Options for ${r.title}`} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 22, color: colors.muted }}>⋯</Text></Pressable>
            </View>
          </Card>
        ))}
        {rows && rows.length > 1 && <Button title="Delete all" kind="outline" onPress={() => Alert.alert('Delete all notifications?', undefined, [{ text: 'Keep them', style: 'cancel' }, { text: 'Delete all', style: 'destructive', onPress: () => void remove(rows.map((r) => r.id)) }])} />}
      </ScrollView>
    </Screen>
  );
}
