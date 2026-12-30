import { confirmDialog } from "@/components/ui/app-dialogs";
import { toast } from "@/hooks/use-toast";
import { clientRpc } from "@/lib/client-rpc";
import type { Client } from "@/lib/types";

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const failed = (title: string, e: unknown) => { toast({ title, description: e instanceof Error ? e.message : String(e), variant: "destructive" }); return false; };

/** Confirms, archives, and says what happened. Resolves true when it went through. */
export async function archiveClients(clients: Client[]): Promise<boolean> {
  const ids = clients.map((c) => c.id);
  const who = clients.length === 1 ? clients[0].fullName : plural(clients.length, "client");
  try {
    const i = await clientRpc.impact(ids);
    const lines = [
      i.after_today ? `${plural(i.after_today, "shift")} from tomorrow onwards will be removed and the staff told.` : "They have no shifts booked from tomorrow onwards.",
      i.today ? `${plural(i.today, "shift")} today will stay in place, so cancel anything that should not go ahead.` : "",
      "Records, notes and invoices are kept. You can restore them at any time, but removed shifts do not come back.",
    ];
    if (!(await confirmDialog({ title: `Archive ${who}?`, description: lines.filter(Boolean).join("\n\n"), confirmLabel: "Archive", destructive: true }))) return false;
    const r = await clientRpc.archive(ids);
    toast({ title: `Archived ${who}`, description: r.removed + r.left_group ? `${plural(r.removed + r.left_group, "shift")} updated.` : undefined });
    return true;
  } catch (e) {
    return failed("Could not archive", e);
  }
}

export async function restoreClients(clients: Client[]): Promise<boolean> {
  try {
    await clientRpc.restore(clients.map((c) => c.id));
    toast({ title: clients.length === 1 ? `${clients[0].fullName} is back in your client list` : `${clients.length} clients restored` });
    return true;
  } catch (e) {
    return failed("Could not restore", e);
  }
}
