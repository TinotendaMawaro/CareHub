"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { HeartHandshake, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { must } from "@/lib/facilities";
import { supabase } from "@/lib/supabase/client";

type FileRow = { id: string; client_id: string; path: string; name: string; mime: string; clients: { first_name: string; last_name: string } | null; caregivers: { name: string } | null };
const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,.pdf";

/** Photos and files from this shift that a client's family can see. */
export function FamilyFiles({ shiftId, clientIds }: { shiftId: string; clientIds: string[] }) {
  const { toast } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<FileRow[] | null>(null);
  const [names, setNames] = useState<{ id: string; name: string }[]>([]);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const ids = clientIds.join(",");
  const client = names.some((n) => n.id === picked) ? picked : names[0]?.id;

  const load = useCallback(async () => {
    try {
      const [files, people] = await Promise.all([
        must<FileRow[]>(supabase.from("visit_files").select("id,client_id,path,name,mime,clients(first_name,last_name),caregivers(name)").eq("shift_id", shiftId).order("created_at")),
        must<{ id: string; first_name: string; last_name: string }[]>(supabase.from("clients").select("id,first_name,last_name").in("id", ids.split(","))),
      ]);
      setNames(people.map((p) => ({ id: p.id, name: `${p.first_name} ${p.last_name}` }))); setRows(files);
    } catch { setRows(null); }
  }, [shiftId, ids]);
  useEffect(() => { void load(); }, [load]);

  const attempt = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } catch (e) { toast({ title: "Could not do that", description: plainError(e), variant: "destructive" }); } setBusy(false); await load(); };
  const upload = (files: File[]) => attempt(async () => {
    for (const f of files) {
      if (f.size > 15 * 1024 * 1024) throw new Error(`${f.name} is over 15 MB.`);
      const path = `${shiftId}/family/${crypto.randomUUID()}-${f.name.replace(/[^\w.-]+/g, "_").slice(-80)}`;
      const up = await supabase.storage.from("shift-files").upload(path, f, { contentType: f.type });
      if (up.error) throw up.error;
      const { error } = await supabase.from("visit_files").insert({ shift_id: shiftId, client_id: client, caregiver_id: null, path, name: f.name.slice(0, 200), mime: f.type, size_bytes: f.size });
      if (error) { await supabase.storage.from("shift-files").remove([path]); throw error; }
    }
  });
  const open = async (f: FileRow) => {
    const tab = window.open("", "_blank");
    const { data } = await supabase.storage.from("shift-files").createSignedUrl(f.path, 300);
    if (data && tab) { tab.opener = null; tab.location.href = data.signedUrl; } else { tab?.close(); toast({ title: "Could not open the file", variant: "destructive" }); }
  };
  if (!rows) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="flex items-center gap-1.5 text-xs"><HeartHandshake className="h-3.5 w-3.5" />Shared with family ({rows.length})</Label>
        <div className="flex items-center gap-2">
          {names.length > 1 && <select aria-label="Whose family" className="h-8 rounded-md border border-input bg-background px-2 text-xs" value={client} onChange={(e) => setPicked(e.target.value)}>{names.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}</select>}
          <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" aria-label="Share with family" onChange={(e) => { const l = Array.from(e.target.files ?? []); e.target.value = ""; if (l.length) void upload(l); }} />
          <Button type="button" size="sm" variant="outline" className="h-8" disabled={busy || !client} onClick={() => input.current?.click()}><Upload className="mr-1 h-3.5 w-3.5" />Share</Button>
        </div>
      </div>
      {rows.length === 0 && <p className="text-xs text-muted-foreground">Photos and PDFs that family members with access can see.</p>}
      <ul className="space-y-1">{rows.map((f) => (
        <li key={f.id} className="flex items-center gap-2 rounded-md border bg-card px-2 py-1.5 text-sm">
          <button type="button" className="min-w-0 flex-1 truncate text-left font-medium hover:underline" onClick={() => void open(f)}>{f.name}</button>
          <span className="shrink-0 text-xs text-muted-foreground">{f.clients?.first_name}{f.caregivers ? `, by ${f.caregivers.name}` : ""}</span>
          <Button type="button" size="icon" variant="ghost" className="h-7 w-7 shrink-0" aria-label={`Stop sharing ${f.name}`} disabled={busy} onClick={() => void attempt(async () => { await must(supabase.from("visit_files").delete().eq("id", f.id).select("id")); await supabase.storage.from("shift-files").remove([f.path]); })}><Trash2 className="h-3.5 w-3.5" /></Button>
        </li>
      ))}</ul>
    </div>
  );
}
