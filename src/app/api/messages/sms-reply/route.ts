import { NextRequest, NextResponse } from "next/server";
import { fromTwilio } from "@/lib/message-providers";
import { getSupabaseAdmin } from "@/lib/supabase/server";

/** Twilio calls this when a client replies to a text. Only requests carrying Twilio's signature are accepted. */
export async function POST(request: NextRequest) {
  const params = Object.fromEntries(new URLSearchParams(await request.text()));
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const url = `${request.headers.get("x-forwarded-proto") ?? "https"}://${host}${request.nextUrl.pathname}${request.nextUrl.search}`;
  if (!fromTwilio(url, params, request.headers.get("x-twilio-signature"))) return new NextResponse("Forbidden", { status: 403 });

  const { error } = await getSupabaseAdmin().rpc("receive_client_sms", { p_from: params.From ?? "", p_body: params.Body ?? "", p_sid: params.MessageSid ?? null });
  // An error makes Twilio keep the message in its log as undelivered to us, rather than losing it quietly.
  if (error) return new NextResponse("Could not save", { status: 500 });
  return new NextResponse("<Response/>", { headers: { "content-type": "text/xml" } });
}
