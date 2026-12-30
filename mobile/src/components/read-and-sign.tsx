import { useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { openDocument } from '@/components/documents';
import { SignaturePad, type Signature } from '@/components/signature-pad';
import { Banner, Button, Card, H1, Input, Label, Muted, Pill, Screen, colors } from '@/components/ui';
import { useSession } from '@/hooks/use-session';
import { parseError, rpc, supabase } from '@/lib/supabase';

export type ToSign = {
  document_id: string; client_id: string; client_name: string; title: string; category: string; version: number;
  file_path: string; file_name: string; enforcement: 'remind' | 'warn' | 'block'; attestation: string;
};

/** What this worker still has to sign, for one shift or for everyone they support. An older database has nothing to sign. */
export async function fetchToSign(shiftId: string | null = null): Promise<ToSign[]> {
  const { data } = await supabase.rpc('documents_to_sign', { p_shift: shiftId });
  return (data ?? []) as ToSign[];
}

/** Hidden when there is nothing to sign. `item` is the document being signed, held by the screen so it can open one itself. */
export function ReadAndSignCard({ items, item, onOpen, onSigned }: {
  items: ToSign[]; item: ToSign | null; onOpen: (d: ToSign | null) => void; onSigned: () => Promise<void>;
}) {
  if (items.length === 0 && !item) return null;
  const blocked = items.some((d) => d.enforcement === 'block');
  return (
    <Card style={{ borderLeftWidth: 4, borderLeftColor: blocked ? colors.danger : colors.warn }}>
      <Label>Read and sign ({items.length})</Label>
      {items.map((d) => (
        <View key={d.document_id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: 1, borderColor: colors.border }}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: colors.text, fontWeight: '700' }}>{d.title}</Text>
            <Muted>{d.client_name} | {d.category}{d.version > 1 ? ` | updated, version ${d.version}` : ''}</Muted>
            {d.enforcement === 'block' && <View style={{ flexDirection: 'row' }}><Pill text="Before you can start a shift" tone="danger" /></View>}
          </View>
          <Button title="Read" onPress={() => onOpen(d)} />
        </View>
      ))}
      <Modal visible={!!item} animationType="slide" onRequestClose={() => onOpen(null)}>
        {item && <SignForm key={`${item.document_id}-${item.version}`} doc={item} onClose={() => onOpen(null)} onSigned={onSigned} />}
      </Modal>
    </Card>
  );
}

function SignForm({ doc, onClose, onSigned }: { doc: ToSign; onClose: () => void; onSigned: () => Promise<void> }) {
  const { me } = useSession();
  const [opened, setOpened] = useState(false);
  const [signing, setSigning] = useState(false);
  const [name, setName] = useState(me?.name ?? '');
  const [sig, setSig] = useState<Signature | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sign() {
    if (!sig) return;
    setBusy(true);
    setError(null);
    try {
      await rpc('sign_document', { p_doc: doc.document_id, p_version: doc.version, p_name: name, p_strokes: sig.strokes, p_width: sig.width, p_height: sig.height });
      onClose();
      await onSigned();
    } catch (e) {
      const { code, message } = parseError(e);
      setError(message);
      // Someone changed it meanwhile: the refreshed list has the version that needs signing.
      if (code === 'new_version' || code === 'not_available') await onSigned();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      {/* The signing step does not scroll, so drawing never moves the page. */}
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} scrollEnabled={!signing} keyboardShouldPersistTaps="handled">
        <H1>{doc.title}</H1>
        <Muted>{doc.client_name} | {doc.category} | version {doc.version}</Muted>
        {!signing ? (
          <>
            <Card>
              <Label>1. Read the document</Label>
              <Muted>{doc.file_name}</Muted>
              <Button title={opened ? 'Open again' : 'Open document'} kind={opened ? 'outline' : 'primary'} onPress={() => void openDocument(doc).then((ok) => { if (ok) setOpened(true); })} />
            </Card>
            <Card>
              <Label>2. Agree and sign</Label>
              <Text style={{ color: colors.text, lineHeight: 21 }}>{doc.attestation}</Text>
              <Button title="I agree, sign now" disabled={!opened} onPress={() => setSigning(true)} />
              {!opened && <Muted>Open the document first.</Muted>}
            </Card>
          </>
        ) : (
          <>
            <Text style={{ color: colors.text, lineHeight: 21 }}>{doc.attestation}</Text>
            <Label>Your full name</Label>
            <Input value={name} onChangeText={setName} placeholder="Full name" maxLength={120} accessibilityLabel="Your full name" />
            <SignaturePad onChange={setSig} height={180} />
            <Button title="Sign" onPress={() => void sign()} loading={busy} disabled={!sig || !name.trim()} />
          </>
        )}
        {error && <Banner text={error} />}
        <Button title={signing ? 'Back' : 'Close'} kind="outline" onPress={() => { if (signing) { setSigning(false); setSig(null); } else onClose(); }} />
      </ScrollView>
    </Screen>
  );
}
