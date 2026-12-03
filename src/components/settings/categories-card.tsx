"use client";

import { useState } from "react";
import { Plus, Tags, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * The organisation's own lists: client types (e.g. SIL, Day program) and job titles (e.g. Registered
 * Nurse). Each client and staff member can then be given one. Saved with the page's Save button.
 */
export function CategoriesCard({ clientTypes, jobTitles, onChange, readOnly }: {
  clientTypes: string[]; jobTitles: string[]; readOnly: boolean;
  onChange: (k: "clientTypes" | "jobTitles", v: string[]) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Tags className="h-5 w-5" />Client types and job titles</CardTitle>
        <CardDescription>Your own categories. Pick one on each client or staff member to group and find them. Removing one here doesn&apos;t change anyone who already has it.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 md:grid-cols-2">
        <TagList label="Client types" placeholder="e.g. SIL, Day program, Respite" values={clientTypes} readOnly={readOnly} onChange={(v) => onChange("clientTypes", v)} />
        <TagList label="Job titles" placeholder="e.g. Registered Nurse, Support Worker" values={jobTitles} readOnly={readOnly} onChange={(v) => onChange("jobTitles", v)} />
      </CardContent>
    </Card>
  );
}

function TagList({ label, placeholder, values, readOnly, onChange }: {
  label: string; placeholder: string; values: string[]; readOnly: boolean; onChange: (v: string[]) => void;
}) {
  const [text, setText] = useState("");
  const clean = text.trim().replace(/\s+/g, " ");
  const dup = values.some((v) => v.toLowerCase() === clean.toLowerCase());
  const add = () => {
    if (!clean || dup || clean.length > 60 || values.length >= 100) return;
    onChange([...values, clean]);
    setText("");
  };
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <div className="flex min-h-10 flex-wrap gap-1.5 rounded-lg border bg-muted/20 p-2">
        {values.length === 0 && <span className="text-sm text-muted-foreground">None yet.</span>}
        {values.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-md border bg-card py-0.5 pl-2 pr-1 text-sm shadow-sm">
            {v}
            {!readOnly && (
              <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))} className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        ))}
      </div>
      {!readOnly && (
        <div className="flex gap-2">
          <Input value={text} placeholder={placeholder} aria-label={`New ${label.toLowerCase().replace(/s$/, "")}`} maxLength={60}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
          <Button type="button" variant="outline" disabled={!clean || dup} onClick={add}><Plus className="mr-1 h-4 w-4" />Add</Button>
        </div>
      )}
      {dup && clean && <p className="text-xs text-muted-foreground">Already on the list.</p>}
    </div>
  );
}
