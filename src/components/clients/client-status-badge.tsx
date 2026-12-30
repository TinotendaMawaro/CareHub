import { statusMeta } from "@/lib/client-lifecycle";
import { cn } from "@/lib/utils";

export function ClientStatusBadge({ status, archived, className }: { status: string; archived?: boolean; className?: string }) {
  const m = statusMeta(status);
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold", archived ? "bg-muted text-muted-foreground" : m.tone, className)}>
      <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", archived ? "bg-muted-foreground" : m.dot)} />
      {archived ? "Archived" : m.label}
    </span>
  );
}
