import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { Button, Card, Label, Muted, colors } from '@/components/ui';
import { useSession } from '@/hooks/use-session';
import { supabase } from '@/lib/supabase';
import { readLocalFile } from '@/lib/upload';

type Row = { id: string; client_id: string; caregiver_id: string | null; path: string; name: string; mime: string; url?: string };
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

/** Photos from this shift that a client's family can see. */
export function ShareWithFamily({ shiftId, clients }: { shiftId: string; clients: { id: string; first_name: string }[] }) {
  const { me } = useSession();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('visit_files').select('id,client_id,caregiver_id,path,name,mime').eq('shift_id', shiftId).order('created_at');
    // An older database has no such list: the card stays hidden.
    if (error || !data) return;
    const list = data as Row[], photos = list.filter((r) => r.mime.startsWith('image/')).map((r) => r.path);
    const signed = photos.length ? (await supabase.storage.from('shift-files').createSignedUrls(photos, 3600)).data ?? [] : [];
    setRows(list.map((r) => ({ ...r, url: signed.find((s) => s.path === r.path)?.signedUrl ?? undefined })));
  }, [shiftId]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  if (!rows) return null;

  async function pick(clientId: string, camera: boolean) {
    const perm = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return Alert.alert('Permission needed', 'Allow access in your phone settings.');
    const r = camera ? await ImagePicker.launchCameraAsync({ mediaTypes: 'images', quality: 0.7 }) : await ImagePicker.launchImageLibraryAsync({ mediaTypes: 'images', quality: 0.7, allowsMultipleSelection: true, selectionLimit: 10 });
    if (r.canceled) return;
    setBusy(clientId);
    let failed = '';
    for (const a of r.assets) {
      try {
        const mime = a.mimeType && TYPES[a.mimeType] ? a.mimeType : 'image/jpeg', bytes = await readLocalFile(a.uri);
        if (!bytes.byteLength || bytes.byteLength > 15 * 1024 * 1024) throw new Error('Each photo can be up to 15 MB.');
        const path = `${shiftId}/family/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${TYPES[mime]}`;
        const up = await supabase.storage.from('shift-files').upload(path, bytes, { contentType: mime });
        if (up.error) throw new Error(up.error.message);
        const { error } = await supabase.from('visit_files').insert({ shift_id: shiftId, client_id: clientId, caregiver_id: me?.caregiverId, path, name: a.fileName?.slice(-200) || `Photo.${TYPES[mime]}`, mime, size_bytes: bytes.byteLength });
        if (error) { await supabase.storage.from('shift-files').remove([path]); throw new Error(error.message); }
      } catch (e) { failed = e instanceof Error ? e.message : String(e); }
    }
    setBusy(null);
    if (failed) Alert.alert('Some photos were not shared', failed);
    await load();
  }
  const add = (clientId: string, name: string) => Alert.alert(`Share with ${name}'s family`, `Check that only ${name} is in the photo, and that ${name} is happy to share it.`, [
    { text: 'Take photo', onPress: () => void pick(clientId, true) }, { text: 'Choose photos', onPress: () => void pick(clientId, false) }, { text: 'Cancel', style: 'cancel' },
  ]);
  const remove = (r: Row) => Alert.alert('Stop sharing this photo?', 'The family will no longer see it.', [{ text: 'Keep it', style: 'cancel' }, { text: 'Stop sharing', style: 'destructive', onPress: () => void (async () => {
    const { data, error } = await supabase.from('visit_files').delete().eq('id', r.id).select('id');
    if (error || !data?.length) return Alert.alert('Could not remove it', error?.message ?? 'Ask the office to remove it.');
    await supabase.storage.from('shift-files').remove([r.path]);
    await load();
  })() }]);
  return (
    <Card>
      <Label>Share photos with family</Label>
      <Muted>Family members the office has given access will see these.</Muted>
      {clients.map((c) => {
        const mine = rows.filter((r) => r.client_id === c.id);
        return (
          <View key={c.id} style={{ gap: 8, marginTop: 6 }}>
            {mine.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>{mine.map((r) => (
              <View key={r.id} style={{ width: 92, height: 92, borderRadius: 14, overflow: 'hidden', backgroundColor: '#e2e8f0', alignItems: 'center', justifyContent: 'center' }}>
                {r.url ? <Image source={{ uri: r.url }} style={{ width: 92, height: 92 }} accessibilityLabel={r.name} /> : <Muted style={{ padding: 6 }}>{r.name}</Muted>}
                {r.caregiver_id === me?.caregiverId && <Pressable onPress={() => remove(r)} accessibilityRole="button" accessibilityLabel={`Stop sharing ${r.name}`} style={{ position: 'absolute', top: 0, right: 0, width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}><View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: colors.text, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#fff', fontWeight: '800' }}>✕</Text></View></Pressable>}
              </View>))}</ScrollView>}
            <Button title={`Add photos for ${c.first_name}`} kind="outline" loading={busy === c.id} disabled={!!busy} onPress={() => add(c.id, c.first_name)} />
          </View>
        );
      })}
    </Card>
  );
}
