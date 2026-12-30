"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";
import { archivedClientIds } from "@/lib/document-files";
import { ymdIn } from "@/lib/documents";
import { useAuth } from "./use-auth";
import { useOrganisation } from "./use-organisation";

/** Live counts for sidebar badges: work waiting for the office. */
export function useNavCounts() {
  const { user, isOffice } = useAuth();
  const { org } = useOrganisation();
  const timeZone = org.timezone;
  const [counts, setCounts] = useState({ requests: 0, familyRequests: 0, approvals: 0, incidents: 0, chat: 0, onboarding: 0, documents: 0, expiredStaff: 0, expiredClients: 0 });

  const load = useCallback(async () => {
    const head = { count: "exact" as const, head: true };
    const [approvals, incidents, chat, onboarding, review, expired, archived, familyRequests, requests] = await Promise.all([
      supabase.from("shifts").select("id", head).eq("deleted", false).eq("status", "Completed").is("approved_at", null),
      supabase.from("incidents").select("id", head).eq("status", "Reported"),
      supabase.from("chat_overview").select("unread"),
      supabase.from("onboarding_tasks").select("id", head).eq("status", "submitted"),
      supabase.from("documents").select("id", head).eq("archived", false).eq("status", "pending_review"),
      supabase.from("documents").select("caregiver_id,client_id").eq("archived", false).neq("status", "rejected").lt("expiry_date", ymdIn(new Date(), timeZone)).limit(1000),
      archivedClientIds(),
      supabase.from("service_requests").select("id", head).eq("state", "pending"),
      supabase.from("shift_requests").select("id", head).eq("status", "pending"),
    ]);
    const lapsed = expired.data ?? [];
    setCounts({
      approvals: approvals.count ?? 0,
      incidents: incidents.count ?? 0,
      chat: (chat.data ?? []).reduce((a: number, r: any) => a + Number(r.unread ?? 0), 0),
      onboarding: onboarding.count ?? 0,
      // staff asking for new shifts or changes; 0 before the requests migration
      requests: requests.count ?? 0,
      familyRequests: familyRequests.count ?? 0,
      // Organisation documents have no expired page of their own, so they count towards the hub.
      documents: (review.count ?? 0) + lapsed.filter((d) => !d.caregiver_id && !d.client_id).length,
      expiredStaff: lapsed.filter((d) => d.caregiver_id).length,
      expiredClients: lapsed.filter((d) => d.client_id && !archived.has(d.client_id)).length,
    });
  }, [timeZone]);

  useEffect(() => {
    if (!user || !isOffice) return;
    void load();
    const offs = ["shifts", "incidents", "chat_messages", "onboarding_tasks", "documents", "clients", "service_requests", "shift_requests"].map((t) => subscribeToTable(t, () => void load()));
    return () => offs.forEach((o) => o());
  }, [user, isOffice, load]);

  return counts;
}
