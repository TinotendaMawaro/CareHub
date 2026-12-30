export type RiskField = { key: string; label: string; low: string; high: string };
export const RISK_GROUPS: { name: string; fields: RiskField[] }[] = [
  { name: "Risk areas", fields: [
    { key: "aggression", label: "Physical aggression towards staff", low: "None known", high: "Frequent or severe" },
    { key: "falls", label: "Falls", low: "Steady", high: "Falls often" },
    { key: "wandering", label: "Wandering", low: "Never", high: "Often, or into danger" },
    { key: "safeguarding", label: "Safeguarding", low: "No concerns", high: "Serious concerns" },
    { key: "medication", label: "Medication", low: "Simple or none", high: "Complex or high risk" },
  ] },
  { name: "Psychological", fields: [
    { key: "mental_health", label: "Mental health", low: "Well", high: "Acutely unwell" },
    { key: "medication_knowledge", label: "Knows when to take medication", low: "Always", high: "Never" },
    { key: "motivation", label: "Motivation", low: "Motivated", high: "Withdrawn" },
    { key: "sleep", label: "Sleep", low: "Sleeps well", high: "Severely disrupted" },
  ] },
  { name: "Daily support", fields: [
    { key: "takes_medicine", label: "Takes their own medicine", low: "Independent", high: "Full support" },
    { key: "eating", label: "Feeds themselves", low: "Independent", high: "Full support" },
    { key: "personal_care", label: "Washes, dresses and uses the toilet", low: "Independent", high: "Full support" },
    { key: "domestic", label: "Housework", low: "Independent", high: "Full support" },
  ] },
  { name: "Health and senses", fields: [
    { key: "swallowing", label: "Swallowing", low: "No difficulty", high: "Severe difficulty" },
    { key: "mobility", label: "Mobility", low: "Independent", high: "Cannot move unaided" },
    { key: "vision", label: "Vision", low: "Good", high: "No useful vision" },
    { key: "hearing", label: "Hearing", low: "Good", high: "No useful hearing" },
    { key: "speech", label: "Speech", low: "Clear", high: "Cannot be understood" },
    { key: "breathing", label: "Breathing", low: "No difficulty", high: "Severe difficulty" },
    { key: "skin", label: "Skin", low: "Healthy", high: "Wounds or pressure injuries" },
  ] },
  { name: "Home", fields: [
    { key: "home_security", label: "Windows and doors", low: "Secure", high: "Unsafe" },
    { key: "smoke", label: "Smoke exposure", low: "None", high: "Heavy" },
  ] },
];
export const RISK_FIELDS = RISK_GROUPS.flatMap((g) => g.fields);
export const RISK_LABEL = new Map([...RISK_FIELDS.map((f) => [f.key, f.label] as const), ["bmi", "Body mass index"] as const]);

export type RiskRow = { field: string; score: number; note: string | null; updated_at: string };
export type Body = { height_cm: number; weight_kg: number; measured_on: string };
export type RiskDoc = { type_id: string | null; expiry_date: string | null; status: string; archived: boolean };
export type Rule = { field: string; type_id: string };
export type Alert = { field: string; label: string; score: number | null; missing: { type_id: string; expired: boolean }[] };

export const bmi = (b: Pick<Body, "height_cm" | "weight_kg">) => Math.round((b.weight_kg / (b.height_cm / 100) ** 2) * 10) / 10;
export const bmiBand = (v: number) => (v < 18.5 ? "Underweight" : v < 25 ? "Healthy weight" : v < 30 ? "Overweight" : v < 40 ? "Obese" : "Severely obese");
const bmiHigh = (b: Body | null) => { if (!b) return false; const raw = b.weight_kg / (b.height_cm / 100) ** 2; return raw < 18.5 || raw >= 40; };

/**
 * Severe risks held up against the documents that should manage them.
 *   now: scored 5 (or BMI well outside range) with none of the documents current
 *   watch: scored 5 with some missing, or 4 with any missing
 *   blank: never scored
 */
export function riskAlerts(rows: RiskRow[], body: Body | null, rules: Rule[], docs: RiskDoc[], today: string): { now: Alert[]; watch: Alert[]; blank: Alert[] } {
  const out = { now: [] as Alert[], watch: [] as Alert[], blank: [] as Alert[] };
  const mine = (type: string) => docs.filter((d) => d.type_id === type && !d.archived && d.status === "approved");
  const check = (field: string, score: number | null, severity: number) => {
    const need = rules.filter((r) => r.field === field);
    const missing = need.filter((r) => !mine(r.type_id).some((d) => !d.expiry_date || d.expiry_date >= today)).map((r) => ({ type_id: r.type_id, expired: mine(r.type_id).length > 0 }));
    if (!missing.length) return;
    out[severity === 5 && missing.length === need.length ? "now" : "watch"].push({ field, label: RISK_LABEL.get(field) ?? field, score, missing });
  };
  for (const f of RISK_FIELDS) {
    const r = rows.find((x) => x.field === f.key);
    if (!r) out.blank.push({ field: f.key, label: f.label, score: null, missing: [] });
    else if (r.score >= 4) check(f.key, r.score, r.score);
  }
  if (!body) out.blank.push({ field: "bmi", label: "Height and weight", score: null, missing: [] });
  else if (bmiHigh(body)) check("bmi", null, 5);
  out.watch.sort((a, b) => (b.score ?? 5) - (a.score ?? 5));
  return out;
}
