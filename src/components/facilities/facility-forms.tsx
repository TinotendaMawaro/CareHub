"use client";

import { useCallback, useEffect, useState } from "react";
import { ClipboardList, Pencil, Plus, Trash2 } from "lucide-react";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { facilityApi, type Facility, type FormQuestion, type SiteForm } from "@/lib/facilities";

const TYPES = [["text", "Written answer"], ["yes_no", "Yes or no"], ["number", "Number"], ["choice", "Pick from a list"]] as const;
type Draft = { id: string | null; title: string; mandatory: boolean; questions: (FormQuestion & { choices: string })[] };
const blank = (): Draft["questions"][number] => ({ key: crypto.randomUUID().slice(0, 8), label: "", type: "text", required: false, choices: "" });

export function FacilityForms({ facility, parentName }: { facility: Facility; parentName?: string }) {
  const { toast } = useToast();
  const [forms, setForms] = useState<SiteForm[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const load = useCallback(() => facilityApi.forms(facility.id).then(setForms, (e) => setError(plainError(e))), [facility.id]);
  useEffect(() => { void load(); }, [load]);
  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  return (
    <Card className="max-w-3xl">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5"><CardTitle>Forms</CardTitle><CardDescription>Staff fill these in on every shift here, including shifts already booked.{parentName ? ` Forms from ${parentName} apply too.` : ""}</CardDescription></div>
        <Button size="sm" onClick={() => setDraft({ id: null, title: "", mandatory: false, questions: [blank()] })}><Plus className="mr-1 h-4 w-4" />New form</Button>
      </CardHeader>
      <CardContent>
        {forms?.length === 0 && <p className="text-sm text-muted-foreground">No forms yet. For example: a handover checklist or a house safety check.</p>}
        <ul className="divide-y">
          {forms?.map((f) => (
            <li key={f.id} className="flex items-center gap-3 py-3">
              <ClipboardList className="h-5 w-5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1"><p className="break-words font-medium">{f.title}</p><p className="text-xs text-muted-foreground">{f.questions.length} question{f.questions.length === 1 ? "" : "s"}</p></div>
              {f.mandatory && <Badge variant="outline">Required to finish</Badge>}
              <Button size="icon" variant="ghost" aria-label={`Edit ${f.title}`} onClick={() => setDraft({ id: f.id, title: f.title, mandatory: f.mandatory, questions: f.questions.map((q) => ({ ...q, choices: (q.options ?? []).join(", ") })) })}><Pencil className="h-4 w-4" /></Button>
              <Button size="icon" variant="ghost" aria-label={`Remove ${f.title}`} onClick={async () => {
                if (!(await confirmDialog({ title: `Remove ${f.title}?`, description: "Staff will no longer be asked to fill it in. Answers already given stay on their shifts.", confirmLabel: "Remove" }))) return;
                try { await facilityApi.removeForm(f.id); } catch (e) { toast({ title: "Could not remove it", description: plainError(e), variant: "destructive" }); }
                await load();
              }}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
        </ul>
      </CardContent>
      {draft && <FormEditor site={facility.id} start={draft} onClose={() => setDraft(null)} onSaved={() => { setDraft(null); void load(); }} />}
    </Card>
  );
}

function FormEditor({ site, start, onClose, onSaved }: { site: string; start: Draft; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (i: number, patch: Partial<Draft["questions"][number]>) => setV((x) => ({ ...x, questions: x.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) }));
  async function save() {
    const questions = v.questions.filter((q) => q.label.trim()).map(({ key, label, type, required, choices }) => ({ key, label: label.trim(), type, required, ...(type === "choice" ? { options: [...new Set(choices.split(",").map((s) => s.trim()).filter(Boolean))] } : {}) }));
    if (!questions.length) return setError("Add at least one question.");
    const short = questions.find((q) => q.type === "choice" && (q.options?.length ?? 0) < 2);
    if (short) return setError(`Give "${short.label}" at least two answers to pick from, separated by commas.`);
    setBusy(true); setError(null);
    try { await facilityApi.saveForm(v.id, { site_id: site, title: v.title.trim(), mandatory: v.mandatory, questions }); onSaved(); }
    catch (e) { setError(plainError(e)); setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>{v.id ? "Edit form" : "New form"}</DialogTitle><DialogDescription>Answers already given keep the wording staff saw.</DialogDescription></DialogHeader>
        <div className="space-y-4">
          <div><Label htmlFor="ff-title">Form name</Label><Input id="ff-title" maxLength={120} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={v.mandatory} onCheckedChange={(x) => setV({ ...v, mandatory: !!x })} />Staff must fill this in before they can finish the shift</label>
          <ol className="space-y-3">
            {v.questions.map((q, i) => (
              <li key={q.key} className="space-y-2 rounded-md border p-3">
                <div className="flex gap-2">
                  <Input aria-label={`Question ${i + 1}`} placeholder={`Question ${i + 1}`} maxLength={300} value={q.label} onChange={(e) => change(i, { label: e.target.value })} />
                  <Button size="icon" variant="ghost" aria-label={`Remove question ${i + 1}`} disabled={v.questions.length === 1} onClick={() => setV({ ...v, questions: v.questions.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <select aria-label={`Answer type for question ${i + 1}`} className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={q.type} onChange={(e) => change(i, { type: e.target.value as FormQuestion["type"] })}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                  <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={q.required} onCheckedChange={(x) => change(i, { required: !!x })} />Must be answered</label>
                </div>
                {q.type === "choice" && <Input aria-label={`Answers for question ${i + 1}`} placeholder="Answers, separated by commas" value={q.choices} onChange={(e) => change(i, { choices: e.target.value })} />}
              </li>
            ))}
          </ol>
          <Button size="sm" variant="outline" disabled={v.questions.length >= 50} onClick={() => setV({ ...v, questions: [...v.questions, blank()] })}><Plus className="mr-1 h-4 w-4" />Add question</Button>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={busy || !v.title.trim()} onClick={save}>{busy ? "Saving..." : "Save form"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
