"use client";

import { useState, useEffect, useMemo } from "react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useTimesheets } from "@/hooks/use-timesheets";
import { supabase } from "@/lib/supabase/client";
import { mapTimesheetTotal } from "@/lib/supabase/mappers";
import { useShifts } from "@/hooks/use-shifts";
import ShiftTable from "@/components/scheduling/ShiftTable";
import { useAuth } from "@/hooks/use-auth";
import { StaffMatching } from "@/components/matching/staff-matching";
import { ArrowLeft, CalendarDays, History } from "lucide-react";
import Link from "next/link";
import { CategoryField } from "@/components/app/category-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";

const TABS = ["timesheets", "schedule", "matching", "details"];

export default function CaregiverProfilePage() {
  const router = useRouter();
  const pathname = usePathname();
  const asked = useSearchParams().get("tab") ?? "";
  const params = useParams();
  const caregiverId = params.id as string;
  const { caregivers } = useCaregivers();
  const caregiver = caregivers.find((c) => c.id === caregiverId);
  const { timesheets, loading } = useTimesheets(caregiverId);
  const [totals, setTotals] = useState<Record<string, any>>({});
  const { isAdmin } = useAuth();
  const { toast } = useToast();
  const { shifts, caregivers: allCaregivers } = useShifts();
  const caregiverShifts = useMemo(() => shifts.filter((s) => s.caregiverId === caregiverId), [shifts, caregiverId]);

  useEffect(() => {
    if (timesheets.length === 0) return;
    let active = true;
    void supabase
      .from("timesheet_totals")
      .select("*")
      .in("timesheet_id", timesheets.map((t) => t.id))
      .then(({ data }) => {
        if (!active) return;
        const next: Record<string, any> = {};
        for (const row of data ?? []) next[row.timesheet_id] = mapTimesheetTotal(row);
        setTotals(next);
      });
    return () => {
      active = false;
    };
  }, [timesheets]);

  if (!caregiver) {
    return <div className="p-6">Staff not found.</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Link href="/dashboard/caregivers">
            <Button variant="ghost" size="icon">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-semibold font-headline">{caregiver.name}</h1>
            <p className="text-sm text-muted-foreground">Staff profile</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">{caregiver.availability}</Badge>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/print/calendar?kind=staff&id=${caregiver.id}`}><CalendarDays className="mr-1.5 h-4 w-4" />Print roster</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/dashboard/activity?entity=staff&id=${caregiver.id}&from=2020-01-01`}><History className="mr-1.5 h-4 w-4" />History</Link>
          </Button>
        </div>
      </div>

      <Tabs value={TABS.includes(asked) ? asked : "timesheets"} onValueChange={(v) => router.replace(`${pathname}?tab=${v}`, { scroll: false })} className="space-y-4">
        <TabsList>
          <TabsTrigger value="timesheets">Timesheets</TabsTrigger>
          <TabsTrigger value="schedule">Schedule</TabsTrigger>
          <TabsTrigger value="matching">Matching</TabsTrigger>
          <TabsTrigger value="details">Details</TabsTrigger>
        </TabsList>

        <TabsContent value="timesheets" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Fortnightly Timesheets</CardTitle>
              <CardDescription>Pay history and current period.</CardDescription>
            </CardHeader>
            <CardContent>
              {loading ? (
                <p className="text-sm text-muted-foreground">Loading...</p>
              ) : timesheets.length === 0 ? (
                <p className="text-sm text-muted-foreground">No timesheets yet.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Period</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Gross Pay</TableHead>
                      <TableHead className="text-right">Adjustments</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {timesheets.map((t) => {
                      const total = totals[t.id];
                      return (
                        <TableRow key={t.id}>
                          <TableCell>{t.payPeriodId}</TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                t.status === "approved"
                                  ? "default"
                                  : t.status === "rejected"
                                  ? "destructive"
                                  : "outline"
                              }
                            >
                              {t.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {total ? `$${total.totalGross.toFixed(2)}` : "—"}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {total ? `$${total.adjustments.toFixed(2)}` : "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button variant="ghost" size="sm" asChild>
                              <Link href={`/dashboard/timesheets/${t.id}`}>View</Link>
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="schedule" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Schedule</CardTitle>
              <CardDescription>Shifts for {caregiver.name}</CardDescription>
            </CardHeader>
            <CardContent>
              <ShiftTable shifts={caregiverShifts} caregivers={allCaregivers} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="matching">
          <StaffMatching key={caregiver.id} staffId={caregiver.id} staffName={caregiver.name} />
        </TabsContent>

        <TabsContent value="details" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Worker Details</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-2">
              <div>
                <p className="text-sm text-muted-foreground">Name</p>
                <p className="font-medium">{caregiver.name}</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Email</p>
                <p className="font-medium">{caregiver.email}</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Phone</p>
                <p className="font-medium">{caregiver.phone}</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Experience</p>
                <p className="font-medium">{caregiver.experience} years</p>
              </div>
              <CategoryField kind="staff" id={caregiver.id} />
              <div>
                <Label htmlFor="max-hours">Most hours a week</Label>
                <Input id="max-hours" type="number" min={1} max={100} step={0.5} className="mt-1 w-32" placeholder="No limit"
                  defaultValue={caregiver.maxWeeklyHours ?? ""} key={`mh${caregiver.maxWeeklyHours}`}
                  onBlur={async (e) => {
                    const v = e.target.value.trim() === "" ? null : Math.min(100, Math.max(1, Number(e.target.value)));
                    if (v === (caregiver.maxWeeklyHours ?? null) || (v !== null && Number.isNaN(v))) return;
                    const { error } = await supabase.from("caregivers").update({ max_weekly_hours: v }).eq("id", caregiver.id);
                    toast(error ? { title: "Could not save", description: error.message, variant: "destructive" } : { title: v ? `Limit set to ${v} hours a week` : "No weekly limit" });
                  }} />
                <p className="mt-1 text-xs text-muted-foreground">Staff suggestions leave {caregiver.name.split(" ")[0]} out once a shift would take them past this.</p>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
