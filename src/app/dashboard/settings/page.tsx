"use client";

import { confirmDialog } from "@/components/ui/app-dialogs";
import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ImageIcon, ShieldCheck, Upload } from "lucide-react";
import { TotpEnrollPanel } from "@/components/auth/mfa-gate";
import { RolesPanel } from "@/components/settings/roles-panel";
import { ShiftTypesCard } from "@/components/settings/shift-types-card";
import { InfoHeadingsCard } from "@/components/settings/info-headings-card";
import { EmailNoticesCard } from "@/components/settings/email-notices-card";
import { TeamsCard } from "@/components/settings/teams-card";
import { CategoriesCard } from "@/components/settings/categories-card";
import { DraftRosteringCard } from "@/components/settings/draft-rostering-card";
import { FleetCard } from "@/components/settings/fleet-card";
import { XeroCard } from "@/components/settings/xero-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MATCH_MODES } from "@/lib/match-rules";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useOrganisation } from "@/hooks/use-organisation";
import { usePayrollSettings } from "@/hooks/use-timesheets";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase/client";
import type { LegalDocument, Organisation } from "@/lib/types";

const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];
const TIMEZONES = ["Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Adelaide", "Australia/Perth", "Australia/Darwin", "Australia/Hobart", "Pacific/Auckland"];

const TABS = ["organisation", "scheduling", "clients", "people", "invoicing", "payroll", "roles", "security", "terms"] as const;

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsInner />
    </Suspense>
  );
}

