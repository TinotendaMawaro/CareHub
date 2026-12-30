"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, ExternalLink, FileText, Upload } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { discardFile, openFile, plainError, storeFile } from "@/lib/document-files";
import { DOC_ACCEPT, DOC_MAX_BYTES } from "@/lib/documents";
import { must, type Facility } from "@/lib/facilities";
import { supabase } from "@/lib/supabase/client";

type Doc = { id: string; title: string; file_path: string; file_name: string; expiry_date: string | null; visible_to_staff: boolean; created_at: string };

export function FacilityDocuments({ facility }: { facility: Facility }) {
  const { toast } = useToast();
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = useCallback(() => must<Doc[]>(supabase.from("documents").select("id,title,file_path,file_name,expiry_date,visible_to_staff,created_at").eq("site_id", facility.id).eq("archived", false).order("title")).then(setDocs, (e) => setError(plainError(e))), [facility.id]);
  useEffect(() => { void load(); }, [load]);
  const fail = (e: unknown) => toast({ title: "Could not save", description: plainError(e), variant: "destructive" });
  const change = (id: string, patch: object) => must(supabase.from("documents").update(patch).eq("id", id).select("id")).then(load, fail);

  async function upload(files: FileList | null) {
    setBusy(true);
    let n = 0;
    for (const file of Array.from(files ?? [])) {
      try {
        if (file.size > DOC_MAX_BYTES) throw new Error(`${file.name} is over 20 MB`);
        const stored = await storeFile(file);
        try {
          await must(supabase.from("documents").insert({ ...stored, site_id: facility.id, title: file.name.replace(/\.[^.]+$/, "").slice(0, 150), category: "Facility", visible_to_staff: false, status: "approved" }).select("id"));
          n++;
        } catch (e) { await discardFile(stored.file_path); throw e; }
      } catch (e) { fail(e); }
    }
    if (n) toast({ title: `${n} file${n === 1 ? "" : "s"} added`, description: "Turn on \"Attach to shifts\" for the ones staff need." });
    setBusy(false);
    await load();
  }
  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  return (
    <Card className="max-w-4xl">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5"><CardTitle>Documents</CardTitle><CardDescription>Attached documents open from the shift in the app, for staff rostered here.</CardDescription></div>
        <Button size="sm" disabled={busy} onClick={() => input.current?.click()}><Upload className="mr-1.5 h-4 w-4" />{busy ? "Uploading..." : "Upload"}</Button>
        <input ref={input} type="file" multiple accept={DOC_ACCEPT} className="hidden" aria-label="Choose files" onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
      </CardHeader>
      <CardContent>
        {docs?.length === 0 && <p className="text-sm text-muted-foreground">Nothing here yet. For example: evacuation plan, house rules, appliance guides.</p>}
        <ul className="divide-y">
          {docs?.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm">
              <div className="flex min-w-[12rem] flex-1 items-start gap-2"><FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" /><div className="min-w-0"><p className="break-words font-medium">{d.title}</p><p className="text-xs text-muted-foreground">Added {showDate(d.created_at.slice(0, 10))}</p></div></div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">Expires<Input type="date" className="h-8 w-36" defaultValue={d.expiry_date ?? ""} onBlur={(e) => { if (e.target.value !== (d.expiry_date ?? "")) void change(d.id, { expiry_date: e.target.value || null }); }} /></label>
              <label className="flex items-center gap-2"><Switch checked={d.visible_to_staff} onCheckedChange={(v) => void change(d.id, { visible_to_staff: v })} />Attach to shifts</label>
              <span className="flex">
                <Button size="icon" variant="ghost" aria-label={`Open ${d.title}`} onClick={() => void openFile(d).catch(fail)}><ExternalLink className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label={`Archive ${d.title}`} onClick={async () => { if (await confirmDialog({ title: `Archive ${d.title}?`, description: "It leaves this list and staff can no longer open it. You can restore it from the Document hub.", confirmLabel: "Archive" })) await change(d.id, { archived: true }); }}><Archive className="h-4 w-4" /></Button>
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
