"use client";

import * as React from "react";
// Same primitive as Sheet and Dialog on purpose: react-alert-dialog bundles an older copy with its own
// focus trap, so on top of an open drawer the drawer would steal focus from the text box.
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

/**
 * In-app replacements for window.confirm and window.prompt. Await them from any handler;
 * <AppDialogs /> in the root layout draws them one at a time.
 */
interface DialogOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** promptDialog only: text to start from. */
  initialValue?: string;
}

interface Request extends DialogOptions {
  id: number;
  ask: boolean;
  /** null means cancelled; a plain confirm resolves to "". */
  resolve: (value: string | null) => void;
}

let queue: Request[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const EMPTY: Request[] = [];

function setQueue(next: Request[]) {
  queue = next;
  listeners.forEach((l) => l());
}

function open(options: DialogOptions, ask: boolean) {
  return new Promise<string | null>((resolve) => setQueue([...queue, { ...options, id: nextId++, ask, resolve }]));
}

/** Resolves true when confirmed, false when cancelled or dismissed. */
export async function confirmDialog(options: DialogOptions): Promise<boolean> {
  return (await open(options, false)) !== null;
}

/** Resolves the trimmed text, or null when cancelled. Empty text cannot be submitted. */
export function promptDialog(options: DialogOptions): Promise<string | null> {
  return open(options, true);
}

export function AppDialogs() {
  const requests = React.useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => queue,
    () => EMPTY,
  );
  const current = requests[0];
  return current ? <RequestDialog key={current.id} request={current} /> : null;
}

function RequestDialog({ request }: { request: Request }) {
  const [text, setText] = React.useState(request.initialValue ?? "");
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  const value = text.trim();

  function finish(result: string | null) {
    if (!queue.some((r) => r.id === request.id)) return; // already answered
    setQueue(queue.filter((r) => r.id !== request.id));
    request.resolve(result);
  }

  return (
    <DialogPrimitive.Root open onOpenChange={(isOpen) => { if (!isOpen) finish(null); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/80 animate-in fade-in-0" />
        <DialogPrimitive.Content
          role="alertdialog"
          className="fixed left-1/2 top-1/2 z-50 grid max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-lg border bg-background p-6 shadow-lg"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (request.ask ? inputRef : cancelRef).current?.focus();
          }}
          onInteractOutside={(e) => e.preventDefault()}
          {...(request.description ? {} : { "aria-describedby": undefined })}
        >
          <div className="space-y-2 text-center sm:text-left">
            <DialogPrimitive.Title className="text-lg font-semibold">{request.title}</DialogPrimitive.Title>
            {request.description && (
              <DialogPrimitive.Description className="whitespace-pre-line text-sm text-muted-foreground">{request.description}</DialogPrimitive.Description>
            )}
          </div>
          {request.ask && <Textarea ref={inputRef} aria-label={request.title} value={text} onChange={(e) => setText(e.target.value)} />}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button ref={cancelRef} type="button" variant="outline" onClick={() => finish(null)}>{request.cancelLabel ?? "Cancel"}</Button>
            <Button
              type="button"
              variant={request.destructive ? "destructive" : "default"}
              disabled={request.ask && !value}
              onClick={() => finish(request.ask ? value : "")}
            >
              {request.confirmLabel ?? "Confirm"}
            </Button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
