"use client";

import { useMemo, useState } from "react";
import { Check, Plus, Search, Trash2, Users } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useStaffTeams, type StaffTeam } from "@/hooks/use-staff-teams";
import { useToast } from "@/hooks/use-toast";
import { initials } from "@/lib/avatar";
import { cn } from "@/lib/utils";
import { askConfirm } from "@/components/ui/ask";

const PALETTE = ["#6366F1", "#0EA5E9", "#10B981", "#F59E0B", "#EC4899", "#14B8A6", "#EF4444", "#64748B"];

/** Groups of staff, e.g. "Weekend team" or "Maple House". Advertise a shift to a whole team at once. */
export function TeamsCard({ canEdit }: { canEdit: boolean }) {
  const { teams, loading, missing, create, update, remove, setMember } = useStaffTeams();
  const { caregivers } = useCaregivers();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (label: string | null, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); if (label) toast({ title: label }); }
    catch (e) { toast({ title: "Could not save", description: e instanceof Error ? e.message : String(e), variant: "destructive" }); }
    finally { setBusy(false); }
  };

  const add = () => name.trim() && run(`${name.trim()} added`, async () => {
    await create(name, PALETTE[teams.length % PALETTE.length]);
    setName("");
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Users className="h-5 w-5" />Teams</CardTitle>
        <CardDescription>Group your staff, for example by area, house or skill. You can advertise a shift to a whole team and filter the roster by team.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {missing && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">Teams need the latest database update (migration 20261124000000).</p>}
        {loading && !missing && <p className="text-sm text-muted-foreground">Loading...</p>}
        {!loading && !missing && teams.length === 0 && <p className="text-sm text-muted-foreground">No teams yet.</p>}
        <div className="grid gap-3 md:grid-cols-2">
          {teams.map((t) => (
            <TeamTile key={t.id} team={t} canEdit={canEdit} busy={busy} caregivers={caregivers}
              onRename={(n) => n.trim() && n.trim() !== t.name && run("Team renamed", () => update(t.id, { name: n }))}
              onColour={(c) => run(null, () => update(t.id, { colour: c }))}
              onToggle={(cg, on) => run(null, () => setMember(t.id, cg, on))}
              onRemove={async () => await askConfirm(`Remove the team "${t.name}"? Staff stay as they are; only the group goes.`) && run("Team removed", () => remove(t.id))} />
          ))}
        </div>
        {canEdit && !missing && (
          <div className="flex gap-2">
            <Input placeholder="New team, e.g. Weekend team" aria-label="New team name" value={name} maxLength={60}
              onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } }} />
            <Button disabled={busy || !name.trim()} onClick={() => void add()}><Plus className="mr-1 h-4 w-4" />Add team</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TeamTile({ team, canEdit, busy, caregivers, onRename, onColour, onToggle, onRemove }: {
  team: StaffTeam; canEdit: boolean; busy: boolean;
  caregivers: { id: string; name: string; profilePictureUrl?: string; contractStatus?: string }[];
  onRename: (n: string) => void; onColour: (c: string) => void; onToggle: (cg: string, on: boolean) => void; onRemove: () => void;
}) {
  const [term, setTerm] = useState("");
  const inTeam = useMemo(() => new Set(team.members), [team.members]);
  const people = caregivers.filter((c) => inTeam.has(c.id));
  const choices = caregivers
    .filter((c) => c.contractStatus === "Active" || inTeam.has(c.id))
    .filter((c) => !term.trim() || c.name.toLowerCase().includes(term.trim().toLowerCase()))
    .sort((a, b) => Number(inTeam.has(b.id)) - Number(inTeam.has(a.id)) || a.name.localeCompare(b.name));

  return (
    <div className="relative overflow-hidden rounded-xl border bg-card p-3 shadow-sm">
      <span aria-hidden className="absolute inset-x-0 top-0 h-1" style={{ background: team.colour }} />
      <div className="flex items-center gap-2">
        <input type="color" aria-label={`Colour for ${team.name}`} disabled={!canEdit || busy} defaultValue={team.colour}
          onBlur={(e) => e.target.value.toUpperCase() !== team.colour.toUpperCase() && onColour(e.target.value)}
          className="h-7 w-8 shrink-0 cursor-pointer rounded border bg-transparent p-0.5 disabled:cursor-not-allowed" />
        <Input key={team.name} defaultValue={team.name} aria-label="Team name" disabled={!canEdit || busy} maxLength={60}
          onBlur={(e) => onRename(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className="h-8 flex-1 border-transparent px-1 font-semibold shadow-none hover:border-input focus:border-input" />
        {canEdit && (
          <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground" aria-label={`Remove ${team.name}`} disabled={busy} onClick={onRemove}>
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <div className="flex -space-x-2">
          {people.slice(0, 6).map((p) => (
            <Avatar key={p.id} className="h-7 w-7 ring-2 ring-card" title={p.name}>
              {p.profilePictureUrl && <AvatarImage src={p.profilePictureUrl} alt="" className="object-cover" />}
              <AvatarFallback className="text-[10px]">{initials(p.name)}</AvatarFallback>
            </Avatar>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">
          {people.length === 0 ? "No one yet" : people.length > 6 ? `+${people.length - 6} more · ${people.length} staff` : `${people.length} staff`}
        </span>
        {canEdit && (
          <Popover>
            <PopoverTrigger asChild><Button size="sm" variant="outline" className="ml-auto h-7">Members</Button></PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-2">
              <div className="relative mb-2">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="h-8 pl-8" placeholder="Find staff" aria-label="Find staff" value={term} onChange={(e) => setTerm(e.target.value)} autoFocus />
              </div>
              <ul className="max-h-64 overflow-y-auto">
                {choices.map((c) => {
                  const on = inTeam.has(c.id);
                  return (
                    <li key={c.id}>
                      <button type="button" disabled={busy} onClick={() => onToggle(c.id, !on)} aria-pressed={on}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-60">
                        <span className={cn("flex h-4 w-4 items-center justify-center rounded border", on && "border-primary bg-primary text-primary-foreground")}>
                          {on && <Check className="h-3 w-3" />}
                        </span>
                        <span className="flex-1 truncate">{c.name}</span>
                      </button>
                    </li>
                  );
                })}
                {choices.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">No one matches.</li>}
              </ul>
            </PopoverContent>
          </Popover>
        )}
      </div>
    </div>
  );
}
