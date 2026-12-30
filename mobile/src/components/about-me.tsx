import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { Button, Card, Input, Label, Muted } from '@/components/ui';
import { supabase } from '@/lib/supabase';

/** A short introduction that the families of this worker's clients can read. */
export function AboutMe({ caregiverId }: { caregiverId: string }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void supabase.from('caregivers').select('about').eq('id', caregiverId).maybeSingle().then(({ data }) => { if (alive && data) { setSaved(data.about ?? ''); setText(data.about ?? ''); } });
    return () => { alive = false; };
  }, [caregiverId]);
  // Stays hidden on an older database that has nowhere to keep it.
  if (saved === null) return null;
  async function save() {
    setBusy(true);
    const { error } = await supabase.from('caregivers').update({ about: text.trim() || null }).eq('id', caregiverId);
    setBusy(false);
    if (error) return Alert.alert('Could not save', error.message);
    setSaved(text.trim()); setText(text.trim());
  }
  return (
    <Card>
      <Label>Introduce yourself to families</Label>
      <Input accessibilityLabel="Introduce yourself to families" value={text} onChangeText={setText} multiline maxLength={600} placeholder="What you enjoy, and how you like to work" />
      <Muted>Families of the clients you support can read this in their app.</Muted>
      <Button title="Save" kind="outline" onPress={() => void save()} loading={busy} disabled={text.trim() === saved} />
    </Card>
  );
}
