/**
 * Short forms of the in-app dialogs: `await askConfirm("Delete this?")`, `await askText("Why?")`.
 * Drawn by <AppDialogs /> in the root layout, like confirmDialog and promptDialog.
 */
import { confirmDialog, promptDialog } from "@/components/ui/app-dialogs";

const DESTRUCTIVE = /\b(delete|remove|disconnect|void|archive|reset|turn off|sign .* out|unassign)\b/i;

/** The first sentence or paragraph becomes the title; the rest is the description. */
export function splitMessage(o: string): { title: string; description?: string; destructive: boolean } {
  const [first, ...rest] = o.split(/\n\n/);
  const desc = rest.join("\n\n").trim();
  if (desc) return { title: first, description: desc, destructive: DESTRUCTIVE.test(first) };
  const m = /^([^?.!]{3,90}[?.!])\s+([\s\S]+)$/.exec(o);
  return m ? { title: m[1], description: m[2], destructive: DESTRUCTIVE.test(m[1]) } : { title: o, destructive: DESTRUCTIVE.test(o) };
}

export const askConfirm = (message: string): Promise<boolean> => confirmDialog(splitMessage(message));

/** Resolves to the trimmed text, or null when cancelled. */
export const askText = (message: string): Promise<string | null> => promptDialog({ ...splitMessage(message), destructive: false, confirmLabel: "Continue" });
