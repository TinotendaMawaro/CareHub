import { STAGES, goalProgress, type CareEntry, type CareGoal, type CareStage } from "@/lib/care-plan-rules";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const selectCls = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
export const GOAL_COLOURS = ["#0EA5E9", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#EC4899", "#64748B"];

export const StageBadge = ({ stage }: { stage: CareStage }) => <Badge variant="outline" className={cn("font-medium", STAGES[stage].tone)}>{STAGES[stage].label}</Badge>;

export function GoalProgress({ goal, entries }: { goal: CareGoal; entries: CareEntry[] }) {
  const { text, percent } = goalProgress(goal, entries);
  if (goal.tracking === "none") return <span className="text-xs text-muted-foreground">{text}</span>;
  return (
    <span className="flex items-center gap-2 text-xs tabular-nums">
      <span aria-hidden className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full" style={{ width: `${percent ?? 0}%`, background: goal.colour }} /></span>
      {text}
    </span>
  );
}
