"use client";

import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { replaceClientDocument } from "@/hooks/use-client-documents";
import { useToast } from "@/hooks/use-toast";
import { fileProblem, type ClientDoc } from "@/lib/client-documents";
import { plainError } from "@/lib/document-files";
import { DOC_ACCEPT, formatBytes } from "@/lib/documents";
import { validDate } from "./document-bits";

/** Swap the file for a new version. Mount only while open. */
export function ReplaceDialog({ doc, signedCount, onClose, onDone }: { doc: ClientDoc; signedCount: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [expiry, setExpiry] = useState("");
  const [busy, setBusy] = useState(false);
  const problem = file && fileProblem(file);

  async function save() {
    if (!file) return;
    setBusy(true);
    try {
      await replaceClientDocument(doc.id, file, expiry || null);
      toast({ title: `Version ${doc.version + 1} is now current` });
      onDone();
      onClose();
    } catch (e) {
      toast({ title: "Could not replace the file", description: plainError(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Replace {doc.title}</DialogTitle>
          <DialogDescription>Version {doc.version} ({doc.file_name}) moves to the history, where the office can still open it.</DialogDescription>
        </DialogHeader>
        {doc.requires_signature && (
          <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Everyone will need to read and sign again.{signedCount > 0 ? ` The ${signedCount} signature${signedCount === 1 ? "" : "s"} on version ${doc.version} stay${signedCount === 1 ? "s" : ""} on record.` : ""}
          </p>
        )}
        <div>
          <input ref={input} type="file" accept={DOC_ACCEPT} className="hidden" aria-label="New file" onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ""; }} />
          <Button type="button" variant="outline" className="w-full justify-start overflow-hidden" onClick={() => input.current?.click()}>
            <Upload className="mr-2 h-4 w-4 shrink-0" /><span className="truncate">{file ? `${file.name} (${formatBytes(file.size)})` : "Choose the new file"}</span>
          </Button>
          {problem && <p className="mt-1 text-sm text-destructive">{problem}.</p>}
        </div>
        <div>
          <Label htmlFor="replace-expiry">New expiry date</Label>
          <Input id="replace-expiry" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          <p className="mt-1 text-xs text-muted-foreground">Leave empty if it never expires.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !file || !!problem || !validDate(expiry)} onClick={() => void save()}>{busy ? "Uploading..." : "Replace file"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
