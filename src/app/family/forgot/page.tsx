"use client";

import { useState } from "react";
import { FamilyShell, postJson } from "@/components/family/family-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function FamilyForgot() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  return (
    <FamilyShell title="Forgot your password?" hint="For family members. Staff should ask the office.">
      {answer ? <p role="status" className="text-sm">{answer}</p> : (
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try {
            const r = await postJson<{ email: boolean }>("/api/family/forgot", { email });
            setAnswer(r.email ? `If ${email} has a family login, a link to choose a new password is on its way. Check your junk folder too.` : "Password emails are not set up. Ask your care provider to send you a new link.");
          } catch (x) { setAnswer((x as Error).message); }
          setBusy(false);
        }}>
          <div><Label htmlFor="ff-email">Email</Label><Input id="ff-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <Button type="submit" className="w-full" disabled={busy || !email}>{busy ? "Sending..." : "Send the link"}</Button>
        </form>
      )}
    </FamilyShell>
  );
}
