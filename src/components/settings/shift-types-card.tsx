"use client";

import { confirmDialog } from "@/components/ui/app-dialogs";
import { useEffect, useState } from "react";
import { Archive, ArchiveRestore, Lock, Moon, Plus, Star } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { useToast } from "@/hooks/use-toast";
import type { ShiftType } from "@/lib/types";
import { cn } from "@/lib/utils";

const PALETTE = ["#0EA5E9", "#EC4899", "#10B981", "#F59E0B", "#8B5CF6", "#EF4444", "#14B8A6", "#64748B"];
type Draft = { name: string; colour: string; externalId: string; sleepover: boolean };
const draftOf = (t: ShiftType): Draft => ({ name: t.name, colour: t.colour, externalId: t.externalId ?? "", sleepover: !!t.sleepover });

/**
 * Name and colour each kind of shift. Colours show on every shift in the roster; the external ID
 * goes out with payroll and accounting exports; sleepover types make a shift a sleepover.
 */
export function ShiftTypesCard({ canEdit }: { canEdit: boolean }) {
  const { types, archived, loading, save, archive, restore, makeDefault } = useShiftTypes();
  const { toast } = useToast();
  const [rows, setRows] = useState<Record<string, Draft>>({});
  const [fresh, setFresh] = useState<Draft>({ name: "", colour: PALETTE[0], externalId: "", sleepover: false });
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    setRows(Object.fromEntries(types.map((t) => [t.id, draftOf(t)])));
  }, [types]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); toast({ title: label }); }
    catch (e) { toast({ title: "Could not save", description: e instanceof Error ? e.message : String(e), variant: "destructive" }); }
    finally { setBusy(false); }
  };

  const changed = (t: ShiftType) => {
    const r = rows[t.id];
    if (!r) return false;
    const o = draftOf(t);
    return r.name.trim() !== o.name || r.colour.toUpperCase() !== o.colour.toUpperCase() || r.externalId.trim() !== o.externalId || r.sleepover !== o.sleepover;
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Shift types</CardTitle>
          <CardDescription>
            Each type has a colour that shows on the roster. Add an external ID to match your payroll or accounting codes.
            Shifts of a <Moon className="inline h-3.5 w-3.5" /> sleepover type are priced as sleepovers.
          </CardDescription>
        </div>
        {archived.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Switch checked={showArchived} onCheckedChange={setShowArchived} />Show archived ({archived.length})
          </label>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        {loading && <p className="text-sm text-muted-foreground">Loading...</p>}
        {types.map((t) => {
          const r = rows[t.id] ?? draftOf(t);
          const put = (p: Partial<Draft>) => setRows({ ...rows, [t.id]: { ...r, ...p } });
          return (
            <div key={t.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
              <input type="color" aria-label={`Colour for ${t.name}`} disabled={!canEdit || busy} value={r.colour}
                onChange={(e) => put({ colour: e.target.value })}
                className="h-9 w-10 shrink-0 cursor-pointer rounded border bg-transparent p-0.5 disabled:cursor-not-allowed" />
              <Input aria-label="Type name" disabled={!canEdit || busy} value={r.name} maxLength={40}
                onChange={(e) => put({ name: e.target.value })} className="h-9 min-w-[9rem] flex-1" />
              <Input aria-label={`External ID for ${t.name}`} placeholder="External ID" disabled={!canEdit || busy} value={r.externalId} maxLength={40}
                onChange={(e) => put({ externalId: e.target.value })} className="h-9 w-32 font-mono text-xs" />
              <button type="button" disabled={!canEdit || busy || t.isSystem} aria-pressed={r.sleepover}
                title={t.isSystem ? "Built-in sleepover type" : r.sleepover ? "Shifts of this type are sleepovers" : "Make this a sleepover type"}
                onClick={() => put({ sleepover: !r.sleepover })}
                className={cn("flex h-9 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed",
                  r.sleepover ? "border-violet-300 bg-violet-50 text-violet-800 dark:bg-violet-950/40 dark:text-violet-200" : "text-muted-foreground hover:bg-muted")}>
                <Moon className="h-3.5 w-3.5" />Sleepover
              </button>
              {t.isSystem && <Badge variant="outline" className="gap-1" title="Built in: can be renamed and recoloured, not archived"><Lock className="h-3 w-3" />Built in</Badge>}
              {t.isDefault ? (
                <Badge variant="secondary" className="gap-1"><Star className="h-3 w-3" />Default</Badge>
              ) : canEdit && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(`${t.name} is now the default`, () => makeDefault(t.id))}>Make default</Button>
              )}
              {canEdit && changed(t) && (
                <Button size="sm" disabled={busy || !r.name.trim()} onClick={() => run("Type saved", () => save({ id: t.id, ...r }))}>Save</Button>
              )}
              {canEdit && !t.isDefault && !t.isSystem && (
                <Button size="icon" variant="ghost" aria-label={`Archive ${t.name}`} disabled={busy}
                  onClick={async () => { if (await confirmDialog({ title: `Archive "${t.name}"?`, description: "Existing shifts keep it; it won't be offered for new shifts. You can restore it later.", confirmLabel: "Archive" })) void run("Type archived", () => archive(t.id)); }}>
                  <Archive className="h-4 w-4" />
                </Button>
              )}
            </div>
          );
        })}

        {showArchived && archived.map((t) => (
          <div key={t.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed bg-muted/30 p-2 text-sm text-muted-foreground">
            <span className="h-4 w-4 shrink-0 rounded-full opacity-60" style={{ background: t.colour }} />
            <span className="flex-1 line-through decoration-muted-foreground/40">{t.name}</span>
            {t.externalId && <span className="font-mono text-xs">{t.externalId}</span>}
            <Badge variant="outline">Archived</Badge>
            {canEdit && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(`${t.name} restored`, () => restore(t.id))}>
                <ArchiveRestore className="mr-1 h-4 w-4" />Restore
              </Button>
            )}
          </div>
        ))}

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed p-2">
            <input type="color" aria-label="Colour for the new type" value={fresh.colour}
              onChange={(e) => setFresh({ ...fresh, colour: e.target.value })}
              className="h-9 w-10 shrink-0 cursor-pointer rounded border bg-transparent p-0.5" />
            <Input placeholder="New type, e.g. Respite" aria-label="New type name" value={fresh.name} maxLength={40}
              onChange={(e) => setFresh({ ...fresh, name: e.target.value })} className="h-9 min-w-[9rem] flex-1" />
            <Input placeholder="External ID" aria-label="External ID for the new type" value={fresh.externalId} maxLength={40}
              onChange={(e) => setFresh({ ...fresh, externalId: e.target.value })} className="h-9 w-32 font-mono text-xs" />
            <button type="button" aria-pressed={fresh.sleepover} onClick={() => setFresh({ ...fresh, sleepover: !fresh.sleepover })}
              className={cn("flex h-9 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors",
                fresh.sleepover ? "border-violet-300 bg-violet-50 text-violet-800" : "text-muted-foreground hover:bg-muted")}>
              <Moon className="h-3.5 w-3.5" />Sleepover
            </button>
            <Button size="sm" disabled={busy || !fresh.name.trim()}
              onClick={() => run("Type added", async () => {
                await save(fresh);
                setFresh({ name: "", colour: PALETTE[(types.length + 1) % PALETTE.length], externalId: "", sleepover: false });
              })}>
              <Plus className="mr-1 h-4 w-4" />Add
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
