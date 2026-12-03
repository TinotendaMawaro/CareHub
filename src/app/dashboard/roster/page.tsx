"use client";

import { RosterBoard } from "@/components/scheduling/roster-board";

export default function RosterPage() {
  return (
    <RosterBoard
      defaultMode="client"
      title="Roster"
      description="Each client's week: who is supporting them and when. Switch to By staff to balance workloads."
    />
  );
}
