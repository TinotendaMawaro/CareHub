/** Whole years from a YYYY-MM-DD birth date to `today`; null when the date is missing or invalid. */
export function ageFrom(dateOfBirth: string | null | undefined, today: Date = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth ?? "");
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)) age--;
  return age >= 0 && age < 130 ? age : null;
}

export type AgeGroup = "adult" | "child" | "unknown";

/** Adult from the 18th birthday; "unknown" without a usable date of birth. `today` is YYYY-MM-DD. */
export function ageGroup(dateOfBirth: string | null | undefined, today: string): AgeGroup {
  const age = ageFrom(dateOfBirth, new Date(`${today}T12:00:00`));
  return age === null ? "unknown" : age >= 18 ? "adult" : "child";
}

/** A child who turns 18 within `months`: their funding, consent and plans usually need to change. */
export function turnsAdultSoon(dateOfBirth: string | null | undefined, today: string, months = 6): boolean {
  if (ageGroup(dateOfBirth, today) !== "child") return false;
  const later = new Date(`${today}T12:00:00`);
  later.setMonth(later.getMonth() + months);
  return (ageFrom(dateOfBirth, later) ?? 0) >= 18;
}
