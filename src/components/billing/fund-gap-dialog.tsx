"use client";

import { useState } from "react";
import { showDate } from "@/components/clients/client-journey";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { lastFundedDate, type Forecast } from "@/lib/billing";
import { cn } from "@/lib/utils";

export type FundGap = { forecasts: Forecast[]; dates: string[]; perDay: number };

/** A fund runs out or ends before the bookings do. Choose what happens; nothing has been saved yet. */
export function FundGapDialog({ gap, onChoose, onClose }: { gap: FundGap; onChoose: (stopOn?: string) => void; onClose: () => void }) {
  const { forecasts, dates, perDay } = gap;
  const total = dates.length * perDay;
  const stop = dates.length > 1 ? lastFundedDate(forecasts, dates[0]) : null;
  const kept = stop ? dates.filter((d) => d <= stop).length * perDay : 0;
  const [choice, setChoice] = useState<"stop" | "all">(stop && kept ? "stop" : "all");
  const depletes = forecasts.some((f) => f.short > 0);
  const late = forecasts.find((f) => f.after_expiry > 0);
  const unfunded = Math.max(...forecasts.map((f) => f.short + f.after_expiry + f.before_start));

  const options = [
    ...(stop && kept ? [{ key: "stop" as const, title: `End the series on ${showDate(stop)}`, body: `Creates ${kept} of ${total} shifts, all within the ${depletes ? "money available" : "fund's dates"}.` }] : []),
    { key: "all" as const, title: total === 1 ? "Create it with no fund" : `Create all ${total} shifts`, body: total === 1 ? "You can give it a fund later." : `About ${unfunded} will have no fund. You can find them under Finance, Missing funds.` },
  ];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{depletes ? "The fund is likely to run out" : late ? "This goes past the end of the fund" : "This starts before the fund does"}</DialogTitle>
          <DialogDescription>
            {depletes ? (total === 1 ? "This shift costs more than the fund has left." : `At this rate the money runs out on ${showDate(forecasts.flatMap((f) => (f.runs_out_on ? [f.runs_out_on] : [])).sort()[0])}.`)
              : late ? `The fund ends on ${showDate(late.expires_on)}.` : "Some shifts fall before the fund's start date."} Nothing has been created yet.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2" role="radiogroup" aria-label="What to do">
          {options.map((o) => (
            <label key={o.key} className={cn("flex cursor-pointer gap-3 rounded-lg border p-3 text-sm", choice === o.key && "border-primary bg-primary/10")}>
              <input type="radio" name="fund-gap" className="mt-1" checked={choice === o.key} onChange={() => setChoice(o.key)} />
              <span><span className="font-medium">{o.title}</span><span className="block text-muted-foreground">{o.body}</span></span>
            </label>
          ))}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Go back</Button><Button onClick={() => onChoose(choice === "stop" ? stop! : undefined)}>Create shifts</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
