"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { plainError } from "@/lib/document-files";

type Shell = { title: string; hint?: string; save: string; ready?: boolean; onSave: () => Promise<unknown>; onClose: () => void; children: React.ReactNode };
/** A form in a dialog that stays open, with the reason, when saving fails. */
export function FormDialog({ title, hint, save, ready = true, onSave, onClose, children }: Shell) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className={hint ? undefined : "sr-only"}>{hint ?? title}</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true); setError(null);
          try { await onSave(); } catch (x) { setError(plainError(x)); setBusy(false); }
        }}>
          {children}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !ready}>{busy ? "Saving..." : save}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export const Check = ({ on, set, children }: { on: boolean; set: (v: boolean) => void; children: React.ReactNode }) => (
  <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={on} onCheckedChange={(v) => set(!!v)} /><span>{children}</span></label>
);
