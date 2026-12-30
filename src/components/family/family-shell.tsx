"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CareHubLogoWithText } from "@/components/ui/carehub-logo";

/** The page a family member sees before they have the app open. */
export function FamilyShell({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <main className="mesh-bg flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6">
        <CareHubLogoWithText size={112} className="mx-auto" />
        <Card className="glass rounded-2xl border-white/60 shadow-2xl"><CardHeader><CardTitle>{title}</CardTitle>{hint && <CardDescription>{hint}</CardDescription>}</CardHeader><CardContent className="space-y-4">{children}</CardContent></Card>
      </div>
    </main>
  );
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "Something went wrong. Try again.");
  return json as T;
}
