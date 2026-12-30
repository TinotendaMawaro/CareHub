"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ArrowUpRight, Cake, CircleDollarSign, Clock, MessageSquare, TriangleAlert, Wallet } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ComplianceWidget } from "@/components/dashboard/compliance-widget";
import { useBilling } from "@/hooks/use-billing";
import { useBudgetsAtRisk } from "@/hooks/use-budgets-at-risk";
import { useClients } from "@/hooks/use-clients";
import { useOrganisation } from "@/hooks/use-organisation";
import { useWallPosts } from "@/hooks/use-wall-posts";
import { initials } from "@/lib/avatar";
import { isoToZonedInput, money } from "@/lib/format";
import { addDays, dayLabel } from "@/lib/week";
import { cn } from "@/lib/utils";

/**
 * The business side of operations: money, plan budgets, compliance and people. Everything about
 * shifts happening now lives on the Live tab, and anything waiting on the office on My tasks.
 */
export function BusinessSnapshot() {
  const { org } = useOrganisation();
  const tz = org.timezone;
  const today = isoToZonedInput(new Date(), tz).slice(0, 10);
  const { billing, loading: billingLoading } = useBilling();
  const { clients } = useClients();
  const { posts } = useWallPosts();
  const names = useMemo(() => Object.fromEntries(clients.map((c) => [c.id, c.fullName])), [clients]);
  const { budgetsAtRisk, loading: budgetsLoading } = useBudgetsAtRisk(names);

  const cash = useMemo(() => {
    const month = today.slice(0, 7);
    const inMonth = billing.filter((b) => isoToZonedInput(b.createdAt.toISOString(), tz).slice(0, 7) === month && b.status !== "Cancelled");
    const open = billing.filter((b) => b.status === "Sent" || b.status === "Overdue");
    const overdue = billing.filter((b) => b.status === "Overdue");
    const sum = (xs: typeof billing) => xs.reduce((a, b) => a + (b.total || 0), 0);
    return {
      invoiced: sum(inMonth), invoicedN: inMonth.length,
      paid: sum(billing.filter((b) => b.status === "Paid" && b.paymentDate && isoToZonedInput(b.paymentDate.toISOString(), tz).slice(0, 7) === month)),
      open: sum(open), openN: open.length,
      overdue: sum(overdue), overdueN: overdue.length,
    };
  }, [billing, today, tz]);

  // client birthdays in the next 7 days, soonest first
  const birthdays = useMemo(() => {
    const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
    return clients.flatMap((c) => {
      if (!c.dateOfBirth) return [];
      const md = c.dateOfBirth.slice(5, 10);
      const i = days.findIndex((d) => d.slice(5, 10) === md);
      return i < 0 ? [] : [{ id: c.id, name: c.fullName, avatar: c.avatarUrl, inDays: i, day: days[i], turns: Number(days[i].slice(0, 4)) - Number(c.dateOfBirth.slice(0, 4)) }];
    }).sort((a, b) => a.inDays - b.inDays);
  }, [clients, today]);

  const tiles = [
    { label: "Invoiced this month", value: money(cash.invoiced), sub: `${cash.invoicedN} invoice${cash.invoicedN === 1 ? "" : "s"}`, icon: CircleDollarSign, href: "/dashboard/invoices" },
    { label: "Paid this month", value: money(cash.paid), sub: "Marked paid", icon: ArrowUpRight, href: "/dashboard/invoices" },
    { label: "Waiting for payment", value: money(cash.open), sub: `${cash.openN} sent`, icon: Clock, href: "/dashboard/invoices" },
    { label: "Overdue", value: money(cash.overdue), sub: cash.overdueN ? `${cash.overdueN} past the due date` : "Nothing overdue", icon: TriangleAlert, href: "/dashboard/invoices", bad: cash.overdueN > 0 },
  ];

  return (
    <section className="space-y-4" aria-labelledby="business-heading">
      <h2 id="business-heading" className="pt-2 text-lg font-semibold">Money, plans and people</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <Link key={t.label} href={t.href} className="block">
            <Card className="h-full p-4 transition-all hover:shadow-md">
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">{t.label}</p>
                <t.icon className={cn("h-4 w-4", t.bad ? "text-destructive" : "text-muted-foreground")} />
              </div>
              <p className={cn("mt-1 text-2xl font-semibold tabular-nums", billingLoading && "animate-pulse text-muted-foreground")}>{billingLoading ? "..." : t.value}</p>
              <p className={cn("text-xs", t.bad ? "text-destructive" : "text-muted-foreground")}>{t.sub}</p>
            </Card>
          </Link>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base"><Wallet className="h-4 w-4" />Plan budgets at risk</CardTitle>
            <CardDescription className="text-xs">Spending faster than the plan period is passing</CardDescription>
          </CardHeader>
          <CardContent>
            {budgetsLoading ? (
              <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="h-9 animate-pulse rounded bg-muted" />)}</div>
            ) : budgetsAtRisk.length === 0 ? (
              <p className="text-sm text-muted-foreground">Every plan is on track. Add plans and budgets on a client to track them here.</p>
            ) : (
              <ul className="space-y-2.5">
                {budgetsAtRisk.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-2">
                    <Link href={`/dashboard/clients/${b.id}`} className="min-w-0 hover:underline">
                      <p className="truncate text-sm font-medium">{b.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{b.category}: {b.percentUsed.toFixed(0)}% used, {b.timeElapsed.toFixed(0)}% of the plan gone</p>
                    </Link>
                    <Badge variant={b.percentUsed > 90 ? "destructive" : b.percentUsed > 75 ? "outline" : "secondary"}>
                      {b.percentUsed > 90 ? "At risk" : b.percentUsed > 75 ? "Watch" : "OK"}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <ComplianceWidget />

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base"><Cake className="h-4 w-4" />Client birthdays</CardTitle>
            <CardDescription className="text-xs">Today and the next 6 days</CardDescription>
          </CardHeader>
          <CardContent>
            {birthdays.length === 0 ? (
              <p className="text-sm text-muted-foreground">No birthdays this week.</p>
            ) : (
              <ul className="space-y-2">
                {birthdays.slice(0, 6).map((b) => {
                  const l = dayLabel(b.day);
                  return (
                    <li key={b.id} className="flex items-center gap-2 text-sm">
                      <Avatar className="h-7 w-7">
                        {b.avatar && <AvatarImage src={b.avatar} alt="" />}
                        <AvatarFallback className="text-[10px]">{initials(b.name)}</AvatarFallback>
                      </Avatar>
                      <Link href={`/dashboard/clients/${b.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{b.name}</Link>
                      <span className={cn("shrink-0 text-xs", b.inDays === 0 ? "font-semibold text-primary" : "text-muted-foreground")}>
                        {b.inDays === 0 ? `Today, turns ${b.turns}` : `${l.weekday} ${l.day} ${l.month}`}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base"><MessageSquare className="h-4 w-4" />Message wall</CardTitle>
            <CardDescription className="text-xs">The latest notices for the team</CardDescription>
          </div>
          <Link href="/dashboard/chat" className="text-xs font-medium text-primary hover:underline">Open chat</Link>
        </CardHeader>
        <CardContent>
          {posts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No notices yet.</p>
          ) : (
            <ul className="grid gap-3 md:grid-cols-3">
              {posts.slice(0, 3).map((p) => (
                <li key={p.id} className="rounded-lg border p-3 text-sm">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{p.authorName}</span>
                    {p.priority !== "normal" && <Badge variant={p.priority === "urgent" ? "destructive" : "outline"} className="capitalize">{p.priority}</Badge>}
                  </div>
                  <p className="line-clamp-3 text-muted-foreground">{p.content}</p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
