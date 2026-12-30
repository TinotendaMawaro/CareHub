import { Tabs } from 'expo-router';
import { FamilyHeader } from '@/components/family';
import { tabIcon, tabOptions } from '@/components/tab-options';
import { accents } from '@/components/ui';
import { useSession } from '@/hooks/use-session';

export default function FamilyTabs() {
  const { org } = useSession();
  return (
    <Tabs screenOptions={{ ...tabOptions(org), header: () => <FamilyHeader /> }}>
      <Tabs.Screen name="index" options={{ title: 'Timeline', tabBarIcon: tabIcon('home-outline', 'home', org.brandColor) }} />
      <Tabs.Screen name="schedule" options={{ title: 'Schedule', tabBarIcon: tabIcon('calendar-clear-outline', 'calendar-clear', accents.sky) }} />
      <Tabs.Screen name="team" options={{ title: 'Team', tabBarIcon: tabIcon('people-outline', 'people', accents.violet) }} />
      <Tabs.Screen name="requests" options={{ title: 'Requests', tabBarIcon: tabIcon('mail-outline', 'mail', accents.emerald) }} />
      <Tabs.Screen name="you" options={{ title: 'You', tabBarIcon: tabIcon('person-circle-outline', 'person-circle', accents.pink) }} />
    </Tabs>
  );
}
