import Ionicons from '@expo/vector-icons/Ionicons';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { Tabs } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { accents, shade } from '@/components/ui';
import { useSession } from '@/hooks/use-session';

type Name = React.ComponentProps<typeof Ionicons>['name'];

/** Outline icon at rest; the active tab gets the filled icon in a glowing gradient bubble. */
const icon = (outline: Name, filled: Name, accent: string) => {
  function TabIcon({ color, focused }: { color: unknown; focused: boolean }) {
    if (!focused) return <Ionicons name={outline} size={22} color={color as string} />;
    return (
      <View style={{ shadowColor: accent, shadowOpacity: 0.6, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 6, borderRadius: 16 }}>
        <LinearGradient colors={[accent, shade(accent, 0.72)]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
          style={{ width: 44, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' }}>
          <LinearGradient colors={['rgba(255,255,255,0.5)', 'rgba(255,255,255,0)']} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 15, borderTopLeftRadius: 15, borderTopRightRadius: 15 }} />
          <Ionicons name={filled} size={19} color="#fff" />
        </LinearGradient>
      </View>
    );
  }
  return TabIcon;
};

export default function TabsLayout() {
  const { org } = useSession();
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: org.brandColor,
        tabBarInactiveTintColor: '#64748b',
        headerTintColor: org.brandColor,
        headerBackground: () => (
          <View style={StyleSheet.absoluteFill}>
            <LinearGradient colors={[`${org.brandColor}38`, `${accents.violet}14`, '#f5f3ff00']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
          </View>
        ),
        headerTitleStyle: { fontWeight: '800', color: '#0b1220', fontSize: 19 },
        headerShadowVisible: false,
        headerTransparent: false,
        tabBarShowLabel: true,
        tabBarLabelStyle: { fontSize: 11, fontWeight: '700', marginTop: 2 },
        tabBarItemStyle: { paddingTop: 4 },
        tabBarStyle: {
          position: 'absolute', left: 14, right: 14, bottom: 18, height: 70, borderRadius: 30, borderTopWidth: 0,
          backgroundColor: 'transparent', elevation: 10, overflow: 'hidden', paddingTop: 6,
          shadowColor: org.brandColor, shadowOpacity: 0.22, shadowRadius: 22, shadowOffset: { width: 0, height: 10 },
          borderWidth: 1, borderColor: 'rgba(255,255,255,0.9)',
        },
        tabBarBackground: () => (
          <View style={StyleSheet.absoluteFill}>
            <BlurView intensity={90} tint="light" style={StyleSheet.absoluteFill} />
            <LinearGradient colors={['rgba(255,255,255,0.85)', 'rgba(255,255,255,0.55)']} style={StyleSheet.absoluteFill} />
          </View>
        ),
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'My shifts', tabBarIcon: icon('calendar-clear-outline', 'calendar-clear', org.brandColor) }} />
      <Tabs.Screen name="chat" options={{ title: 'Chat', tabBarIcon: icon('chatbubbles-outline', 'chatbubbles', accents.violet) }} />
      <Tabs.Screen name="timesheets" options={{ title: 'Timesheets', tabBarIcon: icon('time-outline', 'time', accents.sky) }} />
      <Tabs.Screen name="profile" options={{ title: 'Me', tabBarIcon: icon('person-circle-outline', 'person-circle', accents.pink) }} />
    </Tabs>
  );
}
