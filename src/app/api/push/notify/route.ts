import { NextResponse } from "next/server";
import webpush from "web-push";
import { verifyCaller } from "@/lib/supabaseAdmin";

export async function POST(req: Request) {
  try {
    const pubKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privKey = process.env.VAPID_PRIVATE_KEY;
    if (!pubKey || !privKey) {
      return NextResponse.json({ skipped: true, reason: "VAPID keys not configured." });
    }

    const auth = await verifyCaller(req.headers.get("authorization"));
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const roomId = String(body.roomId ?? "").trim();
    const senderName = String(body.senderName ?? "Member").trim();
    const preview = String(body.preview ?? "New message").trim().slice(0, 120);
    if (!roomId) {
      return NextResponse.json({ error: "roomId required" }, { status: 400 });
    }

    const { data: room } = await auth.admin
      .from("rooms")
      .select("id, name, created_by")
      .eq("id", roomId)
      .single();
    if (!room) {
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    }

    const { data: members } = await auth.admin
      .from("room_members")
      .select("user_id, status")
      .eq("room_id", roomId)
      .eq("status", "accepted");

    const recipientIds = new Set<string>();
    if (room.created_by && room.created_by !== auth.user.id) {
      recipientIds.add(room.created_by);
    }
    for (const m of members ?? []) {
      if (m.user_id && m.user_id !== auth.user.id) {
        recipientIds.add(m.user_id);
      }
    }

    if (recipientIds.size === 0) {
      return NextResponse.json({ sent: 0 });
    }

    const { data: profs } = await auth.admin
      .from("profiles")
      .select("id, notify_messages")
      .in("id", Array.from(recipientIds));

    const allowedIds = (profs ?? [])
      .filter((p) => p.notify_messages !== false)
      .map((p) => p.id);

    if (allowedIds.length === 0) {
      return NextResponse.json({ sent: 0 });
    }

    const { data: subs } = await auth.admin
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .in("user_id", allowedIds);

    if (!subs || subs.length === 0) {
      return NextResponse.json({ sent: 0 });
    }

    webpush.setVapidDetails("mailto:info@gyrosynk.com", pubKey, privKey);
    const payload = JSON.stringify({
      title: `${room.name} · ${senderName}`,
      body: preview,
      url: `/?room=${encodeURIComponent(roomId)}`,
    });

    let sent = 0;
    for (const sub of subs) {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload
        );
        sent += 1;
      } catch (err: unknown) {
        const status = (err as { statusCode?: number })?.statusCode;
        if (status === 404 || status === 410) {
          await auth.admin.from("push_subscriptions").delete().eq("id", sub.id);
        }
      }
    }

    return NextResponse.json({ sent });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}