function SettingsInner() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const requested = params.get("tab");
  const tab = (TABS as readonly string[]).includes(requested ?? "") ? requested! : "organisation";
  const { isAdmin } = useAuth();
  const { org, save } = useOrganisation();
  const { settings: payroll, updateSettings: savePayroll } = usePayrollSettings();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Organisation>(org);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!dirty) setDraft(org); }, [org, dirty]);
  // back from Xero sign-in
  const xeroResult = params.get("xero");
  useEffect(() => {
    if (!xeroResult) return;
    toast(xeroResult === "connected" ? { title: "Xero connected", description: "Approved invoices can now be sent to Xero." }
      : { title: "Xero wasn't connected", description: params.get("message") ?? undefined, variant: "destructive" });
    router.replace(`${pathname}?tab=invoicing`, { scroll: false });
  }, [xeroResult]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = <K extends keyof Organisation>(k: K, v: Organisation[K]) => { setDraft((d) => ({ ...d, [k]: v })); setDirty(true); };

  async function persist() {
    setSaving(true);
    try {
      await save(draft);
      setDirty(false);
      toast({ title: "Settings saved" });
    } catch (e) {
      toast({ title: "Could not save", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally { setSaving(false); }
  }

  async function uploadLogo(file: File) {
    if (!LOGO_TYPES.includes(file.type)) return toast({ title: "Use a PNG, JPG, WebP or SVG image", variant: "destructive" });
    if (file.size > 2 * 1024 * 1024) return toast({ title: "Logo must be under 2 MB", variant: "destructive" });
    setUploading(true);
    try {
      const ext = file.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "png";
      const path = `logo-${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from("branding").upload(path, file, { cacheControl: "3600", contentType: file.type });
      if (error) throw error;
      const { data } = supabase.storage.from("branding").getPublicUrl(path);
      await save({ logoUrl: data.publicUrl });
      toast({ title: "Logo updated" });
    } catch (e) {
      toast({ title: "Upload failed", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally { setUploading(false); if (fileRef.current) fileRef.current.value = ""; }
  }

  const ro = !isAdmin;
  const text = (k: keyof Organisation, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div><Label>{label}</Label><Input disabled={ro} value={String(draft[k] ?? "")} onChange={(e) => set(k, e.target.value as never)} {...props} /></div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Settings</h1>
          <p className="text-sm text-muted-foreground">{ro ? "Only administrators can change settings." : "Make CareHub yours: your name, logo and colours appear in the web app and the staff mobile app."}</p>
        </div>
        {!ro && <Button disabled={!dirty || saving} onClick={persist}>{saving ? "Saving..." : "Save changes"}</Button>}
      </div>

      <Tabs value={tab} onValueChange={(v) => router.replace(`${pathname}?tab=${v}`, { scroll: false })}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="organisation">Organisation</TabsTrigger>
          <TabsTrigger value="scheduling">Shifts and location</TabsTrigger>
          <TabsTrigger value="clients">Clients</TabsTrigger>
          <TabsTrigger value="people">Teams and categories</TabsTrigger>
          <TabsTrigger value="invoicing">Invoicing and Xero</TabsTrigger>
          <TabsTrigger value="payroll">Payroll</TabsTrigger>
          <TabsTrigger value="roles">Roles & permissions</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          <TabsTrigger value="terms">Policies & terms</TabsTrigger>
        </TabsList>

        <TabsContent value="organisation">
          <Card>
            <CardHeader><CardTitle>Your organisation</CardTitle><CardDescription>Shown on invoices and in the apps.</CardDescription></CardHeader>
            <CardContent className="space-y-5">
              <div className="flex items-center gap-4">
                <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-lg border bg-muted">
                  {draft.logoUrl ? <img src={draft.logoUrl} alt="Logo" className="h-full w-full object-contain" /> : <ImageIcon className="h-8 w-8 text-muted-foreground" />}
                </div>
                <div>
                  <input ref={fileRef} type="file" accept={LOGO_TYPES.join(",")} hidden onChange={(e) => e.target.files?.[0] && void uploadLogo(e.target.files[0])} />
                  <Button variant="outline" disabled={ro || uploading} onClick={() => fileRef.current?.click()}><Upload className="mr-1 h-4 w-4" />{uploading ? "Uploading..." : "Upload logo"}</Button>
                  <p className="mt-1 text-xs text-muted-foreground">PNG, JPG, WebP or SVG, up to 2 MB. Square or wide logos both work.</p>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {text("name", "Organisation name")}
                {text("legalName", "Legal name")}
                {text("abn", "ABN")}
                {text("email", "Contact email", { type: "email" })}
                {text("phone", "Phone")}
                {text("website", "Website")}
                <div className="sm:col-span-2">{text("address", "Address")}</div>
                <div>
                  <Label>Main colour</Label>
                  <div className="flex gap-2"><Input type="color" className="w-14 p-1" disabled={ro} value={draft.brandColor} onChange={(e) => set("brandColor", e.target.value)} /><Input disabled={ro} value={draft.brandColor} onChange={(e) => set("brandColor", e.target.value)} /></div>
                </div>
                <div>
                  <Label>Accent colour</Label>
                  <div className="flex gap-2"><Input type="color" className="w-14 p-1" disabled={ro} value={draft.accentColor} onChange={(e) => set("accentColor", e.target.value)} /><Input disabled={ro} value={draft.accentColor} onChange={(e) => set("accentColor", e.target.value)} /></div>
                </div>
                <div>
                  <Label>Timezone</Label>
                  <select disabled={ro} className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={draft.timezone} onChange={(e) => set("timezone", e.target.value)}>
                    {TIMEZONES.map((z) => <option key={z}>{z}</option>)}
                  </select>
                  <p className="mt-1 text-xs text-muted-foreground">Evening, night and weekend rates are worked out in this timezone.</p>
                </div>
                {text("state", "State (for public holidays)", { maxLength: 3 })}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="scheduling">
          <Card>
            <CardHeader><CardTitle>Starting and ending shifts</CardTitle><CardDescription>Applies to every shift unless a shift overrides it when you create it.</CardDescription></CardHeader>
            <CardContent className="space-y-4">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox disabled={ro} checked={draft.defaultGeofenceRequired} onCheckedChange={(v) => set("defaultGeofenceRequired", !!v)} />
                <span><b>Workers must be at the client's address to start a shift.</b><br /><span className="text-muted-foreground">Uses the phone's location. Clients need address coordinates saved.</span></span>
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <div><Label>Allowed distance (metres)</Label><Input type="number" min={20} disabled={ro} value={draft.defaultGeofenceRadiusM} onChange={(e) => set("defaultGeofenceRadiusM", Number(e.target.value) || 150)} /></div>
                <div><Label>Can start this many minutes early</Label><Input type="number" min={0} disabled={ro} value={draft.clockInEarlyMinutes} onChange={(e) => set("clockInEarlyMinutes", Math.max(0, Number(e.target.value) || 0))} /></div>
              </div>
              <label className="flex items-center gap-2 text-sm"><Checkbox disabled={ro} checked={draft.enforceGeofenceOnEnd} onCheckedChange={(v) => set("enforceGeofenceOnEnd", !!v)} />Also check location when ending a shift</label>
              <label className="flex items-center gap-2 text-sm"><Checkbox disabled={ro} checked={draft.requireNoteOnEnd} onCheckedChange={(v) => set("requireNoteOnEnd", !!v)} />Require a shift note for every client before a shift can be ended</label>
              <label className="flex items-start gap-2 border-t pt-4 text-sm">
                <Checkbox disabled={ro} checked={draft.clockInNeedToKnow} onCheckedChange={(v) => set("clockInNeedToKnow", !!v)} />
                <span><b>Show need-to-know information when staff start a shift.</b><br /><span className="text-muted-foreground">Allergies, need-to-know and general information open in the app for each client, and staff confirm they have read it. The time is kept on the shift.</span></span>
              </label>
              <label className="flex items-start gap-2 rounded-lg border border-violet-200 bg-violet-50/50 p-3 text-sm dark:border-violet-900 dark:bg-violet-950/20">
                <Checkbox disabled={ro} checked={draft.autoClockSleepover} onCheckedChange={(v) => set("autoClockSleepover", !!v)} className="mt-0.5" />
                <span><b>Sleepover auto clock-over</b><br /><span className="text-muted-foreground">
                  Roster a sleepover as connected shifts for the same client and staff member (evening, sleepover, and optionally the morning after).
                  Staff clock in once at the start; CareHub clocks them out of one shift and into the next at the rostered changeover, so nobody is woken to tap their phone.
                  A two-shift sleepover finishes at its rostered end if they forget to clock out; a morning shift always needs a manual clock-out.
                  Times staff record themselves always win, and anyone finished automatically with notes or tasks outstanding gets a reminder.
                </span></span>
              </label>
            </CardContent>
          </Card>
          <Card className="mt-4">
            <CardHeader><CardTitle>Calendar</CardTitle><CardDescription>How shifts are picked and shown when rostering.</CardDescription></CardHeader>
            <CardContent className="space-y-4">
              <div className="max-w-xs">
                <Label htmlFor="minute-interval">Time steps when picking shift times</Label>
                <select
                  id="minute-interval"
                  disabled={ro}
                  value={draft.minuteInterval}
                  onChange={(e) => set("minuteInterval", Number(e.target.value) as 1 | 5 | 15)}
                  className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value={15}>Every 15 minutes</option>
                  <option value={5}>Every 5 minutes</option>
                  <option value={1}>Every minute</option>
                </select>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox disabled={ro} checked={draft.showTypeTags} onCheckedChange={(v) => set("showTypeTags", !!v)} />
                <span><b>Show shift type colour tags on the calendar.</b><br /><span className="text-muted-foreground">Turn off for a calmer calendar. Types still show inside each shift.</span></span>
              </label>
            </CardContent>
          </Card>
          <Card className="mt-4">
            <CardHeader><CardTitle>Matching and open shifts</CardTitle><CardDescription>What each client needs is set on their Matching tab.</CardDescription></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="match-default">Who can take an open shift</Label>
                <select id="match-default" disabled={ro} value={draft.matchDefault} onChange={(e) => set("matchDefault", e.target.value as typeof draft.matchDefault)} className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {MATCH_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
                <p className="mt-1 text-xs text-muted-foreground">The starting choice. It can be changed on each shift.</p>
              </div>
              <div>
                <Label htmlFor="match-editors">Who sets up needs and qualifications</Label>
                <select id="match-editors" disabled={ro} value={draft.matchEditors} onChange={(e) => set("matchEditors", e.target.value as typeof draft.matchEditors)} className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <option value="admin">Administrators only</option>
                  <option value="office">All office staff</option>
                </select>
              </div>
            </CardContent>
          </Card>
          <DraftRosteringCard readOnly={ro} />
          <Card className="mt-4" id="double-bookings">
            <CardHeader>
              <CardTitle>Double bookings and office shifts</CardTitle>
              <CardDescription>Some work runs side by side, like answering the on-call phone during a shift. Choose whether the roster allows it, and whether you roster internal office work.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox disabled={ro} checked={draft.allowStaffOverlap} onCheckedChange={(v) => set("allowStaffOverlap", !!v)} />
                <span><b>Allow staff on shifts that overlap.</b><br /><span className="text-muted-foreground">Off: a person can't be booked twice at once. On: it saves, and the roster marks every double booking so nothing slips through. Either way, bulk edits ask before double-booking anyone.</span></span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox disabled={ro} checked={draft.officeShifts} onCheckedChange={(v) => set("officeShifts", !!v)} />
                <span><b>Roster office shifts.</b><br /><span className="text-muted-foreground">Training, admin and meetings with no client. Never billed, paid like any shift, and staff are clocked in and out automatically at the rostered times. They can never overlap client work.</span></span>
              </label>
            </CardContent>
          </Card>
          <Card className="mt-4" id="hand-backs">
            <CardHeader>
              <CardTitle>Handing back shifts</CardTitle>
              <CardDescription>Let staff give up a shift in the app when they can no longer do it, with a reason. You&apos;re told straight away. You can lock single shifts that must not be dropped.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox disabled={ro} checked={draft.handbackEnabled} onCheckedChange={(v) => set("handbackEnabled", !!v)} />
                <span><b>Staff can hand back shifts in the app.</b><br /><span className="text-muted-foreground">Shifts asking staff to confirm can always be declined while they wait for a reply.</span></span>
              </label>
              <div className={draft.handbackEnabled ? "space-y-4" : "pointer-events-none space-y-4 opacity-50"}>
                <div className="max-w-xs">
                  <Label htmlFor="handback-hours">Latest hand-back, hours before the start</Label>
                  <Input id="handback-hours" type="number" min={0} max={720} disabled={ro || !draft.handbackEnabled} value={draft.handbackHours}
                    onChange={(e) => set("handbackHours", Math.max(0, Math.min(720, Math.round(Number(e.target.value) || 0))))} />
                  <p className="mt-1 text-xs text-muted-foreground">{draft.handbackHours >= 24 ? `${Math.floor(draft.handbackHours / 24)} day${draft.handbackHours >= 48 ? "s" : ""}${draft.handbackHours % 24 ? ` ${draft.handbackHours % 24} h` : ""}` : `${draft.handbackHours} hours`}. Closer than that, staff are asked to call you.</p>
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox disabled={ro || !draft.handbackEnabled} checked={draft.handbackToBoard} onCheckedChange={(v) => set("handbackToBoard", !!v)} />
                  <span><b>Put handed-back shifts straight on the job board.</b><br /><span className="text-muted-foreground">Anyone free can take it in the app. The client&apos;s regular staff are messaged first.</span></span>
                </label>
              </div>
            </CardContent>
          </Card>
          <Card className="mt-4" id="staff-requests">
            <CardHeader>
              <CardTitle>Staff shift requests</CardTitle>
              <CardDescription>
                Let support workers ask for shifts from the app. Requests arrive in Scheduling, under Shift requests, with what changed highlighted.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox disabled={ro} checked={draft.staffShiftEdits} onCheckedChange={(v) => set("staffShiftEdits", !!v)} />
                <span><b>Staff can ask to change their own shifts.</b><br /><span className="text-muted-foreground">Times, day, shift type and address, before the shift starts. Shifts with more than one client or staff member are changed by the office.</span></span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox disabled={ro} checked={draft.staffShiftCreate} onCheckedChange={(v) => set("staffShiftCreate", !!v)} />
                <span><b>Staff can ask for new shifts.</b><br /><span className="text-muted-foreground">With clients on their support team, or that they have worked with in the last 90 days.</span></span>
              </label>
              <fieldset disabled={ro || (!draft.staffShiftEdits && !draft.staffShiftCreate)} className="space-y-4 disabled:opacity-60">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="request-mode">When staff send a request</Label>
                    <select id="request-mode" value={draft.staffRequestMode} onChange={(e) => set("staffRequestMode", e.target.value as "review" | "auto")}
                      className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <option value="review">The office approves it first (recommended)</option>
                      <option value="auto">It goes straight on the schedule</option>
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="funding-check">Client funding check</Label>
                    <select id="funding-check" value={draft.fundingCheck} onChange={(e) => set("fundingCheck", e.target.value as "off" | "warn" | "block")}
                      className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <option value="off">Don't check</option>
                      <option value="warn">Warn when a shift goes over</option>
                      <option value="block">Stop shifts that go over</option>
                    </select>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  The funding check compares the shift's price with what is left in the client's active NDIS plan for that support category, counting shifts already booked.
                  Staff see hours left, never dollar amounts. "Stop" also applies when staff start a shift.
                </p>
                <div className="max-w-md">
                  <Label htmlFor="past-days">Hours already worked</Label>
                  <select id="past-days" value={draft.staffPastDays} onChange={(e) => set("staffPastDays", Number(e.target.value))}
                    className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <option value={0}>Staff can't send them (office enters them)</option>
                    {[1, 2, 3, 7, 14, 31].map((n) => <option key={n} value={n}>Up to {n} day{n === 1 ? "" : "s"} back</option>)}
                  </select>
                  <p className="mt-1 text-xs text-muted-foreground">
                    For a shift that was not on the roster, or the real hours of one that was. These always wait for you, even when requests go straight on the schedule, and approving one records the hours as worked.
                  </p>
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox checked={draft.staffChooseService} onCheckedChange={(v) => set("staffChooseService", !!v)} />
                  <span><b>Staff can choose the service a shift is billed under.</b><br /><span className="text-muted-foreground">Otherwise it is picked for them: the service the client has set for that shift type, then the client's default. Set these on each client's Plan and funding tab.</span></span>
                </label>
              </fieldset>
            </CardContent>
          </Card>
          <div className="mt-4">
            <EmailNoticesCard value={draft.emailNotices} onChange={(v) => set("emailNotices", v)} readOnly={ro} />
          </div>
          <div className="mt-4"><ShiftTypesCard canEdit={!ro} /></div>
          <FleetCard readOnly={ro} />
        </TabsContent>

        <TabsContent value="people" className="space-y-4">
          <TeamsCard canEdit={!ro} />
          <Card>
            <CardHeader>
              <CardTitle>Advertised shifts</CardTitle>
              <CardDescription>Send a shift that needs staff to chosen people or whole teams from the shift&apos;s Advertise button. They reply in the app and you hear back straight away.</CardDescription>
            </CardHeader>
            <CardContent>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox disabled={ro} checked={draft.advertAutoAssign} onCheckedChange={(v) => set("advertAutoAssign", !!v)} />
                <span><b>The first person to say yes gets the shift.</b><br /><span className="text-muted-foreground">Otherwise everyone who says yes is listed on the shift and you choose who goes.</span></span>
              </label>
            </CardContent>
          </Card>
          <CategoriesCard clientTypes={draft.clientTypes} jobTitles={draft.jobTitles} readOnly={ro} onChange={(k, v) => set(k, v)} />
        </TabsContent>

        <TabsContent value="clients"><InfoHeadingsCard canEdit={isAdmin} /></TabsContent>

        <TabsContent value="invoicing">
          <XeroCard isAdmin={isAdmin} tz={draft.timezone} />
          <Card className="mb-4" id="ndis-claims">
            <CardHeader>
              <CardTitle>NDIS claims</CardTitle>
              <CardDescription>For participants whose plan is managed by the NDIA, CareHub builds the bulk payment request file you upload in the my NDIS provider portal (Invoices, NDIS claims).</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div><Label htmlFor="ndis-reg">NDIS registration number</Label>
                <Input id="ndis-reg" inputMode="numeric" disabled={ro} placeholder="e.g. 4050012345" value={draft.ndisRegistrationNumber ?? ""}
                  onChange={(e) => set("ndisRegistrationNumber", e.target.value.replace(/D/g, "").slice(0, 12))} />
                <p className="mt-1 text-xs text-muted-foreground">Shown in the provider portal as your Organisation ID. Numbers only.</p></div>
              <p className="self-end text-xs text-muted-foreground">Plan-managed and self-managed participants are invoiced as usual. Set each participant&apos;s plan management on their NDIS plan.</p>
            </CardContent>
          </Card>
          <Card className="mb-4" id="costing">
            <CardHeader>
              <CardTitle>Shift costing</CardTitle>
              <CardDescription>The roster&apos;s Costing view shows what each shift earns against what it costs (pay, super, allowances, travel and an overtime estimate). Set what counts as a thin margin and who sees the dollars.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div><Label htmlFor="low-margin">Low margin below (% of revenue)</Label>
                <Input id="low-margin" type="number" min={-100} max={100} step={1} disabled={ro} value={draft.lowMarginPct} onChange={(e) => set("lowMarginPct", Math.max(-100, Math.min(100, Number(e.target.value) || 0)))} /></div>
              <div><Label htmlFor="loss-margin">Loss below (% of revenue)</Label>
                <Input id="loss-margin" type="number" min={-100} max={100} step={1} disabled={ro} value={draft.lossMarginPct} onChange={(e) => set("lossMarginPct", Math.max(-100, Math.min(100, Number(e.target.value) || 0)))} />
                {draft.lossMarginPct > draft.lowMarginPct && <p className="mt-1 text-xs text-destructive">The loss line must be at or below the low-margin line.</p>}</div>
              {(["manager", "office"] as const).map((role) => (
                <div key={role}><Label htmlFor={`cost-${role}`}>{role === "manager" ? "Managers see" : "Office staff see"}</Label>
                  <select id={`cost-${role}`} disabled={ro} value={draft.costingAccess[role]} className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onChange={(e) => set("costingAccess", { ...draft.costingAccess, [role]: e.target.value as "full" | "indicator" | "none" })}>
                    <option value="full">Dollars: revenue, cost and margin</option>
                    <option value="indicator">Colour only: profitable, low or loss</option>
                    <option value="none">Nothing</option>
                  </select></div>
              ))}
              <p className="text-xs text-muted-foreground sm:col-span-2">Administrators always see the full figures. Staff never see costing.</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Invoices</CardTitle><CardDescription>NDIS supports are usually GST-free, so GST defaults to 0%.</CardDescription></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              {text("invoicePrefix", "Invoice number prefix")}
              <div><Label>Payment terms (days)</Label><Input type="number" min={0} disabled={ro} value={draft.invoiceTermsDays} onChange={(e) => set("invoiceTermsDays", Math.max(0, Number(e.target.value) || 0))} /></div>
              <div><Label>GST rate (%)</Label><Input type="number" min={0} max={100} step="0.5" disabled={ro} value={Math.round(draft.gstRate * 1000) / 10} onChange={(e) => set("gstRate", Math.min(1, Math.max(0, (Number(e.target.value) || 0) / 100)))} /></div>
              {text("currency", "Currency", { maxLength: 3 })}
              {text("xeroAccountCode", "Xero sales account code")}
              {text("xeroTaxType", "Xero tax type")}
              <div className="sm:col-span-2"><Label>Bank details (printed on invoices)</Label><Textarea disabled={ro} value={draft.bankDetails ?? ""} onChange={(e) => set("bankDetails", e.target.value)} /></div>
              <div className="sm:col-span-2"><Label>Invoice footer</Label><Textarea disabled={ro} value={draft.invoiceFooter ?? ""} onChange={(e) => set("invoiceFooter", e.target.value)} /></div>
              <p className="text-xs text-muted-foreground sm:col-span-2">Exporting creates a CSV in Xero's invoice import format. Use the same account code and tax type names as your Xero chart of accounts.</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="payroll">
          <Card>
            <CardHeader><CardTitle>Pay periods</CardTitle></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <div><Label>First day of a pay period</Label><Input type="date" disabled={ro} defaultValue={payroll?.fortnightAnchor} key={payroll?.fortnightAnchor} onBlur={(e) => e.target.value && void savePayroll({ fortnightAnchor: e.target.value }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} /></div>
              <div><Label>Short-notice cancellation billed (%)</Label><Input type="number" min={0} max={100} disabled={ro} defaultValue={payroll?.cancellationBillablePercent} key={`c${payroll?.cancellationBillablePercent}`} onBlur={(e) => void savePayroll({ cancellationBillablePercent: Math.min(100, Math.max(0, Number(e.target.value) || 0)) }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} /></div>
              <p className="self-end text-xs text-muted-foreground">Changes here save when you leave the field.</p>
            </CardContent>
          </Card>
          <Card className="mt-4">
            <CardHeader>
              <CardTitle>Automatic approval</CardTitle>
              <CardDescription>Shifts where everyone clocked in and out within this many minutes of the roster are approved for you, paying the rostered hours. Shifts with a pending request, unapproved awake time or a missing clock are left for a person. 0 turns it off.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <div><Label htmlFor="auto-approve">Approve when within (minutes)</Label><Input id="auto-approve" type="number" min={0} max={60} disabled={ro} defaultValue={payroll?.autoApproveMinutes} key={`aa${payroll?.autoApproveMinutes}`} onBlur={(e) => void savePayroll({ autoApproveMinutes: Math.min(60, Math.max(0, Math.round(Number(e.target.value) || 0))) }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} /></div>
              <p className="self-end text-xs text-muted-foreground sm:col-span-2">{payroll?.autoApproveMinutes ? "On: checked every few minutes once a shift has ended, and marked \"Approved automatically\" in its history." : "Off: every shift is approved by a person."}</p>
            </CardContent>
          </Card>
          <Card className="mt-4">
            <CardHeader>
              <CardTitle>Overtime and travel</CardTitle>
              <CardDescription>Overtime is tagged per person on a shift (Overtime button on the shift) and paid on top of their hours. Own-car trips are paid back per km with the timesheet; company vehicle trips aren't.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <div><Label>Overtime premium (%)</Label><Input type="number" min={0} max={200} step={5} disabled={ro} defaultValue={payroll?.overtimePercent} key={`o${payroll?.overtimePercent}`} onBlur={(e) => void savePayroll({ overtimePercent: Math.min(200, Math.max(0, Number(e.target.value) || 0)) }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} />
                <p className="mt-1 text-xs text-muted-foreground">50 = time and a half, 100 = double time.</p></div>
              <div><Label>Overtime export code</Label><Input maxLength={30} disabled={ro} defaultValue={payroll?.overtimeCode ?? ""} key={`oc${payroll?.overtimeCode}`} placeholder="e.g. OT150" onBlur={(e) => void savePayroll({ overtimeCode: e.target.value.trim() || null }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} />
                <p className="mt-1 text-xs text-muted-foreground">For your payroll system.</p></div>
              <div><Label>Own car, paid back per km ($)</Label><Input type="number" min={0} max={5} step={0.01} disabled={ro} defaultValue={payroll?.kmRate} key={`k${payroll?.kmRate}`} onBlur={(e) => void savePayroll({ kmRate: Math.min(5, Math.max(0, Number(e.target.value) || 0)) }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} />
                <p className="mt-1 text-xs text-muted-foreground">New trips use the new rate; trips already logged keep theirs.</p></div>
            </CardContent>
          </Card>
          <Card className="mt-4" id="costing-estimates">
            <CardHeader>
              <CardTitle>Costing estimates</CardTitle>
              <CardDescription>Used by shift costing to forecast the real cost of a roster before anyone is paid. Pay itself still follows the shift&apos;s Overtime tag.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-4">
              <div><Label htmlFor="super-pct">Super on pay (%)</Label><Input id="super-pct" type="number" min={0} max={30} step={0.5} disabled={ro} defaultValue={payroll?.superPercent} key={`s${payroll?.superPercent}`} onBlur={(e) => void savePayroll({ superPercent: Math.min(30, Math.max(0, Number(e.target.value) || 0)) }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} /></div>
              <label className="flex items-start gap-2 text-sm sm:col-span-3 sm:self-end">
                <Checkbox disabled={ro} checked={payroll?.estimateOvertime ?? true} onCheckedChange={(v) => void savePayroll({ estimateOvertime: !!v }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} />
                <span><b>Estimate overtime.</b><br /><span className="text-muted-foreground">Flags shifts that push someone past a daily or weekly limit and costs the extra hours at time and a half, then double time. The higher of the two counts, never both.</span></span>
              </label>
              <div><Label htmlFor="ot-daily">Daily limit (hours)</Label><Input id="ot-daily" type="number" min={1} max={24} step={0.5} disabled={ro || payroll?.estimateOvertime === false} defaultValue={payroll?.dailyOtHours} key={`d${payroll?.dailyOtHours}`} onBlur={(e) => void savePayroll({ dailyOtHours: Math.min(24, Math.max(1, Number(e.target.value) || 10)) }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} /></div>
              <div><Label htmlFor="ot-weekly">Weekly limit (hours)</Label><Input id="ot-weekly" type="number" min={1} max={168} step={0.5} disabled={ro || payroll?.estimateOvertime === false} defaultValue={payroll?.weeklyOtHours} key={`w${payroll?.weeklyOtHours}`} onBlur={(e) => void savePayroll({ weeklyOtHours: Math.min(168, Math.max(1, Number(e.target.value) || 38)) }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} /></div>
              <div><Label htmlFor="ot-first">At time and a half for (hours)</Label><Input id="ot-first" type="number" min={0} max={24} step={0.5} disabled={ro || payroll?.estimateOvertime === false} defaultValue={payroll?.otFirstHours} key={`f${payroll?.otFirstHours}`} onBlur={(e) => void savePayroll({ otFirstHours: Math.min(24, Math.max(0, Number(e.target.value) || 0)) }).then((err) => toast(err ? { title: "Could not save", description: err.message, variant: "destructive" } : { title: "Saved" }))} /></div>
              <p className="self-end text-xs text-muted-foreground">Then double time. Check these against your award.</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="roles"><RolesPanel /></TabsContent>

        <TabsContent value="security">
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-primary" />Two-factor authentication</CardTitle>
                <CardDescription>An authenticator app on each person's phone adds a second check at sign-in, so a stolen password alone can't open the dashboard.</CardDescription>
              </CardHeader>
              <CardContent>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox disabled={ro} checked={draft.requireMfa} onCheckedChange={(v) => set("requireMfa", !!v)} />
                  <span>
                    <b>Require two-factor authentication for all office users.</b><br />
                    <span className="text-muted-foreground">Admins, managers and office staff without it will be asked to set it up the next time they open the dashboard. Staff on the mobile app are not affected.</span>
                  </span>
                </label>
                {!ro && draft.requireMfa !== org.requireMfa && <p className="mt-2 text-xs text-muted-foreground">Press "Save changes" above to apply.</p>}
              </CardContent>
            </Card>
            <TwoFactorCard />
          </div>
        </TabsContent>

        <TabsContent value="terms"><TermsEditor canEdit={isAdmin} /></TabsContent>
      </Tabs>
    </div>
  );
}

function TwoFactorCard() {
  const { toast } = useToast();
  const [status, setStatus] = useState<"loading" | "off" | "on" | "setup">("loading");
  const [factorId, setFactorId] = useState<string | null>(null);

  const load = async () => {
    const { data } = await supabase.auth.mfa.listFactors();
    const verified = data?.totp.find((f) => f.status === "verified");
    setFactorId(verified?.id ?? null);
    setStatus(verified ? "on" : "off");
  };
  useEffect(() => { void load(); }, []);

  async function remove() {
    if (!factorId || !(await confirmDialog({ title: "Turn off two-factor authentication for your account?", confirmLabel: "Turn off", destructive: true }))) return;
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) return toast({ title: "Could not turn it off", description: error.message, variant: "destructive" });
    toast({ title: "Two-factor authentication is off for your account" });
    await load();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Your account</CardTitle>
        <CardDescription>Two-factor authentication for the account you are signed in with now.</CardDescription>
      </CardHeader>
      <CardContent>
        {status === "loading" && <p className="text-sm text-muted-foreground">Checking...</p>}
        {status === "on" && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm"><span className="font-medium text-emerald-600">On.</span> You'll be asked for a code from your authenticator app each time you sign in.</p>
            <Button variant="outline" size="sm" onClick={remove}>Turn off</Button>
          </div>
        )}
        {status === "off" && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">Not set up yet. You'll need an authenticator app on your phone.</p>
            <Button size="sm" onClick={() => setStatus("setup")}>Set up</Button>
          </div>
        )}
        {status === "setup" && (
          <TotpEnrollPanel
            onDone={() => {
              toast({ title: "Two-factor authentication is on" });
              void load();
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}

function TermsEditor({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const [docs, setDocs] = useState<LegalDocument[]>([]);
  const [editing, setEditing] = useState<LegalDocument | null>(null);
  const [body, setBody] = useState("");

  const load = async () => {
    const { data } = await supabase.from("legal_documents").select("*").order("kind").order("version", { ascending: false });
    const all = (data ?? []).map((r: any) => ({ id: r.id, kind: r.kind, title: r.title, audience: r.audience, version: r.version, body: r.body, active: r.active }) as LegalDocument);
    // Latest version of each (kind, audience) only.
    const latest = new Map<string, LegalDocument>();
    for (const d of all) if (!latest.has(`${d.kind}:${d.audience}`)) latest.set(`${d.kind}:${d.audience}`, d);
    setDocs([...latest.values()]);
  };
  useEffect(() => { void load(); }, []);

  async function publish() {
    if (!editing || !body.trim()) return;
    if (!(await confirmDialog({ title: "Publish a new version?", description: "Everyone it applies to will be asked to accept it again.", confirmLabel: "Publish" }))) return;
    const { error } = await supabase.from("legal_documents").insert({ kind: editing.kind, title: editing.title, audience: editing.audience, version: editing.version + 1, body });
    if (error) return toast({ title: "Could not publish", description: error.message, variant: "destructive" });
    toast({ title: "New version published" });
    setEditing(null);
    await load();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Terms and conditions</CardTitle>
        <CardDescription>
          Staff, office users and clients accept these during onboarding. The starter text is a template only: have your legal adviser review it before you use it with real people.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {docs.map((d) => (
          <div key={d.id} className="flex items-center justify-between rounded-md border p-3 text-sm">
            <div><b>{d.title}</b> <span className="text-muted-foreground">for {d.audience}, version {d.version}</span></div>
            {canEdit && <Button size="sm" variant="outline" onClick={() => { setEditing(d); setBody(d.body); }}>Edit</Button>}
          </div>
        ))}
        {editing && (
          <div className="space-y-2 rounded-md border p-3">
            <Label>{editing.title} (version {editing.version + 1}, Markdown)</Label>
            <Textarea rows={14} value={body} onChange={(e) => setBody(e.target.value)} />
            <div className="flex gap-2"><Button onClick={publish}>Publish new version</Button><Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button></div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
