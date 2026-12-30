"use client";

import { useMemo, useState } from "react";
import { Building2, Check, LayoutTemplate, Moon, Pencil, Plus, Search, Trash2, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFacilities } from "@/hooks/use-facilities";
import { useShiftTemplates, type ShiftTemplate } from "@/hooks/use-shift-templates";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { askConfirm } from "@/components/ui/ask";

const selectCls = "h-9 rounded-md border border-input bg-background px-2 text-sm";

/**
 * Saved shift setups. Use one to open New shifts already filled in; to change what a template
 * holds, use it, adjust the form, and choose "Update" under Save as template.
 */
export function ShiftTemplatesDialog({ open, onClose, onUse, onNew }: {
  open: boolean; onClose: () => void; onUse: (t: ShiftTemplate) => void; onNew: () => void;
}) {
  const { templates, loading, rename, remove } = useShiftTemplates(open);
  const { types } = useShiftTypes();
  const { facilities: sites } = useFacilities();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [site, setSite] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string; description: string } | null>(null);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return templates.filter((x) =>
      (!t || x.name.toLowerCase().includes(t) || (x.description ?? "").toLowerCase().includes(t))
      && (!type || x.shiftTypeId === type) && (!site || x.siteId === site));
  }, [templates, q, type, site]);

  async function run(label: string, fn: () => Promise<void>) {
    try { await fn(); toast({ title: label }); }
    catch (e) { toast({ title: "Could not save", description: e instanceof Error ? e.message : String(e), variant: "destructive" }); }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[88vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><LayoutTemplate className="h-5 w-5 text-primary" />Shift templates</DialogTitle>
          <DialogDescription>
            Setups you roster again and again: clients, staff, times, billing, tasks and instructions. Use one to open New shifts filled in, then pick the dates.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[12rem] flex-1">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-9 pl-8" placeholder="Find a template" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a template" />
          </div>
          <select className={selectCls} value={type} onChange={(e) => setType(e.target.value)} aria-label="Shift type">
            <option value="">Any shift type</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select className={selectCls} value={site} onChange={(e) => setSite(e.target.value)} aria-label="Site">
            <option value="">Any site</option>
            {sites.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <Button onClick={onNew}><Plus className="mr-1 h-4 w-4" />New template</Button>
        </div>

        {loading ? (
          <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-lg bg-muted" />)}</div>
        ) : list.length === 0 ? (
          <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            {templates.length === 0
              ? <>No templates yet. Open <span className="font-medium text-foreground">New template</span>, fill in the shift, and choose <span className="font-medium text-foreground">Save as template</span>.</>
              : "No template matches these filters."}
          </div>
        ) : (
          <ul className="divide-y rounded-lg border">
            {list.map((t) => {
              const b = t.body;
              const typeName = types.find((x) => x.id === t.shiftTypeId);
              const siteName = sites.find((s: any) => s.id === t.siteId) as { name: string } | undefined;
              const times = (b.blocks ?? []).map((x) => `${x.start_time}-${x.end_time}`).join(", ");
              const isEditing = editing?.id === t.id;
              return (
                <li key={t.id} className="flex flex-wrap items-start gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <div className="grid gap-1.5">
                        <Input value={editing.name} maxLength={80} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label="Template name" />
                        <Input value={editing.description} maxLength={300} placeholder="Description" onChange={(e) => setEditing({ ...editing, description: e.target.value })} aria-label="Description" />
                      </div>
                    ) : (
                      <>
                        <p className="flex items-center gap-2 font-medium">
                          {typeName && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: typeName.colour }} />}
                          <span className="truncate">{t.name}</span>
                        </p>
                        {t.description && <p className="truncate text-xs text-muted-foreground">{t.description}</p>}
                      </>
                    )}
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {times && <span className="tabular-nums">{times}</span>}
                      {(b.blocks ?? []).some((x) => x.is_sleepover) && <span className="flex items-center gap-1"><Moon className="h-3 w-3" />Sleepover</span>}
                      <span className="flex items-center gap-1"><Users className="h-3 w-3" />{b.clientIds?.length ?? 0} client{b.clientIds?.length === 1 ? "" : "s"}, {b.workerIds?.length ?? 0} staff</span>
                      {siteName && <span className="flex items-center gap-1"><Building2 className="h-3 w-3" />{siteName.name}</span>}
                      {b.billing && b.billing !== "standard" && <span>{b.billing === "cover" ? "Care cover" : "Billing only"}</span>}
                      <span>{t.useCount ? `Used ${t.useCount} time${t.useCount === 1 ? "" : "s"}` : "Not used yet"}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {isEditing ? (
                      <>
                        <Button size="icon" variant="ghost" aria-label="Save name" disabled={!editing.name.trim()}
                          onClick={() => void run("Template renamed", async () => { await rename(t.id, editing.name, editing.description); setEditing(null); })}><Check className="h-4 w-4" /></Button>
                        <Button size="icon" variant="ghost" aria-label="Stop editing" onClick={() => setEditing(null)}><X className="h-4 w-4" /></Button>
                      </>
                    ) : (
                      <>
                        <Button size="sm" onClick={() => onUse(t)}>Use</Button>
                        <Button size="icon" variant="ghost" aria-label={`Rename ${t.name}`} onClick={() => setEditing({ id: t.id, name: t.name, description: t.description ?? "" })}><Pencil className="h-4 w-4" /></Button>
                        <Button size="icon" variant="ghost" aria-label={`Delete ${t.name}`} className={cn("text-muted-foreground hover:text-destructive")}
                          onClick={async () => await askConfirm(`Delete the template "${t.name}"? Shifts made from it are not affected.`) && void run("Template deleted", () => remove(t.id))}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">To change what a template holds: Use it, adjust the form, then Save as template and choose Update.</p>
      </DialogContent>
    </Dialog>
  );
}
