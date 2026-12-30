"use client";

import { useState } from "react";
import { Pencil, Plus, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { INFO_SECTIONS, useClientInfo, useInfoHeadings, type InfoHeading } from "@/hooks/use-client-info";
import { useToast } from "@/hooks/use-toast";
import type { Client } from "@/lib/types";
import { cn } from "@/lib/utils";

/** What support workers see about this client on their shifts. */
export function ClientStaffInfo({ client, onSaveGeneral }: { client: Client; onSaveGeneral: (text: string) => Promise<void> }) {
  const { headings, loading, available } = useInfoHeadings();
  const { entries, save, remove } = useClientInfo(client.id);
  const { toast } = useToast();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const edit = (id: string, body = "") => { setEditing(id); setDraft(body); };
  const run = async (title: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); setEditing(null); toast({ title }); }
    catch (e) { toast({ title: "Could not save", description: e instanceof Error ? e.message : String(e), variant: "destructive" }); }
    finally { setBusy(false); }
  };

  const editor = (label: string, onSave: () => void, required = false) => (
    <div className="space-y-2">
      <Textarea autoFocus aria-label={label} maxLength={5000} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || (!required && !draft.trim())} onClick={onSave}>Save</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
      </div>
    </div>
  );

  async function del(h: InfoHeading) {
    if (await confirmDialog({ title: `Remove "${h.label}"?`, description: "What is written here will be permanently deleted.", confirmLabel: "Remove", destructive: true })) await run("Removed", () => remove(h.id));
  }

  if (!available) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Information for staff</CardTitle>
        <CardDescription>Shown in the mobile app to anyone working a shift with {client.firstName}. Do not write anything here that staff should not see.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-6 lg:grid-cols-2">
          {INFO_SECTIONS.map((s) => {
            const mine = headings.filter((h) => h.section === s.key);
            const shown = mine.filter((h) => h.mandatory || entries[h.id] || editing === h.id);
            const rest = mine.filter((h) => !shown.includes(h));
            const Icon = s.key === "need_to_know" ? ShieldAlert : Sparkles;
            return (
              <section key={s.key} className="space-y-3">
                <h3 className="flex items-center gap-2 font-semibold"><Icon className={cn("h-4 w-4", s.key === "need_to_know" ? "text-amber-600" : "text-primary")} />{s.title}</h3>
                {loading && <p className="text-sm text-muted-foreground">Loading...</p>}
                {shown.map((h) => {
                  const body = entries[h.id]?.body ?? "";
                  const gap = h.mandatory && !body;
                  return (
                    <div key={h.id} className={cn("rounded-lg border p-3", gap && "border-amber-400 bg-amber-50 dark:bg-amber-500/10")}>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <p className="text-sm font-medium">{h.label}{gap && <span className="ml-2 text-xs font-normal text-amber-800 dark:text-amber-200">Required, not filled in</span>}</p>
                        {editing !== h.id && (
                          <span className="flex shrink-0">
                            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit ${h.label}`} onClick={() => edit(h.id, body)}><Pencil className="h-3.5 w-3.5" /></Button>
                            {!h.mandatory && <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Remove ${h.label}`} disabled={busy} onClick={() => void del(h)}><Trash2 className="h-3.5 w-3.5" /></Button>}
                          </span>
                        )}
                      </div>
                      {editing === h.id
                        ? editor(h.label, () => void run("Saved. Staff will see it on their shifts.", () => save(h.id, draft)), h.mandatory)
                        : body && <p className="whitespace-pre-line break-words text-sm">{body}</p>}
                    </div>
                  );
                })}
                {rest.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {rest.map((h) => <Button key={h.id} size="sm" variant="outline" className="h-8 rounded-full border-dashed" onClick={() => edit(h.id)}><Plus className="mr-1 h-3.5 w-3.5" />{h.label}</Button>)}
                  </div>
                )}
              </section>
            );
          })}
        </div>
        <section className="space-y-2 border-t pt-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">About {client.firstName}</h3>
            {editing !== "general" && <Button size="sm" variant="ghost" onClick={() => edit("general", client.generalInfo)}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit</Button>}
          </div>
          {editing === "general"
            ? editor("General information", () => void run("Saved", () => onSaveGeneral(draft)), true)
            : <p className="whitespace-pre-line break-words text-sm">{client.generalInfo || <span className="text-muted-foreground">Anything that does not fit under a heading.</span>}</p>}
        </section>
      </CardContent>
    </Card>
  );
}
