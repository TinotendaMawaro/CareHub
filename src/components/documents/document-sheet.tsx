"use client";

import { useEffect, useState } from "react";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { fetchVersions } from "@/hooks/use-client-documents";
import { DEFAULT_ATTESTATION, ENFORCEMENT, unsignedBy, type ClientDoc, type ClientDocType, type DocSignature, type DocVersion, type Signer } from "@/lib/client-documents";
import { formatBytes } from "@/lib/documents";
import { formatWhen } from "@/lib/format";
import { stamp } from "./document-bits";

type FileRef = { file_path: string; file_name: string };

/** Who has signed, who has not, and every earlier version with its own signatures. */
export function DocumentSheet({ doc, type, signers, signatures, people, timeZone, onClose, onOpenFile, onReplace }: {
  doc: ClientDoc; type?: ClientDocType; signers: Signer[]; signatures: DocSignature[]; people: Map<string, string>; timeZone: string;
  onClose: () => void; onOpenFile: (f: FileRef, download?: boolean) => void; onReplace: () => void;
}) {
  const [versions, setVersions] = useState<DocVersion[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    fetchVersions(doc.id).then((v) => { if (live) setVersions(v); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [doc.id, doc.version]);

  const mine = signatures.filter((s) => s.document_id === doc.id);
  const current = mine.filter((s) => s.version === doc.version);
  const waiting = unsignedBy(doc, signers, signatures);
  const rule = ENFORCEMENT.find((e) => e.value === (type?.enforcement ?? "remind"))!;
  const by = (id: string | null) => (id && people.get(id) ? ` by ${people.get(id)}` : "");

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className="w-full space-y-6 overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle className="break-words pr-6">{doc.title}</SheetTitle>
          <SheetDescription>{doc.category} · version {doc.version} · uploaded {stamp(doc.file_uploaded_at, timeZone)}{by(doc.file_uploaded_by)}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => onOpenFile(doc)}><ExternalLink className="mr-1.5 h-4 w-4" />Open</Button>
          <Button size="sm" variant="outline" onClick={() => onOpenFile(doc, true)}><Download className="mr-1.5 h-4 w-4" />Download</Button>
          {!doc.archived && <Button size="sm" variant="outline" onClick={onReplace}><RefreshCw className="mr-1.5 h-4 w-4" />Replace file</Button>}
        </div>

        {(doc.requires_signature || current.length > 0) && (
          <section className="space-y-3">
            <h3 className="font-semibold">Read and sign</h3>
            {doc.requires_signature && <p className="text-sm text-muted-foreground">{rule.label}. {rule.hint}</p>}
            <p className="rounded-lg bg-muted/60 p-3 text-sm italic">{type?.attestation ?? DEFAULT_ATTESTATION}</p>
            {waiting.length > 0 && (
              <div>
                <p className="text-sm font-medium">Waiting for {waiting.length}</p>
                <ul className="mt-1 divide-y rounded-lg border">
                  {waiting.map((s) => (
                    <li key={s.caregiver_id} className="flex justify-between gap-3 px-3 py-2 text-sm">
                      <span>{s.name}</span>
                      <span className="text-right text-muted-foreground">{s.next_shift_at ? `Next shift ${formatWhen(s.next_shift_at, timeZone)}` : "On this client's team"}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {doc.requires_signature && waiting.length === 0 && (
              <p className="text-sm text-muted-foreground">{signers.length ? "Everyone who works with this client has signed." : "Nobody is on this client's team or rostered with them in the next two weeks."}</p>
            )}
            <Signatures list={current} timeZone={timeZone} />
          </section>
        )}

        <section className="space-y-2">
          <h3 className="font-semibold">Earlier versions</h3>
          {failed && <p className="text-sm text-destructive">Could not load the history. Close this and try again.</p>}
          {versions?.length === 0 && <p className="text-sm text-muted-foreground">This is the first version.</p>}
          {versions?.map((v) => (
            <div key={v.id} className="space-y-2 rounded-lg border p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <p className="truncate font-medium">Version {v.version} · {v.file_name}</p>
                  <p className="text-xs text-muted-foreground">{formatBytes(v.size_bytes)}{v.size_bytes ? " · " : ""}Uploaded {stamp(v.uploaded_at, timeZone)}{by(v.uploaded_by)}, replaced {stamp(v.replaced_at, timeZone)}</p>
                </div>
                <div className="flex shrink-0">
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Open version ${v.version}`} onClick={() => onOpenFile(v)}><ExternalLink className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Download version ${v.version}`} onClick={() => onOpenFile(v, true)}><Download className="h-4 w-4" /></Button>
                </div>
              </div>
              <Signatures list={mine.filter((s) => s.version === v.version)} timeZone={timeZone} />
            </div>
          ))}
        </section>
      </SheetContent>
    </Sheet>
  );
}

function Signatures({ list, timeZone }: { list: DocSignature[]; timeZone: string }) {
  if (list.length === 0) return null;
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {list.map((s) => (
        <li key={s.id} className="rounded-lg border p-2 text-xs" title={s.attestation}>
          <svg viewBox={`0 0 ${s.width} ${s.height}`} className="h-16 w-full rounded bg-white" role="img" aria-label={`Signature of ${s.signer_name}`}>
            <path d={s.strokes} fill="none" stroke="#0f172a" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <p className="mt-1 font-medium">{s.signer_name}</p>
          <p className="text-muted-foreground">{stamp(s.signed_at, timeZone)}</p>
        </li>
      ))}
    </ul>
  );
}
