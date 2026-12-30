"use client";

import { useCallback, useEffect, useState } from "react";
import { facilityApi, type Facility } from "@/lib/facilities";

/** Every facility in use, main ones and sub facilities alike. */
export function useFacilities() {
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try { setFacilities(await facilityApi.list()); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { facilities, loading, error, reload };
}
