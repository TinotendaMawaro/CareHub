import { supabase } from "@/lib/supabase/client";

/** fetch() to our own API with the signed-in user's token. Throws the server's error message. */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { data: s } = await supabase.auth.getSession();
  const res = await fetch(path, {
    ...init,
    headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${s.session?.access_token ?? ""}`, ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error((await res.clone().json().catch(() => ({})))?.error ?? `Request failed (${res.status})`);
  return res;
}

export const apiJson = async <T,>(path: string, init: RequestInit = {}): Promise<T> => (await apiFetch(path, init)).json() as Promise<T>;

/** Save a response as a file, keeping the server's filename when it sends one. */
export async function downloadResponse(res: Response, fallback: string) {
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallback;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}
