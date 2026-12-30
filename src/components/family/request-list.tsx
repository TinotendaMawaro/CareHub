"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { REQUEST_KIND, familyApi, type ServiceRequest } from "@/lib/family-api";
import { formatTime, formatWhen } from "@/lib/format";
import { subscribeToTable } from "@/lib/supabase/realtime";

type Answer = { r: ServiceRequest; how: "approve" | "decline" | "done" | "reply" };
const STATE = { approved: "Approved", declined: "Declined", withdrawn: "Withdrawn", pending: "Waiting" } as const;

/** Requests from families, with the buttons that answer them. */
export function RequestList({ clientId, open }: { clientId?: string; open: boolean }) {
  const { org } = useOrganisation();
  const { toast } = useToast();
  const [rows, setRows] = useState<ServiceRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [text, setText] = useState("");

  const load = useCallback(() => familyApi.requests({ client: clientId, open }).then((r) => { setRows(r); setError(null); }).catch((e) => setError(plainError(e))), [clientId, open]);
  useEffect(() => { setRows(null); void load(); return subscribeToTable("service_requests", () => void load()); }, [load]);

  const when = (a: string, b: string) => `${formatWhen(a, org.timezone)}-${formatTime(b, org.timezone)}`;
  const ask = (r: ServiceRequest, how: Answer["how"]) => { setText(""); setAnswer({ r, how }); };
  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  if (!rows) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (!rows.length) return <p className="py-6 text-sm text-muted-foreground">{open ? "Nothing is waiting for an answer." : "No requests have been answered yet."}</p>;
  return (
    <>
      <ul className="space-y-3">
        {rows.map((r) => {
          const start = r.start_time ?? r.shifts?.start_time, end = r.end_time ?? r.shifts?.end_time;
          return (
            <li key={r.id}><Card className="space-y-2 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium"><Badge variant="secondary">{REQUEST_KIND[r.kind]}</Badge>{r.clients && <Link className="hover:underline" href={`/dashboard/clients/${r.client_id}?tab=family`}>{r.clients.first_name} {r.clients.last_name}</Link>}</p>
                  <p className="text-xs text-muted-foreground">{r.contact_name}, {formatWhen(r.created_at, org.timezone)}</p>
                </div>
                {!open && <Badge variant="outline">{r.kind === "message" && r.state === "approved" ? "Replied" : STATE[r.state]}</Badge>}
              </div>
              {start && end && r.kind !== "change" && <p className="text-sm">{when(start, end)}{r.shift_types ? `, ${r.shift_types.name}` : ""}{r.caregivers ? `, asked for ${r.caregivers.name}` : ""}</p>}
              {r.kind === "change" && r.shifts && <p className="text-sm text-muted-foreground">Visit on {when(r.shifts.start_time, r.shifts.end_time)}</p>}
              {r.changes.length > 0 && <dl className="space-y-1 text-sm">{r.changes.map((c) => <div key={c.field} className="flex flex-wrap items-center gap-x-2"><dt className="font-medium">{c.field}:</dt><dd className="flex flex-wrap items-center gap-x-2"><span className="text-muted-foreground line-through">{c.from || "None"}</span><ArrowRight aria-label="to" className="h-3.5 w-3.5" />{c.to || "None"}</dd></div>)}</dl>}
              {r.kind === "new" && r.address && <p className="text-sm">At {r.address}</p>}
              {r.kind === "new" && !!r.tasks?.length && <p className="text-sm">Tasks: {r.tasks.map((t) => t.label + (t.mandatory ? " (required)" : "")).join(", ")}</p>}
              {r.note && <blockquote className="whitespace-pre-line break-words border-l-2 pl-3 text-sm">{r.note}</blockquote>}
              {r.reply && <p className="whitespace-pre-line break-words text-sm text-muted-foreground">Your reply: {r.reply}</p>}
              {open && <div className="flex flex-wrap gap-2 pt-1">
                {r.kind === "message" ? <Button size="sm" onClick={() => ask(r, "reply")}>Reply</Button> : <>
                  <Button size="sm" onClick={() => ask(r, "approve")}>Approve</Button>
                  <Button size="sm" variant="outline" onClick={() => ask(r, "decline")}>Decline</Button>
                  <Button size="sm" variant="ghost" onClick={() => ask(r, "done")}>I made the change myself</Button>
                </>}
              </div>}
            </Card></li>
          );
        })}
      </ul>
      {answer && (() => {
        const { r, how } = answer, must = how === "decline" || how === "reply";
        return (
          <FormDialog onClose={() => setAnswer(null)} ready={!must || !!text.trim()}
            title={how === "reply" ? `Reply to ${r.contact_name}` : how === "decline" ? "Decline this request" : how === "done" ? "Mark as done" : { new: "Create this shift", change: "Change this shift", cancel: "Cancel this shift", message: "" }[r.kind]}
            hint={how === "approve" ? { new: `The shift goes on the schedule and is charged like ${r.clients?.first_name ?? "the client"}'s latest visit. Check its price afterwards.`, change: "The changes above are made and staff are told.", cancel: "It is recorded as cancelled by the client and staff are told.", message: "" }[r.kind] : how === "done" ? "Nothing on the schedule changes. The family is told their request was approved." : undefined}
            save={how === "reply" ? "Send reply" : how === "decline" ? "Decline" : how === "done" ? "Mark as done" : "Approve"}
            onSave={async () => { await familyApi.decide(r.id, how !== "decline", text, how === "approve"); setAnswer(null); toast({ title: how === "reply" ? "Reply sent" : how === "decline" ? "Declined" : "Approved" }); await load(); }}>
            <div><Label htmlFor="rq-reply">{how === "decline" ? "Why not? The family sees this" : how === "reply" ? "Reply" : "Message to the family (optional)"}</Label><Textarea id="rq-reply" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></div>
          </FormDialog>
        );
      })()}
    </>
  );
}
