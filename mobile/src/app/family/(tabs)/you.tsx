import { useState } from 'react';
import { Alert, Linking, ScrollView, Text, View } from 'react-native';
import { say } from '@/components/family';
import { ProfilePhoto } from '@/components/profile-photo';
import { Button, Card, Input, Label, Muted, Screen, TAB_BAR_SPACE, Toggle, colors } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { NOTICES, familyApi, type FamilyMe } from '@/lib/family';
import { supabase } from '@/lib/supabase';

export default function You() {
  const { home } = useFamily();
  if (!home) return <Screen>{null}</Screen>;
  return <Profile key={home.me.id} me={home.me} />;
}

function Profile({ me }: { me: FamilyMe }) {
  const { org, signOut } = useSession();
  const { home, refresh } = useFamily();
  const [v, setV] = useState({ full_name: me.full_name, phone: me.phone ?? '', address: me.address ?? '', unit: me.unit ?? '' });
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState('');
  const same = v.full_name === me.full_name && v.phone === (me.phone ?? '') && v.address === (me.address ?? '') && v.unit === (me.unit ?? '');
  const field = (k: keyof typeof v, label: string, more: object = {}) => <View><Label>{label}</Label><Input accessibilityLabel={label} value={v[k]} onChangeText={(t) => setV({ ...v, [k]: t })} maxLength={200} {...more} /></View>;
  async function save() {
    setBusy(true);
    try { await familyApi.saveProfile(v); await refresh(); Alert.alert('Saved'); } catch (e) { Alert.alert('Could not save', say(e)); }
    setBusy(false);
  }
  async function mute(type: string, on: boolean) {
    try { await familyApi.saveProfile({ muted: on ? me.muted.filter((m) => m !== type) : [...me.muted, type] }); await refresh(); } catch (e) { Alert.alert('Could not change that', say(e)); }
  }
  async function changePassword() {
    const { error } = await supabase.auth.updateUser({ password: pw });
    if (error) return Alert.alert('Could not change the password', error.message);
    setPw(''); Alert.alert('Password changed');
  }
  const phone = home?.org.phone, email = home?.org.email;
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: TAB_BAR_SPACE, gap: 14 }} keyboardShouldPersistTaps="handled">
        <Card>
          <ProfilePhoto name={me.full_name} family={{ url: me.avatar_url, save: async (url) => { await familyApi.saveProfile({ avatar_url: url }); await refresh(); } }} />
          <Text style={{ textAlign: 'center', color: colors.muted }}>{me.email}</Text>
          {field('full_name', 'Name', { autoComplete: 'name' })}{field('phone', 'Phone', { keyboardType: 'phone-pad', autoComplete: 'tel' })}{field('address', 'Address', { autoComplete: 'street-address' })}{field('unit', 'Unit or apartment')}
          <Button title="Save" onPress={() => void save()} loading={busy} disabled={same || !v.full_name.trim()} />
          <Muted>To change your email address, ask {org.name}.</Muted>
        </Card>
        {(phone || email) && <Card><Label>Contact {org.name}</Label>{phone && <Button title={`Call ${phone}`} kind="outline" onPress={() => void Linking.openURL(`tel:${phone.replace(/[^+\d]/g, '')}`)} />}{email && <Button title="Send an email" kind="outline" onPress={() => void Linking.openURL(`mailto:${email}`)} />}</Card>}
        <Card>
          <Label>Tell me about</Label>
          {NOTICES.map((n) => <View key={n.type} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}><Text style={{ flex: 1, color: colors.text }}>{n.label}</Text><Toggle label={n.label} value={!me.muted.includes(n.type)} onChange={(on) => void mute(n.type, on)} /></View>)}
          <Muted>You will find these under the bell.</Muted>
        </Card>
        <Card>
          <Label>Change password</Label>
          <Input value={pw} onChangeText={setPw} secureTextEntry placeholder="New password (8+ characters)" autoComplete="new-password" />
          <Button title="Change password" kind="outline" onPress={() => void changePassword()} disabled={pw.length < 8} />
        </Card>
        <Button title="Sign out" kind="danger" onPress={() => void signOut()} />
      </ScrollView>
    </Screen>
  );
}
