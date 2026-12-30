"use client";

import { useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { addClientDocument, replaceClientDocument } from "@/hooks/use-client-documents";
import { useToast } from "@/hooks/use-toast";
import { fileProblem, guessType, titleFrom, type ClientDoc, type ClientDocType } from "@/lib/client-documents";
import { plainError } from "@/lib/document-files";
import { formatBytes } from "@/lib/documents";
import { fieldCls, validDate } from "./document-bits";

type Row = {
  key: number; file: File; problem: string | null; title: string; typeId: string; visible: boolean; sign: boolean; expiry: string;
  replaces: string; state: "ready" | "busy" | "done" | "failed"; error?: string;
};

const AT_ONCE = 3;

/** Check every file before anything is uploaded. Mount only while open. */
export function UploadReview({ clientId, clientName, files, presetTypeId, types, docs, onClose, onDone }: {
  clientId: string; clientName: string; files: File[]; presetTypeId?: string; types: ClientDocType[]; docs: ClientDoc[]; onClose: () => void; onDone: () => void;
}) {
  const { toast } = useToast();
  const defaults = (typeId: string) => {
    const t = types.find((x) => x.id === typeId);
    return { typeId, visible: !!t?.visible_to_staff, sign: !!t?.requires_signature, replaces: "" };
  };
  const [rows, setRows] = useState<Row[]>(() => files.map((file, key) => ({
    key, file, problem: fileProblem(file), title: titleFrom(file.name), expiry: "", state: "ready",
    ...defaults(presetTypeId ?? guessType(file.name, types)?.id ?? ""),
  })));
  const [busy, setBusy] = useState(false);

  const patch = (key: number, p: Partial<Row>) => setRows((l) => l.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const todo = rows.filter((r) => !r.problem && r.state !== "done");
  const incomplete = todo.filter((r) => !r.typeId || !r.title.trim() || !validDate(r.expiry)).length;
  const taken = new Set(rows.map((r) => r.replaces).filter(Boolean));

  async function upload() {
    setBusy(true);
    const queue = [...todo];
    let failed = 0;
    const worker = async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        patch(r.key, { state: "busy", error: undefined });
        try {
          if (r.replaces) await replaceClientDocument(r.replaces, r.file, r.expiry || null);
          else await addClientDocument(clientId, r.file, { title: r.title, typeId: r.typeId, visible: r.visible, sign: r.sign, expiry: r.expiry || null });
          patch(r.key, { state: "done" });
        } catch (e) {
          failed++;
          patch(r.key, { state: "failed", error: plainError(e) });
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    setBusy(false);
    onDone();
    if (failed) return toast({ title: `${failed} file${failed === 1 ? "" : "s"} did not upload`, description: "The others are saved. Try these again.", variant: "destructive" });
    toast({ title: todo.length === 1 ? "Document uploaded" : `${todo.length} documents uploaded` });
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col gap-4">
        <DialogHeader>
          <DialogTitle>Check before uploading</DialogTitle>
          <DialogDescription>
            {rows.length} file{rows.length === 1 ? "" : "s"} for {clientName}. Nothing is saved until you press Upload.
          </DialogDescription>
        </DialogHeader>
        {rows.length > 1 && (
          <select aria-label="Set the type for all files" className={`${fieldCls} w-fit`} value="" disabled={busy}
            onChange={(e) => setRows((l) => l.map((r) => (r.state === "ready" ? { ...r, ...defaults(e.target.value) } : r)))}>
            <option value="" disabled>Set all to one type...</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
        <ul className="-mx-1 space-y-3 overflow-y-auto px-1">
          {rows.map((r) => {
            const same = docs.filter((d) => !d.archived && d.type_id === r.typeId && r.typeId && (d.id === r.replaces || !taken.has(d.id)));
            const old = docs.find((d) => d.id === r.replaces);
            const locked = busy || r.state === "done";
            return (
              <li key={r.key} className="space-y-2 rounded-lg border p-3">
                <div className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium" title={r.file.name}>{r.file.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(r.file.size)}</span>
                  {r.state === "busy" && <Loader2 className="h-4 w-4 animate-spin" aria-label="Uploading" />}
                  {r.state === "done" && <Check className="h-4 w-4 text-emerald-600" aria-label="Uploaded" />}
                  {!locked && rows.length > 1 && <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove ${r.file.name}`} onClick={() => setRows((l) => l.filter((x) => x.key !== r.key))}><X className="h-4 w-4" /></Button>}
                </div>
                {r.problem ? <p className="text-sm text-destructive">{r.problem}. This file will be skipped.</p> : (
                  <>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <select aria-label={`Type of ${r.file.name}`} className={fieldCls} disabled={locked} value={r.typeId} onChange={(e) => patch(r.key, defaults(e.target.value))}>
                        <option value="" disabled>Choose a type</option>
                        {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                      {old ? <p className="self-center truncate text-sm text-muted-foreground">{old.title}</p>
                        : <Input aria-label={`Name of ${r.file.name}`} className="h-9" maxLength={150} disabled={locked} value={r.title} onChange={(e) => patch(r.key, { title: e.target.value })} />}
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="whitespace-nowrap">Expires</span>
                        <input type="date" aria-label={`Expiry of ${r.file.name}, leave empty if it never expires`} className={`${fieldCls} min-w-0 flex-1`} disabled={locked} value={r.expiry} onChange={(e) => patch(r.key, { expiry: e.target.value })} />
                        {!r.expiry && <span>Never</span>}
                      </label>
                    </div>
                    {same.length > 0 && (
                      <select aria-label={`How to file ${r.file.name}`} className={`${fieldCls} w-full`} disabled={locked} value={r.replaces} onChange={(e) => patch(r.key, { replaces: e.target.value })}>
                        <option value="">Keep as a separate document</option>
                        {same.map((d) => <option key={d.id} value={d.id}>New version of &quot;{d.title}&quot;</option>)}
                      </select>
                    )}
                    {old ? (
                      <p className="text-xs text-muted-foreground">Keeps the settings of the current document.{old.requires_signature ? " Staff will need to read and sign again." : ""}</p>
                    ) : (
                      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                        <label className="flex items-center gap-2"><Checkbox disabled={locked} checked={r.visible} onCheckedChange={(v) => patch(r.key, { visible: !!v, sign: !!v && r.sign })} />Staff can see it</label>
                        <label className="flex items-center gap-2"><Checkbox disabled={locked} checked={r.sign} onCheckedChange={(v) => patch(r.key, { sign: !!v, visible: !!v || r.visible })} />Staff must read and sign</label>
                      </div>
                    )}
                    {r.error && <p className="text-sm text-destructive">{r.error}</p>}
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <DialogFooter className="items-center">
          {incomplete > 0 && <p className="mr-auto text-sm text-muted-foreground">{incomplete} file{incomplete === 1 ? " needs" : "s need"} a type, a name or a valid date.</p>}
          <Button variant="outline" disabled={busy} onClick={onClose}>{rows.some((r) => r.state === "done") ? "Close" : "Cancel"}</Button>
          <Button disabled={busy || todo.length === 0 || incomplete > 0} onClick={() => void upload()}>{busy ? "Uploading..." : `Upload ${todo.length}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
