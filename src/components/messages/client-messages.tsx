"use client";

import { useCallback, useEffect, useState } from "react";
import { Mail, MessageSquareText, Paperclip } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { openFile, plainError } from "@/lib/document-files";
import { formatWhen } from "@/lib/format";
import { messageApi } from "@/lib/message-api";
import { cannotReceive, type Channel, type ClientMessage } from "@/lib/messages";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";
import type { Client } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ComposeDialog } from "./compose-dialog";

const STATUS = { sending: "Sending", sent: "Sent", failed: "Not sent", received: "Received" };

/** Every email and text to and from one client. */
export function ClientMessages({ client }: { client: Client }) {
  const { org } = useOrganisation();
  const { toast } = useToast();
  const [rows, setRows] = useState<ClientMessage[] | null>(null);
  const [people, setPeople] = useState<Map<string, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Channel | "all">("all");
  const [writing, setWriting] = useState<Channel | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await messageApi.list(client.id);
      setRows(list);
      if (list.some((m) => m.direction === "in" && !m.read_at)) void messageApi.markRead(client.id).catch(() => {});
      const ids = [...new Set(list.map((m) => m.sent_by).filter((x): x is string => !!x))];
      if (ids.length) {
        const { data } = await supabase.from("profiles").select("id,first_name,last_name,email").in("id", ids);
        setPeople(new Map((data ?? []).map((p: any) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email])));
      }
    } catch (e) { setError(plainError(e)); }
  }, [client.id]);
  useEffect(() => {
    void load();
    return subscribeToTable("client_messages", () => void load(), { filter: `client_id=eq.${client.id}` });
  }, [client.id, load]);

  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  const shown = rows?.filter((m) => filter === "all" || m.channel === filter);
  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border bg-muted/40 p-0.5" role="group" aria-label="Show">
            {(["all", "email", "sms"] as const).map((k) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} className={cn("rounded-md px-3 py-1.5 text-sm font-medium", filter === k ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>{{ all: "All", email: "Email", sms: "Texts" }[k]}</button>)}
          </div>
          <div className="flex gap-2">
            {([["email", "Email", Mail], ["sms", "Text", MessageSquareText]] as const).map(([k, l, Icon]) => {
              const why = cannotReceive(client, k);
              return <Button key={k} size="sm" variant={k === "email" ? "default" : "outline"} disabled={!!why} title={why ?? undefined} onClick={() => setWriting(k)}><Icon className="mr-1.5 h-4 w-4" />{l}</Button>;
            })}
          </div>
        </div>
        {!shown && <p className="text-sm text-muted-foreground">Loading messages...</p>}
        {shown?.length === 0 && <EmptyState icon={<Mail className="h-10 w-10" />} title="No messages yet" description="Emails and texts you send from here are kept with the client, along with their text replies. Email replies go to the inbox of whoever sent it." />}
        <ol className="space-y-3">
          {shown?.map((m) => {
            const mine = m.direction === "out";
            const Icon = m.channel === "email" ? Mail : MessageSquareText;
            return (
              <li key={m.id} className={cn("max-w-2xl rounded-lg border p-3 text-sm", mine ? "ml-auto bg-primary/5" : "bg-card", !mine && !m.read_at && "border-primary")}>
                <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <Icon className="h-3.5 w-3.5" />
                  <span>{mine ? `${(m.sent_by && people.get(m.sent_by)) || "Office"} to ${m.address}` : `${client.firstName} (${m.address})`}</span>
                  <span>{formatWhen(m.created_at, org.timezone)}</span>
                  {mine && <span className={cn(m.status === "failed" && "font-medium text-destructive")}>{STATUS[m.status]}</span>}
                  {!mine && !m.read_at && <Badge className="h-5 px-1.5 text-[10px]">New</Badge>}
                </div>
                {m.subject && <p className="break-words font-medium">{m.subject}</p>}
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
                {m.attachments.map((a) => <button key={a.path} type="button" className="mt-1.5 flex max-w-full items-center gap-1 text-xs text-primary hover:underline" onClick={() => void openFile({ file_path: a.path, file_name: a.name }).catch((e) => toast({ title: "Could not open the file", description: plainError(e), variant: "destructive" }))}><Paperclip className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{a.name}</span></button>)}
                {m.error && <p className="mt-1 text-xs text-destructive">{m.error}</p>}
              </li>
            );
          })}
        </ol>
      </CardContent>
      {writing && <ComposeDialog channel={writing} clients={[client]} onClose={() => setWriting(null)} onSent={() => void load()} />}
    </Card>
  );
}
