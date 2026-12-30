"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Eye, EyeOff, Pencil, Plus, Search, ShieldBan, Signature, Trash2 } from "lucide-react";
import { DocumentTypeDialog } from "@/components/documents/type-dialog";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useDocumentTypes } from "@/hooks/use-client-documents";
import { useToast } from "@/hooks/use-toast";
import type { ClientDocType } from "@/lib/client-documents";
import { plainError } from "@/lib/document-files";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

/** The kinds of document kept for clients, and the rules each kind brings with it. */
export default function DocumentTypesPage() {
  const { types, status, save, remove } = useDocumentTypes();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "required" | "optional">("all");
  const [editing, setEditing] = useState<ClientDocType | "new" | null>(null);
  const [filed, setFiled] = useState<Map<string, number>>(new Map());

  useEffect(() => {
    void supabase.from("documents").select("type_id").not("type_id", "is", null).eq("archived", false).limit(10000).then(({ data }) => {
      const m = new Map<string, number>();
      for (const r of data ?? []) m.set(r.type_id, (m.get(r.type_id) ?? 0) + 1);
      setFiled(m);
    });
  }, [types]);

  const required = types.filter((t) => t.mandatory).length;
  const rows = types.filter((t) => (show === "all" || t.mandatory === (show === "required")) && `${t.name} ${t.description ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));

  async function del(t: ClientDocType) {
    const n = filed.get(t.id) ?? 0;
    const ok = await confirmDialog({
      title: `Delete "${t.name}"?`, confirmLabel: "Delete type", destructive: true,
      description: n ? `${n} current document${n === 1 ? " uses" : "s use"} this type. The files are kept, but lose this type's rules until you give them another type.` : "No current document uses it.",
    });
    if (!ok) return;
    try { await remove(t.id); toast({ title: "Type deleted" }); }
    catch (e) { toast({ title: "Could not delete", description: plainError(e), variant: "destructive" }); }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/dashboard/documents?tab=client" className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Document hub</Link>
          <h1 className="text-2xl font-semibold">Client document types</h1>
          <p className="text-sm text-muted-foreground">What you keep on file for each client, who can see it, and what staff must sign.</p>
        </div>
        <Button disabled={status !== "ready"} onClick={() => setEditing("new")}><Plus className="mr-1 h-4 w-4" />New document type</Button>
      </div>

      {status === "unavailable" ? (
        <Card className="p-6 text-sm text-muted-foreground">The database needs the client documents update before you can manage types.</Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b p-4">
            {([["all", "All", types.length], ["required", "Required", required], ["optional", "Optional", types.length - required]] as const).map(([key, label, n]) => (
              <button key={key} type="button" aria-pressed={show === key} onClick={() => setShow(key)} className={cn("inline-flex h-9 items-center gap-2 rounded-full border px-3 text-sm hover:bg-accent/60", show === key && "border-primary bg-primary/15 font-medium")}>
                {label}<span className="text-xs tabular-nums text-muted-foreground">{n}</span>
              </button>
            ))}
            <div className="relative ml-auto min-w-[12rem]">
              <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
              <Input aria-label="Search types" placeholder="Search types" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          </div>
          {status === "loading" && <p className="p-6 text-sm text-muted-foreground">Loading...</p>}
          {status === "ready" && rows.length === 0 && <p className="p-6 text-sm text-muted-foreground">{types.length ? "No types match." : "No types yet. Add the first one."}</p>}
          <ul className="divide-y">
            {rows.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 p-4">
                <div className="min-w-[14rem] flex-1">
                  <p className="font-medium">{t.name}{t.mandatory && <span className="ml-2 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-semibold">Required</span>}</p>
                  {t.description && <p className="text-sm text-muted-foreground">{t.description}</p>}
                  <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">{t.visible_to_staff ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}{t.visible_to_staff ? "Shared with staff" : "Office only"}</span>
                    {t.requires_signature && <span className="inline-flex items-center gap-1"><Signature className="h-3.5 w-3.5" />Read and sign</span>}
                    {t.requires_signature && t.enforcement === "block" && <span className="inline-flex items-center gap-1 text-destructive"><ShieldBan className="h-3.5 w-3.5" />Blocks clock-in</span>}
                    <span>{filed.get(t.id) ?? 0} on file</span>
                  </p>
                </div>
                <Button size="icon" variant="ghost" aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}><Pencil className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label={`Delete ${t.name}`} onClick={() => void del(t)}><Trash2 className="h-4 w-4" /></Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {editing && <DocumentTypeDialog type={editing === "new" ? null : editing} filed={editing === "new" ? 0 : filed.get(editing.id) ?? 0} onSave={save} onClose={() => setEditing(null)} />}
    </div>
  );
}
