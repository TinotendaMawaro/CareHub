"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { INFO_SECTIONS, useInfoHeadings, type InfoHeading, type InfoSection } from "@/hooks/use-client-info";
import { useToast } from "@/hooks/use-toast";

/** The headings staff information is organised under, for every client. */
export function InfoHeadingsCard({ canEdit }: { canEdit: boolean }) {
  const { headings, loading, available, save, usage, remove } = useInfoHeadings();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [fresh, setFresh] = useState<Record<InfoSection, string>>({ need_to_know: "", good_to_know: "" });

  const run = async (title: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); toast({ title }); }
    catch (e) { toast({ title: "Could not save", description: e instanceof Error ? e.message : String(e), variant: "destructive" }); }
    finally { setBusy(false); }
  };

  async function del(h: InfoHeading) {
    try {
      const n = await usage(h.id);
      const ok = await confirmDialog({
        title: `Delete "${h.label}"?`, confirmLabel: "Delete heading", destructive: true,
        description: n ? `${n} client${n === 1 ? " has" : "s have"} information under this heading. It will be permanently deleted.` : "No client has anything written under it.",
      });
      if (ok) await run("Heading deleted", () => remove(h.id));
    } catch (e) {
      toast({ title: "Could not delete", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Information for staff</CardTitle>
        <CardDescription>Headings you fill in on each client&apos;s profile. Staff see them in the mobile app on that client&apos;s shifts. Required headings appear for every client and are flagged until filled in.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-2">
        {!available && <p className="text-sm text-muted-foreground lg:col-span-2">The database needs the client lifecycle update before you can manage headings.</p>}
        {available && INFO_SECTIONS.map((s) => {
          const list = headings.filter((h) => h.section === s.key);
          const add = () => run("Heading added", async () => {
            await save({ section: s.key, label: fresh[s.key], mandatory: false, sort: Math.max(-1, ...list.map((h) => h.sort)) + 1 });
            setFresh((f) => ({ ...f, [s.key]: "" }));
          });
          return (
            <section key={s.key} className="space-y-2">
              <div><h3 className="font-semibold">{s.title}</h3><p className="text-xs text-muted-foreground">{s.hint}</p></div>
              {loading && <p className="text-sm text-muted-foreground">Loading...</p>}
              {list.map((h) => {
                const name = names[h.id] ?? h.label;
                return (
                  <div key={h.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
                    <Input aria-label="Heading" className="h-9 min-w-[9rem] flex-1" maxLength={80} disabled={!canEdit || busy} value={name} onChange={(e) => setNames({ ...names, [h.id]: e.target.value })} />
                    {name.trim() !== h.label && <Button size="sm" disabled={busy || !name.trim()} onClick={() => run("Heading renamed", () => save({ ...h, label: name }))}>Save</Button>}
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Switch checked={h.mandatory} disabled={!canEdit || busy} aria-label={`${h.label} is required`} onCheckedChange={(v) => run(v ? "Now required for every client" : "Now optional", () => save({ ...h, mandatory: v }))} />
                      Required
                    </label>
                    {canEdit && <Button size="icon" variant="ghost" disabled={busy} aria-label={`Delete ${h.label}`} onClick={() => void del(h)}><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                );
              })}
              {canEdit && (
                <form className="flex gap-2 rounded-lg border border-dashed p-2" onSubmit={(e) => { e.preventDefault(); if (fresh[s.key].trim()) void add(); }}>
                  <Input aria-label={`New heading in ${s.title}`} placeholder="New heading" className="h-9" maxLength={80} value={fresh[s.key]} onChange={(e) => setFresh({ ...fresh, [s.key]: e.target.value })} />
                  <Button type="submit" size="sm" disabled={busy || !fresh[s.key].trim()}><Plus className="mr-1 h-4 w-4" />Add</Button>
                </form>
              )}
            </section>
          );
        })}
      </CardContent>
    </Card>
  );
}
