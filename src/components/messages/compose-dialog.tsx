"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { discardFile, plainError, storeFile } from "@/lib/document-files";
import { formatWhen, isoToZonedInput, zonedToIso } from "@/lib/format";
import { Refused, messageApi, type SendResult } from "@/lib/message-api";
import { ATTACHMENTS_MAX_BYTES, RECIPIENTS_MAX, SMS_MAX, cannotReceive, personalise, smsParts, type Channel } from "@/lib/messages";
import type { Client } from "@/lib/types";
import { addDays } from "@/lib/week";

/** Writes one message to one or many clients. Each client gets their own copy and never sees the others. */
export function ComposeDialog({ channel, clients, onClose, onSent }: { channel: Channel; clients: Client[]; onClose: () => void; onSent: () => void }) {
  const { user } = useAuth();
  const { org } = useOrganisation();
  const { toast } = useToast();
  const sms = channel === "sms";
  // One id for this message: pressing Send again after a lost connection cannot message anyone twice.
  const [batchId] = useState(() => crypto.randomUUID());
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [ready, setReady] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { messageApi.ready().then((r) => setReady(sms ? r.sms : r.email), (e) => { setReady(false); setError(plainError(e)); }); }, [sms]);

  const skipped = clients.map((c) => ({ c, why: cannotReceive(c, channel) })).filter((x) => x.why);
  const to = clients.filter((c) => !skipped.some((s) => s.c.id === c.id));
  const example = to[0] && personalise(body, to[0].firstName);
  // Counted on the longest version, because names are filled in for each client.
  const parts = to.map((c) => smsParts(personalise(body, c.firstName)));
  const most = parts.reduce((a, p) => (p.parts > a.parts ? p : a), smsParts(body));
  const total = parts.reduce((a, p) => a + p.parts, 0);
  const tooBig = files.reduce((a, f) => a + f.size, 0) > ATTACHMENTS_MAX_BYTES;

  async function send() {
    setBusy(true); setError(null);
    const stored: { name: string; path: string }[] = [];
    try {
      for (const f of files) { const s = await storeFile(f); stored.push({ name: s.file_name, path: s.file_path }); }
      const r = await messageApi.send({ batchId, channel, clientIds: to.map((c) => c.id), subject, body, attachments: stored });
      onSent();
      if (r.failed.length === 0) { toast({ title: r.sent + r.repeated === 1 ? `${sms ? "Text" : "Email"} sent` : `Sent to ${r.sent + r.repeated} clients` }); onClose(); }
      else setResult(r);
    } catch (e) {
      if (e instanceof Refused) stored.forEach((s) => void discardFile(s.path));
      setError(plainError(e));
    } finally { setBusy(false); }
  }
  const nameOf = (id: string) => clients.find((c) => c.id === id)?.fullName ?? "Client";

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{sms ? "Text" : "Email"} {clients.length === 1 ? clients[0].fullName : `${clients.length} clients`}</DialogTitle>
          <DialogDescription>{clients.length > 1 ? "Each client gets their own message and cannot see who else received it." : sms ? "Replies appear in their communications, and you are notified." : `Replies go to ${user?.email ?? "your email address"}.`}</DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="space-y-3 text-sm">
            <p><b>{result.sent}</b> sent, <b>{result.failed.length}</b> not sent.</p>
            <ul className="max-h-60 divide-y overflow-y-auto rounded-md border">{result.failed.map((f) => <li key={f.clientId} className="p-2"><b className="font-medium">{nameOf(f.clientId)}</b><span className="block text-destructive">{f.error}</span></li>)}</ul>
            <DialogFooter><Button onClick={onClose}>Close</Button></DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            {ready === false && !error && (
              <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">{sms ? "Texts are not connected yet. Your administrator needs to add a Twilio account." : "Email is not connected yet. Your administrator needs to add a Resend account."}</p>
            )}
            {clients.length > 1 && (
              <details className="rounded-md border p-3 text-sm"><summary className="cursor-pointer">Going to <b>{to.length}</b> client{to.length === 1 ? "" : "s"}{skipped.length > 0 && `, ${skipped.length} left out`}</summary>
                <ul className="mt-2 max-h-40 space-y-0.5 overflow-y-auto">{to.map((c) => <li key={c.id}>{c.fullName} <span className="text-muted-foreground">{sms ? c.phone : c.email}</span></li>)}{skipped.map((s) => <li key={s.c.id} className="text-muted-foreground"><s>{s.c.fullName}</s> {s.why}</li>)}</ul>
              </details>
            )}
            {clients.length === 1 && <p className="text-sm">To: {skipped[0] ? <span className="text-destructive">{skipped[0].why}. Add one to their details first.</span> : <b className="font-medium">{sms ? clients[0].phone : clients[0].email}</b>}</p>}
            {!sms && <div><Label htmlFor="m-subject">Subject</Label><Input id="m-subject" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} /></div>}
            <div>
              <div className="flex items-center justify-between gap-2"><Label htmlFor="m-body">Message</Label><Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setBody((b) => `${b}{first name}`)}>Insert first name</Button></div>
              <Textarea id="m-body" rows={sms ? 4 : 9} maxLength={sms ? SMS_MAX : 50_000} value={body} onChange={(e) => setBody(e.target.value)} />
              {sms && body && <p className="mt-1 text-xs text-muted-foreground">{most.length} characters, {most.parts} text{most.parts === 1 ? "" : "s"} each{to.length > 1 ? `, ${total} in total` : ""}. {most.parts > 1 && "Your phone company charges for each one. "}{most.unicode && "Emoji or special characters make texts shorter: 70 characters instead of 160."}</p>}
              {example && example !== body && <p className="mt-2 whitespace-pre-wrap rounded-md bg-muted p-2 text-xs"><span className="text-muted-foreground">{to[0].firstName} will read: </span>{example}</p>}
            </div>
            {!sms && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => input.current?.click()}><Paperclip className="mr-1.5 h-4 w-4" />Attach files</Button>
                  {clients.length === 1 && <Button type="button" size="sm" variant="outline" onClick={() => setNotesOpen(!notesOpen)}><FileText className="mr-1.5 h-4 w-4" />Add progress notes</Button>}
                  <input ref={input} type="file" multiple className="hidden" aria-label="Choose files to attach" onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 10)); e.target.value = ""; }} />
                </div>
                {notesOpen && <NotesPicker client={clients[0]} timeZone={org.timezone} onAdd={(t) => { setBody((b) => (b.trim() ? `${b.trimEnd()}\n\n${t}` : t)); if (!subject) setSubject(`Progress notes for ${clients[0].fullName}`); setNotesOpen(false); }} />}
                {files.map((f, i) => <p key={`${f.name}${i}`} className="flex items-center gap-1.5 text-sm"><Paperclip className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 truncate">{f.name}</span><Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></Button></p>)}
                {tooBig && <p className="text-sm text-destructive">Attachments can be 10 MB in total.</p>}
              </div>
            )}
            {to.length > RECIPIENTS_MAX && <p className="text-sm text-destructive">Send to at most {RECIPIENTS_MAX} clients at a time.</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button disabled={busy || !ready || !to.length || to.length > RECIPIENTS_MAX || !body.trim() || (!sms && !subject.trim()) || tooBig} onClick={send}>{busy ? "Sending..." : to.length > 1 ? `Send to ${to.length} clients` : "Send"}</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function NotesPicker({ client, timeZone, onAdd }: { client: Client; timeZone: string; onAdd: (text: string) => void }) {
  const today = isoToZonedInput(new Date(), timeZone).slice(0, 10);
  const [from, setFrom] = useState(addDays(today, -7));
  const [to, setTo] = useState(today);
  const [message, setMessage] = useState<string | null>(null);
  async function add() {
    try {
      const rows = await messageApi.notes(client.id, zonedToIso(`${from}T00:00`, timeZone), zonedToIso(`${addDays(to, 1)}T00:00`, timeZone));
      if (!rows.length) return setMessage("No progress notes between those dates.");
      onAdd(rows.map((n) => `${formatWhen(n.timestamp, timeZone)}, ${n.caregivers?.name ?? "Staff"}\n${n.note.trim()}`).join("\n\n"));
    } catch (e) { setMessage(plainError(e)); }
  }
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-md border p-3">
      <div><Label htmlFor="n-from" className="text-xs">From</Label><Input id="n-from" type="date" className="h-9 w-40" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
      <div><Label htmlFor="n-to" className="text-xs">To</Label><Input id="n-to" type="date" min={from} className="h-9 w-40" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      <Button size="sm" type="button" disabled={!from || !to || to < from} onClick={add}>Add to message</Button>
      <p className="w-full text-xs text-muted-foreground">{message ?? "Read them over before sending. They go in as text you can edit."}</p>
    </div>
  );
}
