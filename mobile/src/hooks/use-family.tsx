import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { useSession } from '@/hooks/use-session';
import { familyApi, type FamilyClient, type FamilyHome } from '@/lib/family';

const KEY = 'family-client';
type Ctx = { home: FamilyHome | null; client: FamilyClient | null; pick: (id: string) => void; refresh: () => Promise<void>; /** Changes whenever a request, thanks or profile is saved, so open screens reload. */ version: number; bump: () => void };
const FamilyContext = createContext<Ctx>({ home: null, client: null, pick: () => {}, refresh: async () => {}, version: 0, bump: () => {} });

/** Who is signed in as family, and whose visits they are looking at. */
export function FamilyProvider({ children }: { children: React.ReactNode }) {
  const { family } = useSession();
  const [fresh, setFresh] = useState<FamilyHome | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const home = fresh && fresh.me.id === family?.me.id ? fresh : family;
  useEffect(() => { void AsyncStorage.getItem(KEY).then((v) => v && setPicked((p) => p ?? v)).catch(() => {}); }, []);
  const refresh = useCallback(async () => { try { const h = await familyApi.home(); if (h) setFresh(h); } catch { /* keeps what is on screen */ } }, []);
  useEffect(() => { const s = AppState.addEventListener('change', (x) => { if (x === 'active') void refresh(); }); return () => s.remove(); }, [refresh]);
  const pick = useCallback((id: string) => { setPicked(id); void AsyncStorage.setItem(KEY, id).catch(() => {}); }, []);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const client = home?.clients.find((c) => c.id === picked) ?? home?.clients[0] ?? null;
  const value = useMemo(() => ({ home, client, pick, refresh, version, bump }), [home, client, pick, refresh, version, bump]);
  return <FamilyContext.Provider value={value}>{children}</FamilyContext.Provider>;
}
export const useFamily = () => useContext(FamilyContext);
