import { Stack } from 'expo-router';
import { useSession } from '@/hooks/use-session';

export default function FamilyLayout() {
  const { org } = useSession();
  return (
    <Stack screenOptions={{ headerTintColor: org.brandColor, headerShadowVisible: false, headerStyle: { backgroundColor: '#eef3fa' }, headerTitleStyle: { fontWeight: '800', color: '#0b1220' }, contentStyle: { backgroundColor: '#f4f7fb' } }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Back' }} />
      <Stack.Screen name="visit/[id]" options={{ title: 'Visit' }} />
      <Stack.Screen name="request" options={{ title: 'Request', presentation: 'modal' }} />
      <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
    </Stack>
  );
}
