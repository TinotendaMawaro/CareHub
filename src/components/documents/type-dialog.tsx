"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { DEFAULT_ATTESTATION, ENFORCEMENT, type ClientDocType } from "@/lib/client-documents";
import { plainError } from "@/lib/document-files";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

type Draft = Omit<ClientDocType, "id">;

/** Mount only while open. `filed` is how many current documents already use the type. */
export function DocumentTypeDialog({ type, filed, onSave, onClose }: {
  type: ClientDocType | null; filed: number; onSave: (t: Draft & { id?: string }) => Promise<string>; onClose: () => void;
}) {
  const { toast } = useToast();
  const [d, setD] = useState<Draft>(type ?? { name: "", description: "", mandatory: false, visible_to_staff: true, requires_signature: false, enforcement: "remind", attestation: DEFAULT_ATTESTATION });
  const [applyToFiled, setApplyToFiled] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const newlySigned = d.requires_signature && !type?.requires_signature && filed > 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { name, description, mandatory, visible_to_staff, requires_signature, enforcement, attestation } = d;
      const id = await onSave({ id: type?.id, name: name.trim(), description: description?.trim() || null, mandatory, visible_to_staff, requires_signature, enforcement, attestation: attestation.trim() });
      if (newlySigned && applyToFiled) {
        const { error } = await supabase.from("documents").update({ requires_signature: true, visible_to_staff: true }).eq("type_id", id).eq("archived", false);
        if (error) throw new Error(`The type was saved, but existing documents were not changed: ${error.message}`);
      }
      toast({ title: type ? "Type saved" : "Type added" });
      onClose();
    } catch (err) {
      const text = plainError(err);
      toast({ title: "Could not save", description: text.includes("client_document_types_name") ? "There is already a type with that name." : text, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const toggle = (key: "mandatory" | "visible_to_staff" | "requires_signature", label: string, hint: string, disabled = false) => (
    <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
      <Label htmlFor={`type-${key}`} className="space-y-1 font-normal"><span className="block font-medium">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></Label>
      <Switch id={`type-${key}`} checked={d[key]} disabled={disabled} onCheckedChange={(v) => set({ [key]: v, ...(key === "requires_signature" && v ? { visible_to_staff: true } : {}) })} />
    </div>
  );

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{type ? `Edit ${type.name}` : "New document type"}</DialogTitle>
          <DialogDescription>Applies to every client. New files of this type start with these settings.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div><Label htmlFor="type-name">Name</Label><Input id="type-name" required maxLength={80} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="For example: Epilepsy Management Plan" /></div>
          <div>
            <Label htmlFor="type-description">Description (optional)</Label>
            <Textarea id="type-description" rows={2} maxLength={200} value={d.description ?? ""} onChange={(e) => set({ description: e.target.value })} />
            <p className="text-right text-xs text-muted-foreground">{(d.description ?? "").length} of 200</p>
          </div>
          {toggle("mandatory", "Required for every client", "Clients without one are flagged on the client list and on their profile.")}
          {toggle("visible_to_staff", "Share with staff", "Staff on the client's team, or rostered with them in the next two weeks, can read it in the app.", d.requires_signature)}
          {toggle("requires_signature", "Staff must read and sign", "Staff sign each version. A new version has to be signed again.")}
          {d.requires_signature && (
            <>
              <fieldset className="space-y-2">
                <legend className="mb-1 text-sm font-medium">If a staff member has not signed</legend>
                {ENFORCEMENT.map((e) => (
                  <label key={e.value} className={cn("flex cursor-pointer gap-3 rounded-lg border p-3 text-sm", d.enforcement === e.value && "border-primary bg-primary/10")}>
                    <input type="radio" name="enforcement" className="mt-1" checked={d.enforcement === e.value} onChange={() => set({ enforcement: e.value })} />
                    <span><span className="font-medium">{e.label}</span><span className="block text-xs text-muted-foreground">{e.hint}</span></span>
                  </label>
                ))}
              </fieldset>
              <div>
                <Label htmlFor="type-attestation">What staff agree to when they sign</Label>
                <Textarea id="type-attestation" required rows={3} maxLength={500} value={d.attestation} onChange={(e) => set({ attestation: e.target.value })} />
              </div>
              {newlySigned && (
                <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={applyToFiled} onCheckedChange={(v) => setApplyToFiled(!!v)} />
                  <span>Also ask staff to sign the {filed} document{filed === 1 ? "" : "s"} already on file. {filed === 1 ? "It" : "They"} will be shared with staff.</span></label>
              )}
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !d.name.trim() || (d.requires_signature && !d.attestation.trim())}>{busy ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
