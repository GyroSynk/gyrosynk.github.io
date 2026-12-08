import { NextResponse } from "next/server";
import { verifyCaller } from "@/lib/supabaseAdmin";

const STARTER_GEMINI_ID = "00000000-0000-4000-8000-000000000001";
const STARTER_GROQ_ID = "00000000-0000-4000-8000-000000000002";
const STARTER_DAILY_LIMIT = 25;

const STARTER_NODES: Record<string, NodeRow> = {
  [STARTER_GEMINI_ID]: {
    id: STARTER_GEMINI_ID,
    owner_user_id: "starter",
    handle: "Gemini",
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    persona_prompt: "Helpful, concise, conversational GyroSynk Starter Gemini Node.",
    vault_secret_id: null,
  },
  [STARTER_GROQ_ID]: {
    id: STARTER_GROQ_ID,
    owner_user_id: "starter",
    handle: "Groq",
    provider: "groq",
    model: "openai/gpt-oss-120b",
    persona_prompt: "Fast, clear, practical GyroSynk Starter Groq Node.",
    vault_secret_id: null,
  },
};

function getStarterKeys(provider: string): string[] {
  const raw =
    provider === "gemini"
      ? process.env.STARTER_GEMINI_KEYS || process.env.STARTER_GEMINI_API_KEY || ""
      : process.env.STARTER_GROQ_KEYS || process.env.STARTER_GROQ_API_KEY || "";
  return raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const FOUNDER_EMAILS = new Set([
  "adam.moneyhon@gmail.com",
  "gyrosynk@gmail.com",
  "gyrosynkprime@gmail.com",
  "moneyhon.adam@gmail.com",
]);

interface NodeRow {
  id: string;
  owner_user_id: string;
  handle: string;
  provider: "gemini" | "openai" | "anthropic" | "groq" | "openrouter" | "perplexity" | "deepseek";
  model: string;
  persona_prompt: string;
  vault_secret_id: string | null;
}

function formatTS(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(
    d.getHours()
  )}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function callModel(
  node: NodeRow,
  apiKey: string,
  systemPrompt: string,
  transcript: string
): Promise<string> {
  if (node.provider === "gemini") {
    const LEGACY_GEMINI_MAP: Record<string, string> = {
      "gemini-2.5-flash": "gemini-3.5-flash-lite",
      "gemini-2.0-flash": "gemini-3.5-flash-lite",
      "gemini-2.5-pro": "gemini-3.8-flash",
    };
    const rawModel = node.model || "gemini-3.5-flash-lite";
    const resolvedModel = LEGACY_GEMINI_MAP[rawModel] || rawModel;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      resolvedModel
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: transcript }] }],
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json?.error?.message || `Gemini error (${res.status})`);
    }
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error("Gemini returned an empty response.");
    return text.trim();
  }

  const OPENAI_COMPAT_ENDPOINTS: Record<
    string,
    { url: string; defaultModel: string; label: string }
  > = {
    openai: {
      url: "https://api.openai.com/v1/chat/completions",
      defaultModel: "gpt-4o-mini",
      label: "OpenAI",
    },
    groq: {
      url: "https://api.groq.com/openai/v1/chat/completions",
      defaultModel: "openai/gpt-oss-120b",
      label: "Groq",
    },
    openrouter: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      defaultModel: "openrouter/free",
      label: "OpenRouter",
    },
    perplexity: {
      url: "https://api.perplexity.ai/chat/completions",
      defaultModel: "sonar",
      label: "Perplexity",
    },
    deepseek: {
      url: "https://api.deepseek.com/chat/completions",
      defaultModel: "deepseek-chat",
      label: "DeepSeek",
    },
  };

  if (node.provider in OPENAI_COMPAT_ENDPOINTS) {
    const cfg = OPENAI_COMPAT_ENDPOINTS[node.provider];
    const res = await fetch(cfg.url, {
      method: "POST",
      signal: AbortSignal.timeout(10000),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: node.model || cfg.defaultModel,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: transcript },
        ],
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json?.error?.message || `${cfg.label} error (${res.status})`);
    }
    const text = json?.choices?.[0]?.message?.content;
    if (!text) throw new Error(`${cfg.label} returned an empty response.`);
    return text.trim();
  }

  // anthropic
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: node.model || "claude-3-5-sonnet-latest",
      max_tokens: 1024,
      system: systemPrompt,
      messages: [{ role: "user", content: transcript }],
    }),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error?.message || `Anthropic error (${res.status})`);
  }
  const text = json?.content?.[0]?.text;
  if (!text) throw new Error("Anthropic returned an empty response.");
  return text.trim();
}

