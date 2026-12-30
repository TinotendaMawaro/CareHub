"use client";

import { useEffect, useState } from "react";
import { CircleCheck } from "lucide-react";
import { FamilyShell, postJson } from "@/components/family/family-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Who = { email: string; name: string; returning: boolean };

export default function FamilyWelcome() {
  const [token, setToken] = useState("");
  const [who, setWho] = useState<Who | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pw, setPw] = useState({ one: "", two: "" });
  const [state, setState] = useState<"checking" | "ready" | "saving" | "done" | "dead">("checking");

  useEffect(() => {
    const t = window.location.hash.slice(1);
    setToken(t);
    postJson<Who>("/api/family/password", { token: t }).then((w) => { setWho(w); setState("ready"); }).catch((e) => { setError(e.message); setState("dead"); });
  }, []);

  if (state === "checking") return <FamilyShell title="Checking your invitation"><p className="text-sm text-muted-foreground">One moment.</p></FamilyShell>;
  if (state === "dead") return <FamilyShell title="This link does not work"><p role="alert" className="text-sm">{error}</p></FamilyShell>;
  if (state === "done") return (
    <FamilyShell title="You are ready">
      <p className="flex items-start gap-2 text-sm"><CircleCheck className="h-5 w-5 shrink-0 text-emerald-600" />Your password is saved. Open the CareHub app on your phone and sign in with {who?.email}.</p>
      <Button asChild className="w-full"><a href="carehub://sign-in">Open the app</a></Button>
    </FamilyShell>
  );
  const short = pw.one.length > 0 && pw.one.length < 8, differ = pw.two.length > 0 && pw.one !== pw.two;
  return (
    <FamilyShell title={who?.returning ? "Choose a new password" : `Welcome, ${who?.name}`} hint={who?.returning ? undefined : "Choose a password to follow care visits and ask for changes."}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setState("saving"); setError(null);
        try { await postJson("/api/family/password", { token, password: pw.one }); setState("done"); } catch (x) { setError((x as Error).message); setState("ready"); }
      }}>
        <div><Label htmlFor="fw-email">Email</Label><Input id="fw-email" type="email" autoComplete="username" readOnly value={who?.email ?? ""} className="bg-muted" /></div>
        <div><Label htmlFor="fw-one">Password</Label><Input id="fw-one" type="password" autoComplete="new-password" maxLength={72} value={pw.one} onChange={(e) => setPw({ ...pw, one: e.target.value })} aria-describedby="fw-hint" />
          <p id="fw-hint" className={`mt-1 text-xs ${short ? "text-destructive" : "text-muted-foreground"}`}>At least 8 characters.</p></div>
        <div><Label htmlFor="fw-two">Confirm password</Label><Input id="fw-two" type="password" autoComplete="new-password" maxLength={72} value={pw.two} onChange={(e) => setPw({ ...pw, two: e.target.value })} />
          {differ && <p className="mt-1 text-xs text-destructive">The passwords are different.</p>}</div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" className="w-full" disabled={state === "saving" || pw.one.length < 8 || pw.one !== pw.two}>{state === "saving" ? "Saving..." : "Save password"}</Button>
      </form>
    </FamilyShell>
  );
}
