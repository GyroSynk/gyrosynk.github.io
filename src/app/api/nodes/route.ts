import { NextResponse } from "next/server";
import { verifyCaller } from "@/lib/supabaseAdmin";

const FOUNDER_EMAILS = new Set([
  "adam.moneyhon@gmail.com",
  "gyrosynk@gmail.com",
  "gyrosynkprime@gmail.com",
  "moneyhon.adam@gmail.com",
]);

const ALLOWED_PROVIDERS = [
  "gemini",
  "groq",
  "openrouter",
  "openai",
  "anthropic",
  "perplexity",
  "deepseek",
];

const DEFAULT_MODELS: Record<string, string> = {
  gemini: "gemini-3.5-flash-lite",
  groq: "openai/gpt-oss-120b",
  openrouter: "openrouter/free",
  openai: "gpt-4o-mini",
  anthropic: "claude-3-5-sonnet-latest",
  perplexity: "sonar",
  deepseek: "deepseek-chat",
};

function maskKey(raw: string): string {
  const clean = raw.trim();
  if (clean.length <= 4) return "••••";
  return `...${clean.slice(-4)}`;
}

async function validateProviderKey(
  provider: string,
  apiKey: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const k = apiKey.trim();
  if (k.length < 20 || /\s/.test(k)) {
    return {
      ok: false,
      error: "This doesn't look like a valid API key. Paste the full key with no spaces.",
    };
  }
  const hasKnownPrefix =
    k.startsWith("AIza") ||
    k.startsWith("gsk_") ||
    k.startsWith("sk-or-") ||
    k.startsWith("sk-ant-") ||
    k.startsWith("pplx-") ||
    k.startsWith("sk-");
  if (!hasKnownPrefix) {
    return {
      ok: false,
      error: "Unrecognized API key format. Double-check that you copied a valid provider key.",
    };
  }

  try {
    let res: Response | null = null;
    if (provider === "gemini") {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(k)}`,
        { signal: AbortSignal.timeout(5000) }
      );
    } else if (provider === "groq") {
      res = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${k}` },
        signal: AbortSignal.timeout(5000),
      });
    } else if (provider === "openrouter") {
      res = await fetch("https://openrouter.ai/api/v1/auth/key", {
        headers: { Authorization: `Bearer ${k}` },
        signal: AbortSignal.timeout(5000),
      });
    } else if (provider === "openai") {
      res = await fetch("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${k}` },
        signal: AbortSignal.timeout(5000),
      });
    } else if (provider === "anthropic") {
      res = await fetch("https://api.anthropic.com/v1/models", {
        headers: { "x-api-key": k, "anthropic-version": "2023-06-01" },
        signal: AbortSignal.timeout(5000),
      });
    } else if (provider === "deepseek") {
      res = await fetch("https://api.deepseek.com/models", {
        headers: { Authorization: `Bearer ${k}` },
        signal: AbortSignal.timeout(5000),
      });
    }
    if (res && (res.status === 400 || res.status === 401 || res.status === 403)) {
      return {
        ok: false,
        error: "Provider rejected this API key. Make sure you copied the full active key.",
      };
    }
  } catch {
    // Allow save on transient network timeout after format/prefix check passes
  }
  return { ok: true };
}

