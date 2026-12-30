import { supabase } from "@/lib/supabase/client";
import type { Channel, ClientMessage } from "./messages";
import { must } from "./facilities";

/** The server answered and refused, so nothing was sent. A lost connection is not this. */
export class Refused extends Error {}

async function server<T>(path: string, body?: object): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", authorization: `Bearer ${data.session?.access_token}` }, body: body && JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new (res.status < 500 || res.status === 503 ? Refused : Error)(json.error ?? `Something went wrong (${res.status}).`);
  return json as T;
}

export type SendResult = { sent: number; repeated: number; failed: { clientId: string; error: string }[] };
export const messageApi = {
  ready: () => server<{ email: boolean; sms: boolean }>("/api/messages/status"),
  send: (m: { batchId: string; channel: Channel; clientIds: string[]; subject: string; body: string; attachments: { name: string; path: string }[] }) => server<SendResult>("/api/messages/send", m),
  list: (client: string) => must<ClientMessage[]>(supabase.from("client_messages").select("*").eq("client_id", client).order("created_at", { ascending: false }).limit(200)),
  markRead: (client: string) => must(supabase.rpc("mark_client_messages_read", { p_client: client })),
  notes: (client: string, from: string, to: string) =>
    must<{ note: string; timestamp: string; caregivers: { name: string } | null }[]>(supabase.from("shift_notes").select("note,timestamp,caregivers(name)").eq("client_id", client).gte("timestamp", from).lt("timestamp", to).order("timestamp").limit(200)),
};
