import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, H1, Muted, Screen } from '@/components/ui';
import { useSession } from '@/hooks/use-session';

export default function WrongRole() {
  const { signOut, org } = useSession();
  return (
    <Screen>
      <SafeAreaView style={{ flex: 1, justifyContent: 'center', padding: 24 }}>
        <View style={{ gap: 12 }}>
          <H1>No access yet</H1>
          <Muted>
            This login is not set up in the app for {org.name}, or its access was turned off. Office staff use the web dashboard. If you should have access, call the office.
          </Muted>
          <Button title="Sign out" kind="outline" onPress={signOut} />
        </View>
      </SafeAreaView>
    </Screen>
  );
}
