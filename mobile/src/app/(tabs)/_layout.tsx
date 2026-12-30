import { Tabs } from 'expo-router';
import { tabIcon, tabOptions } from '@/components/tab-options';
import { accents } from '@/components/ui';
import { useSession } from '@/hooks/use-session';

export default function TabsLayout() {
  const { org } = useSession();
  return (
    <Tabs screenOptions={tabOptions(org)}>
      <Tabs.Screen name="index" options={{ title: 'My shifts', tabBarIcon: tabIcon('calendar-clear-outline', 'calendar-clear', org.brandColor) }} />
      <Tabs.Screen name="chat" options={{ title: 'Chat', tabBarIcon: tabIcon('chatbubbles-outline', 'chatbubbles', accents.violet) }} />
      <Tabs.Screen name="timesheets" options={{ title: 'Timesheets', tabBarIcon: tabIcon('time-outline', 'time', accents.sky) }} />
      <Tabs.Screen name="profile" options={{ title: 'Me', tabBarIcon: tabIcon('person-circle-outline', 'person-circle', accents.pink) }} />
    </Tabs>
  );
}