export async function GET(req: Request) {
  try {
    const auth = await verifyCaller(req.headers.get("authorization"));
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { data, error } = await auth.admin
      .from("augment_nodes")
      .select("id, owner_user_id, handle, provider, model, persona_prompt, key_hint, is_active, created_at")
      .eq("owner_user_id", auth.user.id)
      .order("created_at", { ascending: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ nodes: data ?? [] });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const auth = await verifyCaller(req.headers.get("authorization"));
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const handle = String(body.handle ?? "").trim();
    const provider = String(body.provider ?? "gemini").trim().toLowerCase();
    const model = String(body.model ?? "").trim() || DEFAULT_MODELS[provider] || "gemini-3.5-flash-lite";
    const personaPrompt = String(body.persona_prompt ?? "").trim();
    const apiKey = String(body.api_key ?? "").trim();

    if (!handle || !apiKey) {
      return NextResponse.json(
        { error: "Agent handle and API key are required." },
        { status: 400 }
      );
    }

    if (!ALLOWED_PROVIDERS.includes(provider)) {
      return NextResponse.json({ error: "Unsupported provider." }, { status: 400 });
    }

    const keyCheck = await validateProviderKey(provider, apiKey);
    if (!keyCheck.ok) {
      return NextResponse.json({ error: keyCheck.error }, { status: 400 });
    }

    const isFounder = FOUNDER_EMAILS.has((auth.user.email ?? "").toLowerCase());
    if (!isFounder) {
      const { count } = await auth.admin
        .from("augment_nodes")
        .select("id", { count: "exact", head: true })
        .eq("owner_user_id", auth.user.id);
      if ((count ?? 0) >= 3) {
        return NextResponse.json(
          {
            error:
              "Free accounts can save up to 3 personal Nodes. Remove an existing Node to add a new one.",
          },
          { status: 400 }
        );
      }
    }

    const secretName = `gyrosynk_node_${auth.user.id}_${Date.now()}`;
    const { data: secretId, error: vaultErr } = await auth.admin.rpc(
      "store_node_secret",
      {
        p_secret_name: secretName,
        p_secret_value: apiKey,
        p_existing_id: null,
      }
    );

    if (vaultErr || !secretId) {
      return NextResponse.json(
        { error: vaultErr?.message ?? "Failed to store key in ESSV Vault." },
        { status: 500 }
      );
    }

    const { data: node, error: insErr } = await auth.admin
      .from("augment_nodes")
      .insert({
        owner_user_id: auth.user.id,
        handle,
        provider,
        model,
        persona_prompt: personaPrompt,
        vault_secret_id: secretId,
        key_hint: maskKey(apiKey),
        is_active: true,
      })
      .select("id, owner_user_id, handle, provider, model, persona_prompt, key_hint, is_active, created_at")
      .single();

    if (insErr) {
      await auth.admin.rpc("delete_node_secret", { p_secret_id: secretId });
      return NextResponse.json(
        {
          error:
            insErr.code === "23505"
              ? `You already have a Node named "${handle}".`
              : insErr.message,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({ node });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const auth = await verifyCaller(req.headers.get("authorization"));
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const id = String(body.id ?? "").trim();
    if (!id) {
      return NextResponse.json({ error: "Node id required." }, { status: 400 });
    }

    const { data: existing, error: fetchErr } = await auth.admin
      .from("augment_nodes")
      .select("*")
      .eq("id", id)
      .eq("owner_user_id", auth.user.id)
      .single();

    if (fetchErr || !existing) {
      return NextResponse.json({ error: "Node not found." }, { status: 404 });
    }

    const updates: Record<string, unknown> = {};
    if (typeof body.handle === "string" && body.handle.trim()) {
      updates.handle = body.handle.trim();
    }
    if (typeof body.provider === "string" && ALLOWED_PROVIDERS.includes(body.provider)) {
      updates.provider = body.provider;
    }
    if (typeof body.model === "string" && body.model.trim()) {
      updates.model = body.model.trim();
    }
    if (typeof body.persona_prompt === "string") {
      updates.persona_prompt = body.persona_prompt.trim();
    }

    const newKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
    if (newKey) {
      const targetProvider = String(updates.provider ?? existing.provider ?? "gemini");
      const keyCheck = await validateProviderKey(targetProvider, newKey);
      if (!keyCheck.ok) {
        return NextResponse.json({ error: keyCheck.error }, { status: 400 });
      }
      const secretName = `gyrosynk_node_${auth.user.id}_${existing.id}`;
      const { data: secretId, error: vaultErr } = await auth.admin.rpc(
        "store_node_secret",
        {
          p_secret_name: secretName,
          p_secret_value: newKey,
          p_existing_id: existing.vault_secret_id ?? null,
        }
      );
      if (vaultErr) {
        return NextResponse.json({ error: vaultErr.message }, { status: 500 });
      }
      updates.vault_secret_id = secretId;
      updates.key_hint = maskKey(newKey);
    }

    const { data: updated, error: updErr } = await auth.admin
      .from("augment_nodes")
      .update(updates)
      .eq("id", id)
      .eq("owner_user_id", auth.user.id)
      .select("id, owner_user_id, handle, provider, model, persona_prompt, key_hint, is_active, created_at")
      .single();

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 400 });
    }

    return NextResponse.json({ node: updated });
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

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id") ?? "";
    if (!id) {
      return NextResponse.json({ error: "Node id required." }, { status: 400 });
    }

    const { data: existing } = await auth.admin
      .from("augment_nodes")
      .select("id, vault_secret_id")
      .eq("id", id)
      .eq("owner_user_id", auth.user.id)
      .single();

    if (!existing) {
      return NextResponse.json({ error: "Node not found." }, { status: 404 });
    }

    await auth.admin
      .from("augment_nodes")
      .delete()
      .eq("id", id)
      .eq("owner_user_id", auth.user.id);

    if (existing.vault_secret_id) {
      await auth.admin.rpc("delete_node_secret", {
        p_secret_id: existing.vault_secret_id,
      });
    }

    return NextResponse.json({ deleted: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}
