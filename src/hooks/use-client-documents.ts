"use client";

import { useCallback, useEffect, useState } from "react";
import { discardFile, storeFile } from "@/lib/document-files";
import type { ClientDoc, ClientDocType, DocSignature, DocVersion, Signer } from "@/lib/client-documents";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";

const COLUMNS = "id,title,category,type_id,client_id,file_path,file_name,size_bytes,expiry_date,notes,visible_to_staff,requires_signature,status,version,archived,archived_at,file_uploaded_at,file_uploaded_by,updated_at,updated_by";

/** Runs a query and throws its error, so callers only handle one kind of failure. */
async function must<T>(q: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data as T;
}

export function useDocumentTypes() {
  const [types, setTypes] = useState<ClientDocType[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const load = useCallback(async () => {
    const { data, error } = await supabase.from("client_document_types")
      .select("id,name,description,mandatory,visible_to_staff,requires_signature,enforcement,attestation").order("name");
    if (!error) setTypes((data ?? []) as ClientDocType[]);
    setStatus(error ? "unavailable" : "ready");
  }, []);
  useEffect(() => {
    void load();
    return subscribeToTable("client_document_types", () => void load());
  }, [load]);

  const save = async (t: Omit<ClientDocType, "id"> & { id?: string }) => {
    const { id, ...row } = t;
    const saved = await must<{ id: string }>(id
      ? supabase.from("client_document_types").update(row).eq("id", id).select("id").single()
      : supabase.from("client_document_types").insert(row).select("id").single());
    await load();
    return saved.id;
  };
  const remove = async (id: string) => {
    await must(supabase.from("client_document_types").delete().eq("id", id).select("id"));
    await load();
  };
  return { types, status, save, remove, reload: load };
}

export type NewDocument = { title: string; typeId: string; visible: boolean; sign: boolean; expiry: string | null };

export async function addClientDocument(clientId: string, file: File, d: NewDocument) {
  const stored = await storeFile(file);
  try {
    await must(supabase.from("documents").insert({
      ...stored, client_id: clientId, title: d.title.trim() || file.name, type_id: d.typeId,
      visible_to_staff: d.visible, requires_signature: d.sign, expiry_date: d.expiry, status: "approved",
    }).select("id"));
  } catch (e) {
    await discardFile(stored.file_path);
    throw e;
  }
}

export async function replaceClientDocument(docId: string, file: File, expiry: string | null) {
  const f = await storeFile(file);
  try {
    await must(supabase.rpc("replace_document", { p_doc: docId, p_path: f.file_path, p_name: f.file_name, p_mime: f.mime_type, p_size: f.size_bytes, p_expiry: expiry }));
  } catch (e) {
    await discardFile(f.file_path);
    throw e;
  }
}

export const fetchVersions = (docId: string) =>
  must<DocVersion[]>(supabase.from("document_versions").select("id,version,file_path,file_name,size_bytes,expiry_date,uploaded_at,uploaded_by,replaced_at").eq("document_id", docId).order("version", { ascending: false }));

/** Everything the Documents tab of one client shows. */
export function useClientDocuments(clientId: string) {
  const [docs, setDocs] = useState<ClientDoc[]>([]);
  const [signers, setSigners] = useState<Signer[]>([]);
  const [signatures, setSignatures] = useState<DocSignature[]>([]);
  const [people, setPeople] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, s, sig] = await Promise.all([
        must(supabase.from("documents").select(COLUMNS).eq("client_id", clientId).order("updated_at", { ascending: false })),
        must(supabase.rpc("client_document_signers", { p_client: clientId })),
        must(supabase.from("document_signatures").select("id,document_id,version,caregiver_id,signer_name,attestation,strokes,width,height,signed_at,documents!inner(client_id)").eq("documents.client_id", clientId).order("signed_at")),
      ]);
      setDocs(d as unknown as ClientDoc[]);
      setSigners((s ?? []) as Signer[]);
      setSignatures(sig as unknown as DocSignature[]);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    void load();
    void supabase.from("profiles").select("id,first_name,last_name").then(({ data }) =>
      setPeople(new Map((data ?? []).map((p) => [p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" ")]))));
    const offs = ["documents", "document_signatures"].map((t) => subscribeToTable(t, () => void load()));
    return () => offs.forEach((off) => off());
  }, [load]);

  const update = async (ids: string[], patch: Partial<ClientDoc>) => {
    await must(supabase.from("documents").update(patch).in("id", ids).select("id"));
    await load();
  };

  return { docs, signers, signatures, people, loading, error, reload: load, update };
}
