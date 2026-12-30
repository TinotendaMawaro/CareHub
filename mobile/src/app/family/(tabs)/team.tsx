import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Avatar, Chip, NobodyYet, say } from '@/components/family';
import { Banner, Card, Label, Muted, Pill, Screen, TAB_BAR_SPACE, colors } from '@/components/ui';
import { useFamily } from '@/hooks/use-family';
import { useSession } from '@/hooks/use-session';
import { familyApi, type FamilyClient, type Goal, type TeamMember } from '@/lib/family';
import { formatDay, formatTime } from '@/lib/format';

export default function Team() {
  const { client } = useFamily();
  if (!client) return <Screen><NobodyYet /></Screen>;
  return <People key={client.id} client={client} />;
}

function People({ client }: { client: FamilyClient }) {
  const [tab, setTab] = useState<'people' | 'goals'>('people');
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const see = client.see_goals;
  useFocusEffect(useCallback(() => {
    let alive = true;
    Promise.all([familyApi.staff(client.id), see ? familyApi.goals(client.id) : Promise.resolve([])]).then(([t, g]) => { if (alive) { setTeam(t); setGoals(g); setError(null); } }, (e) => { if (alive) setError(say(e)); });
    return () => { alive = false; };
  }, [client.id, see]));
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: TAB_BAR_SPACE, gap: 14 }}>
        {see && <View style={{ flexDirection: 'row', gap: 8 }}><Chip label="People" on={tab === 'people'} onPress={() => setTab('people')} /><Chip label="Goals" on={tab === 'goals'} onPress={() => setTab('goals')} /></View>}
        {error && <Banner text={error} />}
        {!team && !error && <Muted>Loading...</Muted>}
        {tab === 'people' && team?.length === 0 && <Muted>Nobody has been chosen for {client.first_name} yet.</Muted>}
        {tab === 'people' && team?.map((p) => <Person key={p.id} p={p} name={client.first_name} />)}
        {tab === 'goals' && goals?.length === 0 && <Muted>There are no open goals in the current care plan.</Muted>}
        {tab === 'goals' && goals?.map((g) => {
          const pct = g.achieved_on ? 100 : g.tracking === 'none' ? null : Math.max(0, Math.min(100, Number(g.progress ?? 0)));
          return (
            <Card key={g.id}>
              <Muted>{g.focus}</Muted><Text style={{ fontSize: 16, fontWeight: '800', color: colors.text }}>{g.name}</Text>
              {pct !== null && <><View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: pct }} style={{ height: 10, borderRadius: 5, backgroundColor: '#e2e8f0', overflow: 'hidden' }}><View style={{ width: `${pct}%`, height: 10, borderRadius: 5, backgroundColor: g.colour ?? colors.ok }} /></View><Text style={{ color: colors.text, fontWeight: '700' }}>{g.achieved_on ? `Achieved ${formatDay(`${g.achieved_on}T12:00:00Z`, 'UTC')}` : `${Math.round(pct)}% of the way`}</Text></>}
              {g.rating !== null && <Muted>Rated {g.rating} out of 5 on average</Muted>}
            </Card>
          );
        })}
      </ScrollView>
    </Screen>
  );
}

function Person({ p, name }: { p: TeamMember; name: string }) {
  const { org } = useSession();
  const [open, setOpen] = useState(false);
  const skills = p.skills ?? [], empty = !p.about && !p.experience && !skills.length && !p.languages.length;
  return (
    <Card>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Avatar name={p.name} photo={p.photo} size={56} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 17, fontWeight: '800', color: colors.text }}>{p.name}</Text>
          <Muted>{p.visits === 0 ? `New to ${name}` : `${p.visits} visit${p.visits === 1 ? '' : 's'} with ${name}`}</Muted>
          {p.next_visit && <Muted>Next: {formatDay(p.next_visit, org.timezone)}, {formatTime(p.next_visit, org.timezone)}</Muted>}
        </View>
        <Text style={{ fontSize: 20, color: colors.muted }}>{open ? '▴' : '▾'}</Text>
      </Pressable>
      {open && <View style={{ gap: 10, marginTop: 6 }}>
        {empty && <Muted>{p.name} has not added an introduction yet.</Muted>}
        {p.about && <View><Label>About</Label><Text style={{ color: colors.text, lineHeight: 21 }}>{p.about}</Text></View>}
        {p.experience && <View><Label>Experience</Label><Text style={{ color: colors.text, lineHeight: 21 }}>{p.experience}</Text></View>}
        {skills.length > 0 && <View><Label>Skills</Label><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{skills.map((s) => <Pill key={s} text={s} />)}</View></View>}
        {p.languages.length > 0 && <View><Label>Languages</Label><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{p.languages.map((s) => <Pill key={s} text={s} tone="brand" />)}</View></View>}
      </View>}
    </Card>
  );
}
