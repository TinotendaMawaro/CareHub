"use client";

import { useEffect } from "react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";

/** Asks the server to send queued notice emails. Safe to call often: it only sends what is queued. */
export async function flushEmails(): Promise<void> {
  const { data: s } = await supabase.auth.getSession();
  if (!s.session) return;
  await fetch("/api/email/flush", { method: "POST", headers: { Authorization: `Bearer ${s.session.access_token}` } }).catch(() => {});
}

/**
 * While someone in the office has the dashboard open, queued emails go out within seconds: the
 * queue is watched and flushed shortly after anything is added. Also flushes once on load, to
 * pick up anything queued while nobody was signed in.
 */
export function EmailSender() {
  const { isOffice } = useAuth();
  useEffect(() => {
    if (!isOffice) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void flushEmails(), 3000);
    };
    soon();
    const off = subscribeToTable("email_outbox", soon, { event: "INSERT" });
    return () => { clearTimeout(timer); off(); };
  }, [isOffice]);
  return null;
}
