"use client";

import { useEffect, useState } from "react";
import { Mail } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { flushEmails } from "@/components/app/email-sender";
import { supabase } from "@/lib/supabase/client";
import type { EmailNotice } from "@/lib/types";

const OPTIONS: { id: EmailNotice; title: string; detail: string }[] = [
  { id: "requests", title: "Shift requests", detail: "The office hears about new requests and replies to advertised shifts; staff hear when theirs is approved, declined or closed." },
  { id: "cancellations", title: "Cancelled shifts", detail: "Staff hear when a shift they are on is cancelled and you chose to tell them." },
  { id: "shifts", title: "New shifts and shift problems", detail: "Staff hear when they are put on a shift, asked to confirm one or sent an advertised shift; the office hears when someone declines." },
];

type Status = { configured: boolean; counts: Record<string, number>; lastError: string | null };

/** Which in-app notices are also emailed, and whether email is set up on the server. */
export function EmailNoticesCard({ value, onChange, readOnly }: { value: EmailNotice[]; onChange: (v: EmailNotice[]) => void; readOnly: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const { data: s } = await supabase.auth.getSession();
      const res = await fetch("/api/email/flush", { headers: { Authorization: `Bearer ${s.session?.access_token}` } }).catch(() => null);
      if (live && res?.ok) setStatus(await res.json());
    })();
    return () => { live = false; };
  }, []);

  const toggle = (id: EmailNotice, on: boolean) => onChange(on ? [...new Set([...value, id])] : value.filter((v) => v !== id));
  const c = status?.counts ?? {};

  return (
    <Card id="email-notices">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Mail className="h-5 w-5" />Email notices</CardTitle>
        <CardDescription>
          Everything below always shows in the app and the dashboard bell. Tick what should also go out by email, to the address each person signs in with.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {OPTIONS.map((o) => (
          <label key={o.id} className="flex items-start gap-2 text-sm">
            <Checkbox disabled={readOnly} checked={value.includes(o.id)} onCheckedChange={(v) => toggle(o.id, !!v)} />
            <span><b>{o.title}</b><br /><span className="text-muted-foreground">{o.detail}</span></span>
          </label>
        ))}
        {status && !status.configured && (
          <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            Email sending is not set up yet, so emails wait in a queue. Add <code>RESEND_API_KEY</code> and <code>EMAIL_FROM</code>
            (for example <code>CareHub &lt;notices@yourdomain.com.au&gt;</code>) to the Vercel project, then redeploy. Emails older than 2 days are dropped rather than sent late.
          </div>
        )}
        {status && (c.sent || c.queued || c.failed || c.sending) ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Last 7 days:</span>
            {!!c.sent && <Badge variant="outline">{c.sent} sent</Badge>}
            {!!(c.queued || c.sending) && <Badge variant="outline">{(c.queued ?? 0) + (c.sending ?? 0)} waiting</Badge>}
            {!!c.failed && <Badge variant="outline" className="border-red-300 text-red-800">{c.failed} failed</Badge>}
            {status.configured && !!(c.queued || c.sending) && (
              <button type="button" className="underline" onClick={() => void flushEmails().then(() => window.location.reload())}>Send now</button>
            )}
          </div>
        ) : null}
        {status?.lastError && <p className="text-xs text-red-700">Last problem: {status.lastError}</p>}
      </CardContent>
    </Card>
  );
}
