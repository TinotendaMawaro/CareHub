"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, MoreHorizontal, UserPlus } from "lucide-react";
import { RequestList } from "./request-list";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Check, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { SHARES, familyApi, type FamilyLink } from "@/lib/family-api";
import { formatWhen } from "@/lib/format";

const RELATIONSHIPS = ["Parent", "Guardian", "Nominee", "Partner", "Sibling", "Child", "Friend", "Support coordinator"];
const START = { can_request: true, see_notes: false, see_files: false, see_goals: false };

export function ClientFamily({ clientId, clientName }: { clientId: string; clientName: string }) {
  const { org } = useOrganisation();
  const { toast } = useToast();
  const [rows, setRows] = useState<FamilyLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [link, setLink] = useState<{ name: string; email: string; link: string; emailed: boolean; error?: string } | null>(null);

  const load = useCallback(() => familyApi.links(clientId).then((r) => { setRows(r); setError(null); }).catch((e) => setError(plainError(e))), [clientId]);
  useEffect(() => { void load(); }, [load]);
  const attempt = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { toast({ title: "Could not do that", description: plainError(e), variant: "destructive" }); } await load(); };
  const invite = (c: { id: string; full_name: string; email: string }) => attempt(async () => setLink({ name: c.full_name, email: c.email, ...(await familyApi.invite(c.id)) }));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div><CardTitle>Family access</CardTitle><CardDescription>People who can follow {clientName}&apos;s visits in the app. They see only what you turn on.</CardDescription></div>
          <Button size="sm" onClick={() => setAdding(true)}><UserPlus className="mr-1.5 h-4 w-4" />Invite someone</Button>
        </CardHeader>
        <CardContent>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : !rows ? <p className="text-sm text-muted-foreground">Loading...</p> : rows.length === 0 ? <p className="text-sm text-muted-foreground">Nobody has access yet.</p> : (
            <ul className="divide-y">
              {rows.map((l) => {
                const c = l.family_contacts;
                return (
                  <li key={l.contact_id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 font-medium">{c.full_name}{l.relationship && <span className="text-sm font-normal text-muted-foreground">{l.relationship}</span>}{!c.active ? <Badge variant="destructive">Access off</Badge> : !c.user_id && <Badge variant="outline">Not signed up yet</Badge>}</p>
                        <p className="break-words text-sm text-muted-foreground">{c.email}{c.phone ? `, ${c.phone}` : ""}</p>
                        {c.user_id && <p className="text-xs text-muted-foreground">{c.last_seen_at ? `Last opened the app ${formatWhen(c.last_seen_at, org.timezone)}` : "Has not opened the app yet"}</p>}
                      </div>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" aria-label={`Options for ${c.full_name}`}><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {c.active && <DropdownMenuItem onSelect={() => void invite(c)}>{c.user_id ? "Send a new password link" : "Send the invitation again"}</DropdownMenuItem>}
                          <DropdownMenuItem onSelect={() => void attempt(() => familyApi.setActive(c.id, !c.active))}>{c.active ? "Turn off their login" : "Turn on their login"}</DropdownMenuItem>
                          <DropdownMenuItem className="text-destructive" onSelect={async () => { if (await confirmDialog({ title: `Remove ${c.full_name}?`, description: `They will no longer see anything about ${clientName}.`, confirmLabel: "Remove", destructive: true })) void attempt(() => familyApi.unlink(l)); }}>Remove from {clientName}</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {SHARES.map((s) => <Check key={s.key} on={l[s.key]} set={(on) => { setRows(rows.map((x) => (x === l ? { ...l, [s.key]: on } : x))); void attempt(() => familyApi.setLink(l, { [s.key]: on })); }}>{s.label}<span className="block text-xs text-muted-foreground">{s.hint}</span></Check>)}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card><CardHeader><CardTitle>Waiting for your answer</CardTitle></CardHeader><CardContent><RequestList clientId={clientId} open /></CardContent></Card>
      {adding && <InviteDialog clientId={clientId} clientName={clientName} onClose={() => setAdding(false)} onAdded={async (c) => { setAdding(false); await load(); if (!c.user_id) await invite(c); else toast({ title: `${c.full_name} can now see ${clientName}`, description: "They already have a login." }); }} />}
      {link && (
        <Dialog open onOpenChange={(o) => !o && setLink(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>{link.emailed ? "Invitation sent" : "Send them this link"}</DialogTitle><DialogDescription>{link.emailed ? `It was emailed to ${link.email}. You can also share the link yourself.` : link.error ? `The email did not go: ${link.error}` : "Email is not connected yet, so copy the link and send it to them yourself."}</DialogDescription></DialogHeader>
            <div className="flex gap-2"><Input readOnly aria-label="Invitation link" value={link.link} onFocus={(e) => e.target.select()} /><Button type="button" onClick={async () => { try { await navigator.clipboard.writeText(link.link); toast({ title: "Link copied" }); } catch { toast({ title: "Select the link and copy it", variant: "destructive" }); } }}><Copy className="mr-1.5 h-4 w-4" />Copy</Button></div>
            <p className="text-sm text-muted-foreground">Send it only to {link.name}. Anyone with the link can choose the password. It works once, for 7 days.</p>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function InviteDialog({ clientId, clientName, onClose, onAdded }: { clientId: string; clientName: string; onClose: () => void; onAdded: (c: Awaited<ReturnType<typeof familyApi.add>>) => Promise<void> }) {
  const [v, setV] = useState({ full_name: "", email: "", phone: "", relationship: "" });
  const [share, setShare] = useState(START);
  return (
    <FormDialog title="Invite someone" hint={`They choose a password, then see ${clientName}'s visits in the app.`} save="Invite" ready={!!v.full_name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email.trim())} onClose={onClose}
      onSave={async () => { const c = await familyApi.add(clientId, { full_name: v.full_name.trim(), email: v.email, phone: v.phone.trim() || null }, { ...share, relationship: v.relationship.trim() || null }); await onAdded(c); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div><Label htmlFor="fi-name">Name</Label><Input id="fi-name" maxLength={120} value={v.full_name} onChange={(e) => setV({ ...v, full_name: e.target.value })} /></div>
        <div><Label htmlFor="fi-rel">Relationship</Label><Input id="fi-rel" list="fi-rels" maxLength={60} value={v.relationship} onChange={(e) => setV({ ...v, relationship: e.target.value })} /><datalist id="fi-rels">{RELATIONSHIPS.map((r) => <option key={r} value={r} />)}</datalist></div>
        <div><Label htmlFor="fi-email">Email</Label><Input id="fi-email" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></div>
        <div><Label htmlFor="fi-phone">Phone (optional)</Label><Input id="fi-phone" type="tel" maxLength={40} value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></div>
      </div>
      <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">What they can do</legend><p className="text-xs text-muted-foreground">They always see visit times, the address, tasks and who is coming.</p>
        {SHARES.map((s) => <Check key={s.key} on={share[s.key]} set={(on) => setShare({ ...share, [s.key]: on })}>{s.label}<span className="block text-xs text-muted-foreground">{s.hint}</span></Check>)}</fieldset>
    </FormDialog>
  );
}
