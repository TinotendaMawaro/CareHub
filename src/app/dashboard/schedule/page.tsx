"use client";

import { RosterBoard } from "@/components/scheduling/roster-board";

export default function CalendarPage() {
  return (
    <RosterBoard
      defaultMode="staff"
      title="Calendar"
      description="The week at a glance. Drag shifts between staff or days, click one to edit it, or use + in a cell to add one. Switch to Day to drag out new shifts on a timeline."
    />
  );
}
