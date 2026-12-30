import { Tabs } from 'expo-router';
import { tabIcon, tabOptions } from '@/components/tab-options';
import { useSession } from '@/hooks/use-session';

export default function TabsLayout() {
  const { org } = useSession();
  return (
    <Tabs screenOptions={tabOptions(org)}>
      <Tabs.Screen name="index" options={{ title: 'My shifts', tabBarIcon: tabIcon('\u{1F4C5}') }} />
      <Tabs.Screen name="chat" options={{ title: 'Chat', tabBarIcon: tabIcon('\u{1F4AC}') }} />
      <Tabs.Screen name="timesheets" options={{ title: 'Timesheets', tabBarIcon: tabIcon('\u{1F551}') }} />
      <Tabs.Screen name="profile" options={{ title: 'Me', tabBarIcon: tabIcon('\u{1F464}') }} />
    </Tabs>
  );
}
