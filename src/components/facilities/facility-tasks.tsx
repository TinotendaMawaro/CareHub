"use client";

import { useEffect, useState } from "react";
import { ArrowUp, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { facilityApi, type Facility, type SiteTask } from "@/lib/facilities";

export function FacilityTasks({ facility, parentName }: { facility: Facility; parentName?: string }) {
  const { toast } = useToast();
  const [saved, setSaved] = useState<SiteTask[] | null>(null);
  const [tasks, setTasks] = useState<SiteTask[]>([]);
  const [label, setLabel] = useState("");
  const [apply, setApply] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    facilityApi.tasks([facility.id]).then((t) => { const l = t.map(({ label, mandatory }) => ({ label, mandatory })); setSaved(l); setTasks(l); }, (e) => setError(plainError(e)));
  }, [facility.id]);
  const add = () => { const l = label.trim(); if (l && !tasks.some((t) => t.label === l)) setTasks([...tasks, { label: l, mandatory: false }]); setLabel(""); };
  async function save() {
    setBusy(true);
    try {
      const n = await facilityApi.saveTasks(facility.id, tasks, apply);
      setSaved(tasks);
      toast({ title: "Task list saved", description: apply ? (n ? `${n} upcoming shift${n === 1 ? "" : "s"} updated.` : "No upcoming shifts needed changing.") : "New shifts will use this list." });
    } catch (e) { toast({ title: "Could not save", description: plainError(e), variant: "destructive" }); } finally { setBusy(false); }
  }
  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  return (
    <Card className="max-w-2xl">
      <CardHeader><CardTitle>Task list</CardTitle><CardDescription>Added to every shift booked here. Staff tick them off, and cannot finish the shift until the required ones are done.{parentName ? ` Tasks from ${parentName} are added too.` : " Shifts at its sub facilities get them too."}</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {saved && tasks.length === 0 && <p className="text-sm text-muted-foreground">No tasks yet. For example: check the fridge temperature, lock the back gate.</p>}
        <ol className="space-y-2">
          {tasks.map((t, i) => (
            <li key={t.label} className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 break-words">{t.label}</span>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground"><Checkbox checked={t.mandatory} onCheckedChange={(v) => setTasks(tasks.map((x, j) => (j === i ? { ...x, mandatory: !!v } : x)))} />Required</label>
              <Button size="icon" variant="ghost" className="h-8 w-8" disabled={i === 0} aria-label={`Move ${t.label} up`} onClick={() => setTasks(tasks.map((x, j) => (j === i - 1 ? t : j === i ? tasks[i - 1] : x)))}><ArrowUp className="h-4 w-4" /></Button>
              <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Remove ${t.label}`} onClick={() => setTasks(tasks.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
            </li>
          ))}
        </ol>
        <div className="flex gap-2">
          <Input aria-label="New task" placeholder="Add a task" maxLength={200} value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
          <Button variant="outline" disabled={!label.trim()} onClick={add}><Plus className="mr-1 h-4 w-4" />Add</Button>
        </div>
        <label className="flex items-start gap-2 border-t pt-3 text-sm"><Checkbox className="mt-0.5" checked={apply} onCheckedChange={(v) => setApply(!!v)} /><span>Also update shifts already booked<span className="block text-xs text-muted-foreground">Only shifts that have not started. Tasks you added to a single shift are left alone.</span></span></label>
        <Button disabled={busy || JSON.stringify(tasks) === JSON.stringify(saved)} onClick={save}>{busy ? "Saving..." : "Save task list"}</Button>
      </CardContent>
    </Card>
  );
}
