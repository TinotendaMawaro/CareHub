"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Flame, TrendingDown, TrendingUp } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { Card } from "@/components/ui/card";
import { healthInsights, type HealthKey, type Insight } from "@/lib/client-health";
import { cn } from "@/lib/utils";

const CLOSED_KEY = "carehub-client-insights-closed";

/** What matters across all clients this week. Choosing a line shows the clients behind it. */
export function HealthInsights({ data, onPick }: { data: ReturnType<typeof healthInsights>; onPick: (k: HealthKey) => void }) {
  const [open, setOpen] = useState(true);
  useEffect(() => { try { setOpen(localStorage.getItem(CLOSED_KEY) !== "1"); } catch { /* private mode */ } }, []);
  const toggle = () => { setOpen(!open); try { localStorage.setItem(CLOSED_KEY, open ? "1" : "0"); } catch { /* private mode */ } };
  const col = (title: string, icon: React.ReactNode, list: Insight[], empty: string) => (
    <div className="min-w-0"><h3 className="flex items-center gap-1.5 text-sm font-semibold">{icon}{title}</h3>
      {list.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{empty}</p> : <ul className="mt-1.5 space-y-0.5">{list.map((i) => <li key={i.key}>{i.count > 0 ? <button type="button" className="-mx-2 w-full rounded-md px-2 py-1 text-left text-sm hover:bg-accent/60" onClick={() => onPick(i.key)}>{i.text}</button> : <span className="block py-1 text-sm">{i.text}</span>}</li>)}</ul>}</div>
  );
  return (
    <Card className="p-4">
      <button type="button" aria-expanded={open} onClick={toggle} className="flex w-full items-center justify-between gap-2 text-left">
        <span><span className="block font-semibold">This week</span><span className="block text-xs text-muted-foreground">{data.since ? `Compared with the week of ${showDate(data.since)}` : "Changes will show from next week, once there is a week to compare with."}</span></span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className={cn("mt-4 grid gap-5", data.since && "md:grid-cols-3")}>
          {col("Top priorities", <Flame className="h-4 w-4 text-red-600" />, data.priorities, "Nothing serious is open.")}
          {data.since && col("Getting worse", <TrendingUp className="h-4 w-4 text-amber-600" />, data.emerging, "Nothing else has gone up.")}
          {data.since && col("Improving", <TrendingDown className="h-4 w-4 text-emerald-600" />, data.improving, "Nothing has come down yet.")}
        </div>
      )}
    </Card>
  );
}
