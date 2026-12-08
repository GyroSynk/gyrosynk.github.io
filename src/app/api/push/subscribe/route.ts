import { NextResponse } from "next/server";
import { verifyCaller } from "@/lib/supabaseAdmin";

export async function POST(req: Request) {
  try {
    const auth = await verifyCaller(req.headers.get("authorization"));
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const endpoint = String(body.endpoint ?? "").trim();
    const p256dh = String(body.keys?.p256dh ?? "").trim();
    const authKey = String(body.keys?.auth ?? "").trim();

    if (!endpoint || !p256dh || !authKey) {
      return NextResponse.json({ error: "Invalid push subscription." }, { status: 400 });
    }

    const { error } = await auth.admin.from("push_subscriptions").upsert(
      {
        user_id: auth.user.id,
        endpoint,
        p256dh,
        auth: authKey,
      },
      { onConflict: "endpoint" }
    );

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const auth = await verifyCaller(req.headers.get("authorization"));
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    await auth.admin
      .from("push_subscriptions")
      .delete()
      .eq("user_id", auth.user.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}
