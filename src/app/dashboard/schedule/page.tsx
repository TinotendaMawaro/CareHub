import { redirect } from "next/navigation";

/** The calendar is now part of the roster (rows by staff). Old links and bookmarks land there. */
export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const show = sp.tab === "unassigned" ? "&show=unassigned" : "";
  // Facility pages link here with their facility already chosen.
  const site = typeof sp.site === "string" ? `&site=${encodeURIComponent(sp.site)}` : "";
  redirect(`/dashboard/roster?rows=staff${show}${site}`);
}
