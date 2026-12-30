"use client";

import Link from "next/link";
import { ListChecks, TrendingUp, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import CaregiverHoursChart from "./caregiver-hours-chart";
import IncidentSummary from "./incident-summary";
import { useIncidents } from "@/hooks/use-incidents";

export default function ReportsPage() {
  const { incidents, loading } = useIncidents();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-lg">Loading reports...</div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold font-headline">Reports & Analytics</h1>
          <p className="text-muted-foreground">
            Insights into staff performance and client care.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild><Link href="/dashboard/reports/care-progress"><TrendingUp className="mr-1.5 h-4 w-4" />Care plan progress</Link></Button>
          <Button variant="outline" asChild><Link href="/dashboard/reports/care-activity"><ListChecks className="mr-1.5 h-4 w-4" />Care activity log</Link></Button>
          <Button variant="outline" asChild><Link href="/dashboard/reports/missing-funds"><Wallet className="mr-1.5 h-4 w-4" />Missing funds</Link></Button>
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-3">
          <Card>
            <CardHeader>
              <CardTitle>Staff Hours</CardTitle>
              <CardDescription>
                Weekly logged hours per staff member.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CaregiverHoursChart />
            </CardContent>
          </Card>
        </div>
        <div className="lg:col-span-2">
            <IncidentSummary reports={incidents} />
        </div>
      </div>
    </div>
  );
}
