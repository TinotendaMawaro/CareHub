import { Alert, Platform, type AlertButton } from 'react-native';

export type WebAlert = { id: number; title: string; message?: string; buttons: AlertButton[] };

let queue: WebAlert[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function setQueue(next: WebAlert[]) {
  queue = next;
  listeners.forEach((l) => l());
}

export const webAlerts = {
  get: () => queue,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
  },
  /** Closes the alert, then runs the chosen button (kept synchronous so file pickers still open). */
  answer: (alert: WebAlert, button?: AlertButton) => {
    if (!queue.some((a) => a.id === alert.id)) return;
    setQueue(queue.filter((a) => a.id !== alert.id));
    button?.onPress?.();
  },
};

/**
 * React Native Web ships Alert.alert as a no-op, so confirmations and error popups would silently vanish
 * in the browser build. Queue them for <WebAlertHost />, which draws them in the app. Native platforms are untouched.
 */
if (Platform.OS === 'web') {
  Alert.alert = (title: string, message?: string, buttons?: AlertButton[]) => {
    setQueue([...queue, { id: nextId++, title, message, buttons: buttons?.length ? buttons : [{ text: 'OK' }] }]);
  };
}
