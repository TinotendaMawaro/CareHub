"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, Loader2 } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import type { Forecast, FundOption } from "@/lib/billing";
import { billingRpc, type ForecastInput } from "@/lib/billing-rpc";
import { plainError } from "@/lib/document-files";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

export const selectCls =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

export const fundLabel = (f: Pick<FundOption, "name" | "starts_on" | "expires_on">) => `${f.name} (${showDate(f.starts_on)} to ${showDate(f.expires_on)})`;

/** Forecast for the given shifts, re-run shortly after the inputs settle. Pass null for none. */
export function useForecast(input: ForecastInput | null) {
  const [state, setState] = useState<{ data: Forecast | null; error: string | null; busy: boolean }>({ data: null, error: null, busy: false });
  const key = input ? JSON.stringify(input) : "";
  const turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    if (!key) { setState({ data: null, error: null, busy: false }); return; }
    setState((s) => ({ ...s, busy: true }));
    const t = setTimeout(() => {
      billingRpc.forecast(JSON.parse(key)).then(
        (data) => mine === turn.current && setState({ data, error: null, busy: false }),
        (e) => mine === turn.current && setState({ data: null, error: plainError(e), busy: false }),
      );
    }, 350);
    return () => clearTimeout(t);
  }, [key]);
  return state;
}

/** Choose a fund, and see what the shifts would do to it. `date` greys out funds that do not cover it. */
export function FundPicker({ id, label, funds, value, date, forecast, single, disabled, onChange }: {
  id: string; label: string; funds: FundOption[]; value: string; date: string; forecast: ReturnType<typeof useForecast>; single?: boolean; disabled?: boolean; onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const f = forecast.data;
  const gap = f ? f.short + f.after_expiry + f.before_start : 0;
  const daysLeft = f ? Math.round((Date.parse(f.expires_on) - Date.parse(date || f.expires_on)) / 86_400_000) : 0;
  return (
    <div className="space-y-2">
      <div>
        <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
        <select id={id} className={selectCls} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <option value="">No fund</option>
          {funds.map((x) => {
            const why = date > x.expires_on ? " - ended by this date" : date && date < x.starts_on ? " - not started" : "";
            return <option key={x.id} value={x.id} disabled={!!why && x.id !== value}>{fundLabel(x)}{why}</option>;
          })}
        </select>
      </div>
      {value && (
        <div className={cn("rounded-md border text-sm", gap > 0 ? "border-destructive/40 bg-destructive/5" : "bg-muted/30")} aria-live="polite">
          {forecast.error ? <p className="p-3 text-destructive">{forecast.error}</p> : !f ? (
            <p className="flex items-center gap-2 p-3 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Working out the balance</p>
          ) : (
            <>
              <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-2 p-3 text-left">
                <span>Balance after {single ? "this shift" : `${f.count} shift${f.count === 1 ? "" : "s"}`}: <strong className={cn("tabular-nums", f.after < 0 && "text-destructive")}>{money(f.after)}</strong></span>
                {forecast.busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" /> : <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} />}
              </button>
              {open && (
                <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t px-3 py-2 [&>dd]:text-right [&>dd]:tabular-nums [&>dt]:text-muted-foreground">
                  <dt>Available now</dt><dd>{money(f.balance)}</dd>
                  <dt>{f.count === 1 ? "Shift hours" : "Total hours"}</dt><dd>{f.hours}</dd>
                  <dt>{f.count === 1 ? "Shift cost" : "Total cost"}</dt><dd>{money(f.cost)}</dd>
                  <dt>Fund ends</dt><dd>{showDate(f.expires_on)}{daysLeft >= 0 && <span className="text-muted-foreground"> ({daysLeft} days after)</span>}</dd>
                </dl>
              )}
              {(gap > 0 || f.unpriced > 0) && (
                <ul className="space-y-1 border-t px-3 py-2 text-xs">
                  {f.short > 0 && <Warn>Not enough money: {f.count === 1 ? "this costs more than is available" : `${f.short} of ${f.count} shifts do not fit`}{f.runs_out_on && f.count > 1 ? `, from ${showDate(f.runs_out_on)}` : ""}.</Warn>}
                  {f.after_expiry > 0 && <Warn>{f.after_expiry === 1 && f.count === 1 ? "This is" : `${f.after_expiry} shift${f.after_expiry === 1 ? " is" : "s are"}`} after the fund ends.</Warn>}
                  {f.before_start > 0 && <Warn>{f.before_start} shift{f.before_start === 1 ? " is" : "s are"} before the fund starts.</Warn>}
                  {f.unpriced > 0 && <Warn>{f.unpriced === f.count ? "There is no price yet" : `${f.unpriced} shifts have no price`}, so the real cost will be higher.</Warn>}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Warn({ children }: { children: React.ReactNode }) {
  return <li className="flex gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" /><span>{children}</span></li>;
}