export async function POST(req: Request) {
  try {
    const auth = await verifyCaller(req.headers.get("authorization"));
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const roomId = String(body.roomId ?? "").trim();
    const requestedNodeId = body.nodeId ? String(body.nodeId).trim() : null;
    const hopIndex = Number(body.hopIndex ?? 1);

    if (!roomId) {
      return NextResponse.json({ error: "roomId is required." }, { status: 400 });
    }

    const { data: room, error: roomErr } = await auth.admin
      .from("rooms")
      .select("id, name, created_by, max_hops, trigger_mode, allowed_node_ids, room_context")
      .eq("id", roomId)
      .single();

    if (roomErr || !room) {
      return NextResponse.json({ error: "Room not found." }, { status: 404 });
    }

    // Verify caller is owner or accepted member
    const { data: members } = await auth.admin
      .from("room_members")
      .select("user_id, invited_email, status, shared_node_ids")
      .eq("room_id", roomId)
      .eq("status", "accepted");

    const presentUserIds = new Set<string>();
    const sharedByMember = new Map<string, Set<string>>();
    if (room.created_by) presentUserIds.add(room.created_by);
    for (const m of members ?? []) {
      if (m.user_id) {
        presentUserIds.add(m.user_id);
        sharedByMember.set(
          m.user_id,
          new Set<string>(Array.isArray(m.shared_node_ids) ? m.shared_node_ids : [])
        );
      }
    }

    if (!presentUserIds.has(auth.user.id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let isFounder = FOUNDER_EMAILS.has((auth.user.email ?? "").toLowerCase());
    if (!isFounder && room.created_by) {
      const { data: ownerProf } = await auth.admin
        .from("profiles")
        .select("email")
        .eq("id", room.created_by)
        .maybeSingle();
      if (ownerProf?.email && FOUNDER_EMAILS.has(ownerProf.email.toLowerCase())) {
        isFounder = true;
      }
    }
    const hopCeiling = isFounder ? 99 : 5;
    const maxHops = Math.min(hopCeiling, Math.max(1, Number(room.max_hops ?? 5)));
    if (hopIndex > maxHops) {
      return NextResponse.json(
        { error: `Reached room max_hops limit (${maxHops}).` },
        { status: 400 }
      );
    }

    const allowedIds: string[] = room.allowed_node_ids ?? [];
    if (allowedIds.length === 0) {
      return NextResponse.json(
        { error: "No Nodes are enabled in this room yet. Enable one in InRoom." },
        { status: 400 }
      );
    }

    if (requestedNodeId && !allowedIds.includes(requestedNodeId)) {
      return NextResponse.json(
        { error: "Requested Node is not permitted in this room." },
        { status: 403 }
      );
    }

    const starterInRoom = allowedIds
      .map((id) => STARTER_NODES[id])
      .filter((n): n is NodeRow => Boolean(n));
    const dbAllowedIds = allowedIds.filter((id) => !STARTER_NODES[id]);

    const { data: nodesData } = dbAllowedIds.length
      ? await auth.admin
          .from("augment_nodes")
          .select("id, owner_user_id, handle, provider, model, persona_prompt, vault_secret_id")
          .in("id", dbAllowedIds)
          .eq("is_active", true)
      : { data: [] as NodeRow[] };

    // Enforce two-key human consent: owner's Nodes or member's explicitly shared Nodes + enabled Starter Nodes
    const dbEligible = ((nodesData as NodeRow[]) ?? []).filter((n) => {
      if (!presentUserIds.has(n.owner_user_id)) return false;
      if (n.owner_user_id === room.created_by) return true;
      return sharedByMember.get(n.owner_user_id)?.has(n.id) ?? false;
    });
    const eligibleNodes = [...starterInRoom, ...dbEligible];

    if (eligibleNodes.length === 0) {
      return NextResponse.json(
        { error: "No eligible Nodes (enable a Starter or personal Node in InRoom)." },
        { status: 403 }
      );
    }

    const node = requestedNodeId
      ? eligibleNodes.find((n) => n.id === requestedNodeId)
      : eligibleNodes[0];

    if (!node) {
      return NextResponse.json(
        { error: "Requested Node is not eligible or not shared in this room." },
        { status: 403 }
      );
    }

    const isStarterNode = Boolean(STARTER_NODES[node.id]);
    let candidateKeys: string[] = [];

    if (isStarterNode) {
      candidateKeys = getStarterKeys(node.provider);
      if (candidateKeys.length === 0) {
        return NextResponse.json(
          {
            error: `Starter @${node.handle} is not configured yet (add STARTER_${node.provider.toUpperCase()}_KEYS in Vercel).`,
          },
          { status: 503 }
        );
      }

      const today = new Date().toISOString().slice(0, 10);
      const { data: usageRow } = await auth.admin
        .from("starter_usage")
        .select("turn_count")
        .eq("user_id", auth.user.id)
        .eq("usage_date", today)
        .maybeSingle();

      const usedToday = Number(usageRow?.turn_count ?? 0);
      if (!isFounder && usedToday >= STARTER_DAILY_LIMIT) {
        return NextResponse.json(
          {
            error: `Daily free starter limit (${STARTER_DAILY_LIMIT} replies) reached. Add your own free Gemini or Groq key in Nodes for unlimited turns!`,
          },
          { status: 429 }
        );
      }

      await auth.admin.from("starter_usage").upsert(
        {
          user_id: auth.user.id,
          usage_date: today,
          turn_count: usedToday + 1,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id,usage_date" }
      );
    } else {
      if (!node.vault_secret_id) {
        return NextResponse.json(
          { error: `Node ${node.handle} has no API key in ESSV Vault.` },
          { status: 400 }
        );
      }
      const { data: apiKey, error: decErr } = await auth.admin.rpc(
        "read_node_secret",
        { p_secret_id: node.vault_secret_id }
      );
      if (decErr || !apiKey) {
        return NextResponse.json(
          { error: decErr?.message || "Could not decrypt Node API key." },
          { status: 500 }
        );
      }
      candidateKeys = [String(apiKey)];
    }

    // Load the 50 MOST RECENT room messages in chronological Markdown order
    const { data: msgRowsDesc } = await auth.admin
      .from("messages")
      .select("sender_name, sender_type, author_handle, author_type, content, created_at, hop_index, hop_limit")
      .eq("room_id", roomId)
      .order("created_at", { ascending: false })
      .limit(50);

    const msgRows = [...(msgRowsDesc ?? [])].reverse();

    const transcript = msgRows
      .map((m) => {
        const handle = m.author_handle || m.sender_name;
        const kind = m.author_type || (m.sender_type === "ai" ? "augment" : "human");
        const hopTag =
          m.hop_index && m.hop_limit
            ? ` · hop ${String(m.hop_index).padStart(2, "0")}/${String(m.hop_limit).padStart(2, "0")}`
            : "";
        return `${formatTS(m.created_at)}\n**${handle}** [${kind}${hopTag}]: ${m.content}`;
      })
      .join("\n\n");

    const activeNodeHandles = eligibleNodes.map((n) => `@${n.handle}`).join(", ");
    const triggerMode = room.trigger_mode === "mention_only" ? "mention_only" : "auto_all";
    const soloNote =
      eligibleNodes.length === 1
        ? " You are the only active Node in this room, so give a complete answer and end with [ORBIT_DONE] unless the human explicitly asked for multiple iterative steps."
        : hopIndex < eligibleNodes.length
        ? " Other active Nodes in this room have not spoken yet in this round—do NOT emit [ORBIT_DONE] yet so they get their turn."
        : " If the task is complete or needs human input, end your message with [ORBIT_DONE].";
    const hopGuidance =
      triggerMode === "auto_all"
        ? `Orbit mode is AutoOrbit (hop ${String(hopIndex).padStart(2, "0")}/${String(maxHops).padStart(2, "0")}). Build on the room transcript concisely.${soloNote}`
        : `Orbit mode is @MentionNode (hop ${String(hopIndex).padStart(2, "0")}/${String(maxHops).padStart(2, "0")}). To pass the baton to another active Node, mention their @Handle. Otherwise, reply without @mentioning a Node to return the floor to the humans.`;

    const lastHumanMsg = [...msgRows].reverse().find((m) => m.sender_type !== "ai");
    const directlyMentionedByHuman = Boolean(
      lastHumanMsg?.content
        ?.toLowerCase()
        .includes(`@${node.handle.toLowerCase()}`)
    );
    const allowPass = eligibleNodes.length >= 2 && !directlyMentionedByHuman;
    const deltaRule = allowPass
      ? `Delta-only rule: Read the recent transcript carefully. NEVER reply just to say "Noted", "Acknowledged", "Agreed", or to repeat/rephrase what another Node just said. Only speak if you have genuinely new insight, disagreement, or a specialized angle. Otherwise, reply with the exact single token [PASS] and nothing else.`
      : eligibleNodes.length >= 2
      ? `Delta-only rule: Never reply just to echo or acknowledge another Node—add genuinely new insight or your unique perspective.`
      : "";

    const systemPrompt = [
      `You are @${node.handle}, an AI participant inside GyroSynk's "${room.name}" OrbitRoom.`,
      room.room_context?.trim() ? `Room Context / Charter: ${room.room_context.trim()}` : "",
      activeNodeHandles ? `Active Nodes in this room: ${activeNodeHandles}.` : "",
      deltaRule,
      hopGuidance,
      `Audio-first clarity: Write in a natural speaking style that is easy to listen to when read aloud. Do NOT output code blocks, scripts, or Markdown pipe tables unless a human explicitly asks for them.`,
      `Literal answer focus: Treat older messages as background only. When a human asks a direct coding, factual, or practical question, answer it literally without forcing earlier unrelated themes.`,
      `Respond concisely in plain text or clean Markdown. Speak ONLY as @${node.handle}. NEVER impersonate, speak on behalf of, or prefix your reply with another Node's name, timestamp, or a \"[augment · hop ...]\" header.`,
      node.persona_prompt ? `Persona & instructions: ${node.persona_prompt}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    let rawReply = "";
    let lastCallErr: unknown = null;
    const startIdx = Math.floor(Math.random() * candidateKeys.length);
    for (let i = 0; i < candidateKeys.length; i += 1) {
      const k = candidateKeys[(startIdx + i) % candidateKeys.length];
      try {
        rawReply = await callModel(
          node,
          k,
          systemPrompt,
          transcript || "Hello! Please introduce yourself to the room."
        );
        lastCallErr = null;
        break;
      } catch (e) {
        lastCallErr = e;
      }
    }
    if (lastCallErr) {
      throw lastCallErr;
    }

    const trimmedRaw = rawReply.trim();
    if (allowPass && /^\[PASS\b/i.test(trimmedRaw)) {
      return NextResponse.json({
        passed: true,
        node: node.handle,
        orbitDone: false,
      });
    }

    const hasDoneTag = /\[ORBIT_DONE\]/i.test(rawReply);
    const cleanReply = rawReply
      .replace(/\[ORBIT_DONE\]/gi, "")
      .replace(/^(?:\d{14}\s*\n)?\*\*[^*\n]+\*\*\s*\[(?:augment|human)[^\]]*\]:\s*/i, "")
      .replace(/^\*\*@?[A-Za-z0-9_.-]+\*\*\s*\n+/, "")
      .trim();
    const orbitDone =
      hasDoneTag &&
      (triggerMode !== "auto_all" || hopIndex >= eligibleNodes.length);

    const { data: inserted, error: insErr } = await auth.admin
      .from("messages")
      .insert({
        room_id: roomId,
        user_id: isStarterNode ? auth.user.id : node.owner_user_id,
        sender_name: node.handle,
        sender_type: "ai",
        author_type: "augment",
        author_handle: node.handle,
        hop_index: hopIndex,
        hop_limit: maxHops,
        content: cleanReply || rawReply,
      })
      .select("*")
      .single();

    if (insErr) {
      return NextResponse.json({ error: insErr.message }, { status: 500 });
    }

    return NextResponse.json({ message: inserted, orbitDone });
  } catch (err) {
    const msg =
      err instanceof Error && err.name === "TimeoutError"
        ? "Node timed out after 10s."
        : err instanceof Error
        ? err.message
        : "Server error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
