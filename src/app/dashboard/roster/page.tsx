"use client";

import { Suspense } from "react";
import { RosterBoard } from "@/components/scheduling/roster-board";

export default function RosterPage() {
  return (
    <Suspense fallback={null}>
      <RosterBoard
        defaultMode="staff"
        title="Roster"
        description="Plan the day, week, fortnight or month by staff, client or facility. Drag to reassign, drag edges to change times, click a shift to edit it."
      />
    </Suspense>
  );
}
