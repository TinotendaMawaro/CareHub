import { useSyncExternalStore } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { Button, colors } from '@/components/ui';
import { webAlerts } from '@/lib/web-alert';

/** Draws Alert.alert popups inside the app on web. Nothing is ever queued on iOS or Android. */
export function WebAlertHost() {
  const alert = useSyncExternalStore(webAlerts.subscribe, webAlerts.get, webAlerts.get)[0];
  if (!alert) return null;
  const cancel = alert.buttons.find((b) => b.style === 'cancel');
  const dismiss = cancel ?? (alert.buttons.length === 1 ? alert.buttons[0] : undefined);
  const ordered = [...alert.buttons.filter((b) => b !== cancel), ...(cancel ? [cancel] : [])];
  return (
    <Modal key={alert.id} visible transparent animationType="fade" onRequestClose={() => { if (dismiss) webAlerts.answer(alert, dismiss); }}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: 'rgba(11,18,32,0.5)' }}>
        <View role="alertdialog" aria-label={alert.title} style={{ width: '100%', maxWidth: 380, maxHeight: '90%', borderRadius: 24, backgroundColor: colors.card, padding: 20, gap: 14 }}>
          <Text style={{ fontSize: 18, fontWeight: '800', color: colors.text }}>{alert.title}</Text>
          {!!alert.message && (
            <ScrollView style={{ flexGrow: 0 }}>
              <Text style={{ fontSize: 15, lineHeight: 21, color: colors.muted }}>{alert.message}</Text>
            </ScrollView>
          )}
          <View style={{ gap: 10 }}>
            {ordered.map((b, i) => (
              <Button
                key={i}
                title={b.text ?? 'OK'}
                kind={b.style === 'destructive' ? 'danger' : b.style === 'cancel' ? 'outline' : 'primary'}
                onPress={() => webAlerts.answer(alert, b)}
              />
            ))}
          </View>
        </View>
      </View>
    </Modal>
  );
}
