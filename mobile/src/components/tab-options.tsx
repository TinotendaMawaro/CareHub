import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet, Text, View } from 'react-native';
import type { Org } from '@/hooks/use-session';

export const tabIcon = (glyph: string) => {
  function TabIcon({ color, focused }: { color: unknown; focused: boolean }) {
    return <Text style={{ fontSize: focused ? 22 : 20, color: color as string, opacity: focused ? 1 : 0.75 }}>{glyph}</Text>;
  }
  return TabIcon;
};

/** The floating glass tab bar, shared by the staff and family sides. */
export const tabOptions = (org: Org) => ({
  tabBarActiveTintColor: org.brandColor,
  tabBarInactiveTintColor: '#64748b',
  headerTintColor: org.brandColor,
  headerBackground: () => <LinearGradient colors={[`${org.brandColor}2e`, '#f4f7fb']} style={StyleSheet.absoluteFill} />,
  headerTitleStyle: { fontWeight: '800', color: '#0b1220' },
  headerShadowVisible: false,
  tabBarShowLabel: true,
  tabBarLabelStyle: { fontSize: 11, fontWeight: '700' },
  tabBarStyle: {
    position: 'absolute', left: 16, right: 16, bottom: 18, height: 66, borderRadius: 28, borderTopWidth: 0,
    backgroundColor: 'transparent', elevation: 8, overflow: 'hidden', paddingTop: 6,
    shadowColor: '#0b1220', shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 10 },
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.8)',
  },
  tabBarBackground: () => (
    <View style={StyleSheet.absoluteFill}>
      <BlurView intensity={80} tint="light" style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(255,255,255,0.6)' }]} />
    </View>
  ),
} as const);
