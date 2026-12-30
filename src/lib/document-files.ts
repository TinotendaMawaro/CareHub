import { storagePath } from "@/lib/documents";
import { supabase } from "@/lib/supabase/client";

type FileRef = { file_path: string; file_name: string };

/** Puts a file in private storage and returns the columns that describe it. */
export async function storeFile(file: File) {
  // The random part keeps two files with the same name, dropped together, apart.
  const path = storagePath(`office/${crypto.randomUUID().slice(0, 8)}`, file.name);
  const { error } = await supabase.storage.from("documents").upload(path, file, { contentType: file.type || undefined, upsert: false });
  if (error) throw new Error(error.message);
  return { file_path: path, file_name: file.name, mime_type: file.type || null, size_bytes: file.size };
}
export const discardFile = (path: string) => supabase.storage.from("documents").remove([path]);

export async function openFile(d: FileRef, download = false) {
  // Opened before waiting, or the browser treats it as a pop-up and blocks it.
  const tab = download ? null : window.open("", "_blank");
  const { data, error } = await supabase.storage.from("documents").createSignedUrl(d.file_path, 300, download ? { download: d.file_name } : undefined);
  if (error || !data) { tab?.close(); throw new Error(error?.message ?? "Try again."); }
  if (tab) { tab.opener = null; tab.location.href = data.signedUrl; }
  else window.location.assign(data.signedUrl);
}

/** Database errors read "code: message"; people only need the message. */
export const plainError = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e)).replace(/^[a-z_]+: /, "");

/** Archived clients' documents are kept but need no chasing. Empty on a database without archiving. */
export async function archivedClientIds(): Promise<Set<string>> {
  const { data } = await supabase.from("clients").select("id").not("archived_at", "is", null);
  return new Set((data ?? []).map((r) => r.id as string));
}
