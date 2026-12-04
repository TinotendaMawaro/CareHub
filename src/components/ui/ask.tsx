"use client";

/**
 * In-app replacements for window.confirm and window.prompt: `await askConfirm("Delete this?")`,
 * `await askText({ title: "Why?" })`. One host is mounted in the root layout.
 */
import * as React from "react";
import { AlertTriangle, HelpCircle } from "lucide-react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type ConfirmOpts = { title?: string; description?: string; confirmLabel?: string; cancelLabel?: string; destructive?: boolean };
type TextOpts = ConfirmOpts & { placeholder?: string; required?: boolean; initial?: string };
type Req =
  | { kind: "confirm"; opts: ConfirmOpts; resolve: (v: boolean) => void }
  | { kind: "text"; opts: TextOpts; resolve: (v: string | null) => void };

let push: ((r: Req) => void) | null = null;
const DESTRUCTIVE = /\b(delete|remove|disconnect|void|archive|reset|turn off|sign .* out|unassign)\b/i;

/** A message becomes the title; a long message is split into a title (first line) and description. */
function normalise(o: string | ConfirmOpts): ConfirmOpts {
  if (typeof o !== "string") return o;
  const [first, ...rest] = o.split(/\n\n/);
  const desc = rest.join("\n\n").trim();
  if (desc) return { title: first, description: desc, destructive: DESTRUCTIVE.test(first) };
  const m = /^([^?.!]{3,90}[?.!])\s+([sS]+)$/.exec(o);
  return m ? { title: m[1], description: m[2], destructive: DESTRUCTIVE.test(m[1]) } : { title: o, destructive: DESTRUCTIVE.test(o) };
}

export function askConfirm(o: string | ConfirmOpts): Promise<boolean> {
  return new Promise((resolve) => (push ? push({ kind: "confirm", opts: normalise(o), resolve }) : resolve(false)));
}

/** Resolves to the trimmed text, or null when cancelled. */
export function askText(o: string | TextOpts): Promise<string | null> {
  const opts: TextOpts = typeof o === "string" ? { title: o } : o;
  return new Promise((resolve) => (push ? push({ kind: "text", opts, resolve }) : resolve(null)));
}

export function AskHost() {
  const [queue, setQueue] = React.useState<Req[]>([]);
  const [text, setText] = React.useState("");
  const cur = queue[0];
  React.useEffect(() => {
    push = (r) => setQueue((q) => [...q, r]);
    return () => { push = null; };
  }, []);
  React.useEffect(() => { if (cur?.kind === "text") setText(cur.opts.initial ?? ""); }, [cur]);

  const handled = React.useRef<Req | null>(null);
  const done = (v: boolean) => {
    if (!cur || handled.current === cur) return; // Cancel also fires onOpenChange: answer once
    handled.current = cur;
    if (cur.kind === "confirm") cur.resolve(v);
    else cur.resolve(v ? text.trim() : null);
    setQueue((q) => q.slice(1));
  };
  if (!cur) return null;
  const o = cur.opts;
  const textMissing = cur.kind === "text" && o && (cur.opts as TextOpts).required !== false && !text.trim();

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) done(false); }}>
      <AlertDialogContent className="overflow-hidden">
        <div aria-hidden className={cn("pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r",
          o.destructive ? "from-rose-500 via-red-500 to-orange-400" : "from-violet-500 via-sky-500 to-emerald-400")} />
        <AlertDialogHeader>
          <div className="flex items-start gap-3">
            <span className={cn("mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ring-4",
              o.destructive ? "bg-rose-100 text-rose-600 ring-rose-50 dark:bg-rose-950 dark:ring-rose-950/40" : "bg-sky-100 text-sky-600 ring-sky-50 dark:bg-sky-950 dark:ring-sky-950/40")}>
              {o.destructive ? <AlertTriangle className="h-4 w-4" /> : <HelpCircle className="h-4 w-4" />}
            </span>
            <div className="space-y-1.5 text-left">
              <AlertDialogTitle className="leading-snug">{o.title}</AlertDialogTitle>
              {o.description && <AlertDialogDescription className="whitespace-pre-line">{o.description}</AlertDialogDescription>}
            </div>
          </div>
        </AlertDialogHeader>
        {cur.kind === "text" && (
          <Textarea autoFocus rows={3} value={text} placeholder={(o as TextOpts).placeholder} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !textMissing) { e.preventDefault(); done(true); } }} />
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{o.cancelLabel ?? "Cancel"}</AlertDialogCancel>
          <Button autoFocus={cur.kind === "confirm"} disabled={!!textMissing} variant={o.destructive ? "destructive" : "default"} onClick={() => done(true)}>
            {o.confirmLabel ?? (cur.kind === "text" ? "Continue" : o.destructive ? "Yes, go ahead" : "Confirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
