"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Download, ExternalLink, FileText, FolderOpen, History, MoreHorizontal, PencilLine, RefreshCw, Search, Signature, Upload, X } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { confirmDialog, promptDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pager, usePaged } from "@/components/ui/pager";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useClientDocuments, useDocumentTypes } from "@/hooks/use-client-documents";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { MAX_FILES, filterDocs, missingTypes, sortDocs, unsignedBy, type ClientDoc, type DocTile, type SortKey } from "@/lib/client-documents";
import { openFile, plainError } from "@/lib/document-files";
import { DOC_ACCEPT, expiryState, formatBytes } from "@/lib/documents";
import { isoToZonedInput } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ExpiryCell, fieldCls } from "./document-bits";
import { DocumentSheet } from "./document-sheet";
import { ReplaceDialog } from "./replace-dialog";
import { UploadReview } from "./upload-review";

/** One client's files: what is filed, what is missing, what is lapsing and who still has to sign. */
export function ClientDocuments({ clientId, clientName }: { clientId: string; clientName: string }) {
  const { org } = useOrganisation();
  const { toast } = useToast();
  const today = isoToZonedInput(new Date(), org.timezone).slice(0, 10);
  const { types, status: typeStatus } = useDocumentTypes();
  const { docs, signers, signatures, people, loading, error, reload, update } = useClientDocuments(clientId);

  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [tile, setTile] = useState<DocTile | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "updated", asc: false });
  const [dragging, setDragging] = useState(false);
  const [picked, setPicked] = useState<{ files: File[]; typeId?: string } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const preset = useRef<string | undefined>(undefined);

  const live = docs.filter((d) => !d.archived);
  const archived = docs.filter((d) => d.archived);
  const waiting = (d: ClientDoc) => unsignedBy(d, signers, signatures);
  const missing = missingTypes(types, docs);
  const count = (state: string) => live.filter((d) => expiryState(d.expiry_date, today) === state).length;
  const shown = sortDocs(filterDocs(live, { q, from, to, tile }, today, (d) => waiting(d).length > 0), sort.key, sort.asc);
  const paged = usePaged(shown, 20, `${q}|${from}|${to}|${tile}`);
  const filtered = !!(q || from || to || tile);
  const detail = docs.find((d) => d.id === detailId);
  const replacing = docs.find((d) => d.id === replaceId);

  if (typeStatus === "unavailable") {
    return <Card className="p-6 text-sm text-muted-foreground">The database needs the client documents update before this tab will work. Existing files are still in the <Link className="underline" href="/dashboard/documents">Document hub</Link>.</Card>;
  }

  const fail = (title: string, e: unknown) => toast({ title, description: plainError(e), variant: "destructive" });
  const change = async (d: ClientDoc, patch: Partial<ClientDoc>, done: string) => {
    try { await update([d.id], patch); toast({ title: done }); } catch (e) { fail("Could not save", e); }
  };
  const openDoc = (f: { file_path: string; file_name: string }, download = false) => void openFile(f, download).catch((e) => fail("Could not open the file", e));
  const choose = (typeId?: string) => { preset.current = typeId; input.current?.click(); };
  const take = (list: FileList | null, typeId?: string) => {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    if (files.length > MAX_FILES) return toast({ title: `Up to ${MAX_FILES} files at a time`, description: `You chose ${files.length}.`, variant: "destructive" });
    setPicked({ files, typeId });
  };

  async function archive(d: ClientDoc) {
    const ok = await confirmDialog({
      title: `Archive ${d.title}?`, confirmLabel: "Archive",
      description: "Staff will no longer see it or be asked to sign it. It stays here with its history, and you can restore it.",
    });
    if (ok) await change(d, { archived: true }, "Archived");
  }
  async function rename(d: ClientDoc) {
    const title = (await promptDialog({ title: "Rename document", confirmLabel: "Rename", initialValue: d.title }))?.trim();
    if (title && title !== d.title) await change(d, { title: title.slice(0, 150) }, "Renamed");
  }

  const tileButton = ({ label, n, tone, value }: { label: string; n: number; tone: string; value?: DocTile }) => {
    const on = !!value && tile === value;
    return (
      <button type="button" aria-pressed={on} disabled={!value || (n === 0 && !on)} onClick={() => setTile(on ? null : value!)} className="text-left disabled:cursor-default">
        <Card className={cn("h-full p-4 transition-all", value && n > 0 && "hover:shadow-md", on && "border-primary ring-1 ring-primary")}>
          <p className={cn("text-2xl font-bold tabular-nums", n > 0 ? tone : "text-muted-foreground")}>{n}</p>
          <p className="text-xs text-muted-foreground">{label}</p>
        </Card>
      </button>
    );
  };
  const head = (label: string, by: SortKey) => (
    <TableHead key={by} aria-sort={sort.key === by ? (sort.asc ? "ascending" : "descending") : "none"}>
      <button type="button" className="inline-flex items-center gap-1 whitespace-nowrap hover:text-foreground" onClick={() => setSort({ key: by, asc: sort.key === by ? !sort.asc : true })}>
        {label}{sort.key === by && (sort.asc ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </button>
    </TableHead>
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tileButton({ label: "Documents", n: live.length, tone: "" })}
        {tileButton({ label: "Required but missing", n: missing.length, tone: "text-destructive" })}
        {tileButton({ label: "Expiring in 30 days", n: count("expiring"), tone: "text-amber-600", value: "expiring" })}
        {tileButton({ label: "Expired", n: count("expired"), tone: "text-destructive", value: "expired" })}
        {tileButton({ label: "Waiting for signatures", n: live.filter((d) => waiting(d).length > 0).length, tone: "text-primary", value: "unsigned" })}
      </div>

      {missing.length > 0 && !loading && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed p-3 text-sm">
          <span className="font-medium">Still needed:</span>
          {missing.map((t) => <Button key={t.id} size="sm" variant="outline" title={t.description ?? undefined} onClick={() => choose(t.id)}><Upload className="mr-1.5 h-3.5 w-3.5" />{t.name}</Button>)}
        </div>
      )}

      <Card
        className="relative overflow-hidden"
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); take(e.dataTransfer.files); }}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/90 p-4 text-center">
            <p className="flex items-center gap-2 font-semibold"><Upload className="h-5 w-5 text-primary" />Drop files to add them to {clientName}</p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 border-b p-4">
          <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
            <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
            <Input aria-label="Search documents" placeholder="Name or type" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">Expires from<input type="date" className={fieldCls} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">to<input type="date" aria-label="Expires to" className={fieldCls} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          {filtered && <Button size="sm" variant="ghost" onClick={() => { setQ(""); setFrom(""); setTo(""); setTile(null); }}><X className="mr-1 h-4 w-4" />Clear</Button>}
          <div className="ml-auto flex gap-2">
            <Button variant="outline" asChild><Link href="/dashboard/documents/types">Types</Link></Button>
            <Button disabled={types.length === 0} onClick={() => choose()}><Upload className="mr-1.5 h-4 w-4" />Upload</Button>
          </div>
          <input ref={input} type="file" multiple accept={DOC_ACCEPT} className="hidden" aria-label="Choose files to upload" onChange={(e) => { take(e.target.files, preset.current); e.target.value = ""; }} />
        </div>

        {error ? (
          <div className="space-y-3 p-6 text-sm"><p className="text-destructive">Could not load documents: {error}</p><Button size="sm" variant="outline" onClick={() => void reload()}>Try again</Button></div>
        ) : loading ? (
          <p className="py-8 text-center text-muted-foreground">Loading documents...</p>
        ) : shown.length === 0 ? (
          <EmptyState icon={<FolderOpen className="h-10 w-10" />} title={filtered ? "Nothing matches" : "No documents yet"}
            description={filtered ? "Try another search or date range." : "Drag files here or press Upload. PDF, Word or photos, up to 20 MB each and 50 at a time."} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    {head("Name", "title")}{head("Type", "category")}{head("Staff can see", "visible")}<TableHead className="whitespace-nowrap">Read and sign</TableHead>
                    {head("Expires", "expiry")}{head("Last updated", "updated")}<TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paged.rows.map((d) => {
                    const left = waiting(d).length;
                    return (
                      <TableRow key={d.id}>
                        <TableCell className="min-w-[10rem] max-w-[15rem]">
                          <button type="button" className="flex w-full items-start gap-2 text-left" onClick={() => setDetailId(d.id)}>
                            <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                            <span className="min-w-0">
                              <span className="block truncate font-medium hover:underline" title={d.title}>{d.title}</span>
                              <span className="block truncate text-xs text-muted-foreground">{d.version > 1 ? `Version ${d.version} · ` : ""}{d.file_name}{d.size_bytes ? ` · ${formatBytes(d.size_bytes)}` : ""}</span>
                            </span>
                          </button>
                        </TableCell>
                        <TableCell>
                          <select aria-label={`Type of ${d.title}`} className={`${fieldCls} max-w-[10rem]`} value={d.type_id ?? ""} onChange={(e) => void change(d, { type_id: e.target.value }, "Type changed")}>
                            {!d.type_id && <option value="" disabled>{d.category}</option>}
                            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                          </select>
                        </TableCell>
                        <TableCell>
                          <Switch aria-label={`Staff can see ${d.title}`} checked={d.visible_to_staff} disabled={d.requires_signature} title={d.requires_signature ? "Staff must be able to see documents they sign" : undefined}
                            onCheckedChange={(v) => void change(d, { visible_to_staff: v }, v ? "Staff can now see it" : "Hidden from staff")} />
                        </TableCell>
                        <TableCell>
                          {d.requires_signature ? (
                            <button type="button" onClick={() => setDetailId(d.id)} className={cn("whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold", left ? "bg-amber-100 text-amber-900" : signers.length ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground")}>
                              {signers.length ? `${signers.length - left} of ${signers.length} signed` : "No staff yet"}
                            </button>
                          ) : <span className="text-xs text-muted-foreground">Not needed</span>}
                        </TableCell>
                        <TableCell><ExpiryCell value={d.expiry_date} today={today} name={d.title} onSave={(v) => change(d, { expiry_date: v }, "Expiry updated")} /></TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {showDate(new Date(d.updated_at))}
                          {d.updated_by && people.get(d.updated_by) && <span className="block text-xs text-muted-foreground">{people.get(d.updated_by)}</span>}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end">
                            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Open ${d.title}`} title="Open" onClick={() => openDoc(d)}><ExternalLink className="h-4 w-4" /></Button>
                            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Download ${d.title}`} title="Download" onClick={() => openDoc(d, true)}><Download className="h-4 w-4" /></Button>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`More for ${d.title}`}><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => setDetailId(d.id)}><History className="mr-2 h-4 w-4" />History and signatures</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => setReplaceId(d.id)}><RefreshCw className="mr-2 h-4 w-4" />Replace file</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void rename(d)}><PencilLine className="mr-2 h-4 w-4" />Rename</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void change(d, d.requires_signature ? { requires_signature: false } : { requires_signature: true, visible_to_staff: true }, d.requires_signature ? "Staff no longer need to sign it" : "Staff will be asked to read and sign it")}>
                                  <Signature className="mr-2 h-4 w-4" />{d.requires_signature ? "Stop asking staff to sign" : "Ask staff to read and sign"}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => void archive(d)}><Archive className="mr-2 h-4 w-4" />Archive</DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="p-4 pt-0"><Pager {...paged.pager} /></div>
          </>
        )}
      </Card>

      {archived.length > 0 && (
        <details className="rounded-xl border bg-card">
          <summary className="cursor-pointer p-4 text-sm font-medium">Archived ({archived.length})</summary>
          <ul className="divide-y border-t">
            {archived.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDetailId(d.id)}>
                  <span className="block truncate font-medium hover:underline">{d.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{d.category}{d.archived_at ? ` · archived ${showDate(new Date(d.archived_at))}` : ""}</span>
                </button>
                <Button size="sm" variant="ghost" onClick={() => openDoc(d, true)}><Download className="mr-1.5 h-4 w-4" />Download</Button>
                <Button size="sm" variant="outline" onClick={() => void change(d, { archived: false }, "Restored")}><ArchiveRestore className="mr-1.5 h-4 w-4" />Restore</Button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {picked && <UploadReview clientId={clientId} clientName={clientName} files={picked.files} presetTypeId={picked.typeId} types={types} docs={docs} onClose={() => setPicked(null)} onDone={() => void reload()} />}
      {detail && (
        <DocumentSheet doc={detail} type={types.find((t) => t.id === detail.type_id)} signers={signers} signatures={signatures} people={people} timeZone={org.timezone}
          onClose={() => setDetailId(null)} onOpenFile={openDoc} onReplace={() => setReplaceId(detail.id)} />
      )}
      {replacing && <ReplaceDialog doc={replacing} signedCount={signatures.filter((s) => s.document_id === replacing.id && s.version === replacing.version).length} onClose={() => setReplaceId(null)} onDone={() => void reload()} />}
    </div>
  );
}
