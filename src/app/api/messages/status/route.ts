import { NextRequest, NextResponse } from "next/server";
import { emailReady, smsReady } from "@/lib/message-providers";
import { getRequestContext } from "@/lib/supabase/server";

/** Whether email and texts have been connected, so the screens can say so before anyone writes a message. */
export async function GET(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || ctx.role === "caregiver") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ email: emailReady(), sms: smsReady() });
}
