import { Tabs } from 'expo-router';
import { FamilyHeader } from '@/components/family';
import { tabIcon, tabOptions } from '@/components/tab-options';
import { useSession } from '@/hooks/use-session';

export default function FamilyTabs() {
  const { org } = useSession();
  return (
    <Tabs screenOptions={{ ...tabOptions(org), header: () => <FamilyHeader /> }}>
      <Tabs.Screen name="index" options={{ title: 'Timeline', tabBarIcon: tabIcon('\u{1F3E1}') }} />
      <Tabs.Screen name="schedule" options={{ title: 'Schedule', tabBarIcon: tabIcon('\u{1F4C5}') }} />
      <Tabs.Screen name="team" options={{ title: 'Team', tabBarIcon: tabIcon('\u{1F465}') }} />
      <Tabs.Screen name="requests" options={{ title: 'Requests', tabBarIcon: tabIcon('\u{1F4E8}') }} />
      <Tabs.Screen name="you" options={{ title: 'You', tabBarIcon: tabIcon('\u{1F464}') }} />
    </Tabs>
  );
}
