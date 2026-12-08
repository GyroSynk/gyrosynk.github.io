"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { User } from "@supabase/supabase-js";
import { getSupabaseClient } from "@/lib/supabase";
import { ChatRoom } from "@/components/ChatRoom";

type NavSection = "dashboard" | "profile" | "nodes" | "orbitroom" | "settings";
type ProviderId =
  | "gemini"
  | "groq"
  | "openrouter"
  | "openai"
  | "anthropic"
  | "perplexity"
  | "deepseek";

interface MyNode {
  id: string;
  handle: string;
  provider: ProviderId;
  model: string;
  persona_prompt: string;
  key_hint: string;
  is_active: boolean;
}

const PROVIDER_META: { id: ProviderId; label: string; badge?: string }[] = [
  { id: "gemini", label: "Gemini", badge: "Free" },
  { id: "groq", label: "Groq", badge: "Free" },
  { id: "openrouter", label: "OpenRouter", badge: "Free" },
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Claude" },
  { id: "perplexity", label: "Perplexity" },
  { id: "deepseek", label: "DeepSeek" },
];

const PROVIDER_MODELS: Record<ProviderId, string[]> = {
  gemini: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-4-hydrogen", "gemini-4-argon", "gemini-4-neon", "gemini-4-carbon"],
  groq: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3-32b"],
  openrouter: ["openrouter/free", "google/gemma-3-27b-it:free", "deepseek/deepseek-r1:free"],
  openai: ["gpt-4o-mini", "gpt-4o", "o3-mini"],
  anthropic: ["claude-3-5-sonnet-latest", "claude-3-5-haiku-latest"],
  perplexity: ["sonar", "sonar-pro", "sonar-reasoning"],
  deepseek: ["deepseek-chat", "deepseek-reasoner"],
};

function detectProviderFromKey(rawKey: string): ProviderId | null {
  const k = rawKey.trim();
  if (!k) return null;
  if (k.startsWith("AIza")) return "gemini";
  if (k.startsWith("gsk_")) return "groq";
  if (k.startsWith("sk-or-")) return "openrouter";
  if (k.startsWith("sk-ant-")) return "anthropic";
  if (k.startsWith("pplx-")) return "perplexity";
  if (k.startsWith("sk-")) return "openai";
  return null;
}

function getApiKeyWarning(rawKey: string): string | null {
  const k = rawKey.trim();
  if (!k) return null;
  if (/\s/.test(k)) return "This doesn't look like an API key (remove spaces).";
  if (k.length < 20) return "This key is too short—paste the full API key from your provider.";
  if (!detectProviderFromKey(k)) {
    return "This doesn't look like a valid API key—check that you copied the full key.";
  }
  return null;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function AppShell({ user }: { user: User }) {
  const initialName =
    (user.user_metadata?.display_name as string | undefined) ||
    user.email?.split("@")[0] ||
    "Member";
  const initialPhone =
    (user.user_metadata?.phone as string | undefined) || "";

  const [deepLinkRoomId, setDeepLinkRoomId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("room");
  });
  const [activeNav, setActiveNav] = useState<NavSection>(() => {
    if (typeof window !== "undefined") {
      const r = new URLSearchParams(window.location.search).get("room");
      if (r) return "orbitroom";
    }
    return "dashboard";
  });

  function navigateTo(next: NavSection) {
    setActiveNav(next);
    if (typeof window !== "undefined") {
      window.history.pushState({ gsNav: next }, "");
    }
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!window.history.state?.gsNav && !window.history.state?.gsRoot) {
      window.history.replaceState({ gsRoot: true, gsNav: "dashboard" }, "");
      window.history.pushState({ gsNav: "dashboard" }, "");
    }
    const onPop = (ev: PopStateEvent) => {
      const st = ev.state;
      if (st?.gsRoot) {
        setActiveNav("dashboard");
        setSidebarOpen(true);
        window.history.pushState({ gsNav: "dashboard", gsMenu: true }, "");
        return;
      }
      if (st?.gsMenu) {
        setSidebarOpen(true);
      } else {
        setSidebarOpen(false);
      }
      if (st?.gsNav) {
        setActiveNav(st.gsNav as NavSection);
      } else if (st?.gsRoom === undefined) {
        setActiveNav("dashboard");
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [displayName, setDisplayName] = useState(initialName);

  // Profile editor state
  const [nameInput, setNameInput] = useState(initialName);
  const [phoneInput, setPhoneInput] = useState(initialPhone);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  // Settings notifications state
  const [notifyMessages, setNotifyMessages] = useState(true);
  const [notifyInvites, setNotifyInvites] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [pushStatus, setPushStatus] = useState<string | null>(null);
  const [enablingPush, setEnablingPush] = useState(false);

  // Nodes (API - BYOKey ESSV) state
  const [myNodes, setMyNodes] = useState<MyNode[]>([]);
  const [loadingNodes, setLoadingNodes] = useState(false);
  const [nodeHandle, setNodeHandle] = useState("");
  const [nodeProvider, setNodeProvider] = useState<ProviderId>("gemini");
  const [detectedProvider, setDetectedProvider] = useState<ProviderId | null>(null);
  const [nodeModel, setNodeModel] = useState(PROVIDER_MODELS.gemini[0]);
  const [nodeApiKey, setNodeApiKey] = useState("");
  const [nodePersona, setNodePersona] = useState("");
  const [savingNode, setSavingNode] = useState(false);
  const [nodeMsg, setNodeMsg] = useState<string | null>(null);
  const [nodeErr, setNodeErr] = useState<string | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [editHandle, setEditHandle] = useState("");
  const [editModel, setEditModel] = useState("");
  const [editPersona, setEditPersona] = useState("");
  const [editApiKey, setEditApiKey] = useState("");

  const loadMyNodes = useCallback(async () => {
    setLoadingNodes(true);
    setNodeErr(null);
    const supabase = getSupabaseClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      setLoadingNodes(false);
      return;
    }

    try {
      const res = await fetch("/api/nodes", {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const json = await res.json();
      if (res.ok) setMyNodes(json.nodes ?? []);
      else setNodeErr(json.error || "Could not load Nodes.");
    } catch {
      setNodeErr("Could not reach /api/nodes.");
    } finally {
      setLoadingNodes(false);
    }
  }, []);

  useEffect(() => {
    const supabase = getSupabaseClient();
    const userEmail = (user.email ?? "").toLowerCase();

    supabase
      .from("profiles")
      .select("display_name, phone, email, notify_messages, notify_invites")
      .eq("id", user.id)
      .single()
      .then(({ data }) => {
        if (data) {
          if (data.display_name) {
            setDisplayName(data.display_name);
            setNameInput(data.display_name);
          }
          if (typeof data.phone === "string") setPhoneInput(data.phone);
          if (typeof data.notify_messages === "boolean")
            setNotifyMessages(data.notify_messages);
          if (typeof data.notify_invites === "boolean")
            setNotifyInvites(data.notify_invites);
          if (!data.email && userEmail) {
            supabase
              .from("profiles")
              .update({ email: userEmail })
              .eq("id", user.id);
          }
        }
      });

    loadMyNodes();
  }, [user.id, user.email, loadMyNodes]);

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    const clean = nameInput.trim();
    const cleanPhone = phoneInput.trim();
    const cleanEmail = (user.email ?? "").toLowerCase();

    if (!clean) {
      setProfileErr("Display name cannot be empty.");
      return;
    }

    setSavingProfile(true);
    setProfileMsg(null);
    setProfileErr(null);

    const supabase = getSupabaseClient();
    const { error: dbErr } = await supabase.from("profiles").upsert({
      id: user.id,
      display_name: clean,
      email: cleanEmail || null,
      phone: cleanPhone || null,
    });

    if (dbErr) {
      setProfileErr(
        dbErr.code === "23505"
          ? `The handle "${clean}" is already taken. Please choose another.`
          : dbErr.message
      );
      setSavingProfile(false);
      return;
    }

    const { error: authErr } = await supabase.auth.updateUser({
      data: { display_name: clean, phone: cleanPhone },
    });

    if (authErr) {
      setProfileErr(authErr.message);
      setSavingProfile(false);
      return;
    }

    setDisplayName(clean);
    setProfileMsg(
      `Profile saved (${clean}${cleanPhone ? ` · ${cleanPhone}` : ""}).`
    );
    setSavingProfile(false);
  }

  async function handleAddNode(e: FormEvent) {
    e.preventDefault();
    setNodeErr(null);
    setNodeMsg(null);
    setSavingNode(true);

    try {
      const supabase = getSupabaseClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();

      const res = await fetch("/api/nodes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token ?? ""}`,
        },
        body: JSON.stringify({
          handle: nodeHandle.trim(),
          provider: nodeProvider,
          model: nodeModel,
          api_key: nodeApiKey.trim(),
          persona_prompt: nodePersona.trim(),
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        setNodeErr(json.error || "Could not save Node.");
      } else {
        setMyNodes((prev) => [...prev, json.node]);
        setNodeHandle("");
        setNodeApiKey("");
    setDetectedProvider(null);
        setNodePersona("");
        setNodeMsg(`Saved ${json.node.handle} securely in ESSV Vault.`);
      }
    } catch {
      setNodeErr("Failed to save Node.");
    } finally {
      setSavingNode(false);
    }
  }

  async function handleSaveEditedNode(nodeId: string) {
    if (!editHandle.trim()) {
      setNodeErr("Handle cannot be empty.");
      return;
    }
    setNodeErr(null);
    setNodeMsg(null);

    const supabase = getSupabaseClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();

    const payload: Record<string, string> = {
      id: nodeId,
      handle: editHandle.trim(),
      model: editModel.trim(),
      persona_prompt: editPersona.trim(),
    };
    if (editApiKey.trim()) {
      payload.api_key = editApiKey.trim();
    }

    const res = await fetch("/api/nodes", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session?.access_token ?? ""}`,
      },
      body: JSON.stringify(payload),
    });

    const json = await res.json();
    if (!res.ok) {
      setNodeErr(json.error || "Could not update Node.");
      return;
    }

    setMyNodes((prev) => prev.map((n) => (n.id === nodeId ? json.node : n)));
    setEditingNodeId(null);
    setEditApiKey("");
    setNodeMsg(`Updated @${json.node.handle}.`);
  }

  async function handleRemoveNode(nodeId: string) {
    setNodeErr(null);
    const supabase = getSupabaseClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();

    const res = await fetch(`/api/nodes?id=${encodeURIComponent(nodeId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
    });

    if (res.ok) {
      setMyNodes((prev) => prev.filter((n) => n.id !== nodeId));
    }
  }

  async function handleSaveNotifications(
    nextMessages: boolean,
    nextInvites: boolean
  ) {
    setNotifyMessages(nextMessages);
    setNotifyInvites(nextInvites);
    setSavingSettings(true);
    setSettingsMsg(null);

    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("profiles")
      .update({ notify_messages: nextMessages, notify_invites: nextInvites })
      .eq("id", user.id);

    setSettingsMsg(error ? error.message : "Notification preferences saved.");
    setSavingSettings(false);
  }

  async function handleEnablePush() {
    setEnablingPush(true);
    setPushStatus(null);
    try {
      if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        setPushStatus("Push notifications are not supported in this browser.");
        return;
      }
      const vapidPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!vapidPub) {
        setPushStatus("Push keys are not configured on the server yet.");
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setPushStatus("Notification permission was not granted.");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPub) as BufferSource,
      });
      const supabase = getSupabaseClient();
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token ?? ""}`,
        },
        body: JSON.stringify(sub.toJSON()),
      });
      if (!res.ok) {
        const j = await res.json();
        setPushStatus(j.error || "Could not save push subscription.");
      } else {
        setPushStatus("Push alerts enabled on this device!");
      }
    } catch (err) {
      setPushStatus(err instanceof Error ? err.message : "Could not enable push alerts.");
    } finally {
      setEnablingPush(false);
    }
  }

  async function handleSignOut() {
    const supabase = getSupabaseClient();
    await supabase.auth.signOut();
  }

  function openMenu() {
    setSidebarOpen(true);
    if (typeof window !== "undefined" && !window.history.state?.gsMenu) {
      window.history.pushState(
        { ...(window.history.state || { gsNav: activeNav }), gsMenu: true },
        ""
      );
    }
  }

  function closeMenu() {
    setSidebarOpen(false);
    if (typeof window !== "undefined" && window.history.state?.gsMenu) {
      const rest = { ...window.history.state };
      delete rest.gsMenu;
      window.history.replaceState(
        Object.keys(rest).length ? rest : { gsNav: activeNav },
        ""
      );
    }
  }

  function selectSection(section: NavSection) {
    setSidebarOpen(false);
    if (section === activeNav) {
      if (typeof window !== "undefined" && window.history.state?.gsMenu) {
        window.history.replaceState({ gsNav: section }, "");
      }
      return;
    }
    navigateTo(section);
  }

  const primaryItems: { id: NavSection; label: string; sub: string }[] = [
    { id: "dashboard", label: "Dashboard", sub: "Home" },
    { id: "profile", label: "Profile", sub: displayName },
    { id: "nodes", label: "Nodes", sub: "API - BYOKey · Augments" },
    { id: "orbitroom", label: "OrbitRoom", sub: "Private rooms" },
  ];

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-slate-950 text-slate-100">
      {sidebarOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          onClick={closeMenu}
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm md:hidden"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-800 bg-slate-900 transition-transform duration-200 md:static md:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-4">
          <button
            type="button"
            onClick={() => selectSection("dashboard")}
            className="flex flex-col items-start text-left"
          >
            <img
              src="/wordmark-transparent.png"
              alt="GyroSynk"
              className="h-7 w-auto object-contain"
            />
            <p className="mt-0.5 text-[11px] text-slate-400">{displayName}</p>
          </button>
          <button
            type="button"
            onClick={closeMenu}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white md:hidden"
          >
            ✕
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {primaryItems.map((item) => {
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectSection(item.id)}
                className={`flex w-full flex-col rounded-xl px-3.5 py-2.5 text-left transition ${
                  active
                    ? "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/40"
                    : "text-slate-300 hover:bg-slate-800/80 hover:text-white"
                }`}
              >
                <span className="text-sm font-medium">{item.label}</span>
                <span className="text-[11px] text-slate-400">{item.sub}</span>
              </button>
            );
          })}
        </nav>

        <div className="space-y-1.5 border-t border-slate-800 p-3">
          <button
            type="button"
            onClick={() => selectSection("settings")}
            className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition ${
              activeNav === "settings"
                ? "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/40"
                : "text-slate-300 hover:bg-slate-800/80 hover:text-white"
            }`}
          >
            <span>Settings</span>
            <span className="text-xs text-slate-500">v0.69.4</span>
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="flex w-full items-center justify-between rounded-xl px-3.5 py-2 text-left text-xs font-medium text-rose-300 transition hover:bg-rose-500/10 hover:text-rose-200"
          >
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="grid grid-cols-3 items-center border-b border-slate-800 bg-slate-900/90 px-4 py-2.5 md:hidden">
          <button
            type="button"
            onClick={openMenu}
            className="justify-self-start rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200"
          >
            ☰ Menu
          </button>
          <button
            type="button"
            aria-label="Open OrbitRoom"
            onClick={() => selectSection("orbitroom")}
            className="flex justify-self-center items-center justify-center rounded-full p-0.5 transition hover:opacity-80"
          >
            <img
              src="/icon-192x192.png"
              alt="GyroSynk"
              className="h-8 w-8 rounded-full object-cover"
            />
          </button>
          <span className="justify-self-end text-xs text-sky-400">
            {displayName}
          </span>
        </header>

        <main className="flex-1 overflow-y-auto">
          {activeNav === "dashboard" && (
            <div className="mx-auto max-w-3xl space-y-6 p-6">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-white">
                  Welcome back, {displayName}
                </h1>
                <p className="mt-1 text-sm text-slate-400">
                  Your GyroSynk workspace is live. Jump into OrbitRoom or manage
                  your Profile and Nodes below.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => selectSection("orbitroom")}
                  className="rounded-2xl border border-sky-500/30 bg-slate-900/90 p-5 text-left transition hover:border-sky-400"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                    Live Room
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-white">
                    OrbitRoom
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Open the real-time collaborative room and Markdown feed.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => selectSection("profile")}
                  className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 text-left transition hover:border-slate-600"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Human Identity
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-white">
                    Profile
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Signed in as {displayName}. Edit your display handle anytime.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => selectSection("nodes")}
                  className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 text-left transition hover:border-slate-600"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-indigo-400">
                    AI HUB
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-white">
                    Nodes
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Manage API, Augments, and BYOKey.
                  </p>
                </button>
              </div>
            </div>
          )}

          {activeNav === "profile" && (
            <div className="mx-auto max-w-lg p-6">
              <h1 className="text-xl font-semibold text-white">Profile</h1>
              <p className="mt-1 text-sm text-slate-400">
                Update your human display handle and contact number used across
                OrbitRoom.
              </p>

              <form
                onSubmit={handleSaveProfile}
                className="mt-6 space-y-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5"
              >
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Account Email
                  </label>
                  <input
                    type="text"
                    value={user.email ?? ""}
                    disabled
                    className="w-full rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-400"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Display Name / Handle
                  </label>
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="Adam"
                    required
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Phone Number
                  </label>
                  <input
                    type="tel"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="(555) 123-4567"
                    autoComplete="tel"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </div>

                {profileErr && (
                  <p className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                    {profileErr}
                  </p>
                )}

                {profileMsg && (
                  <p className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    {profileMsg}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={savingProfile}
                  className="rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
                >
                  {savingProfile ? "Saving..." : "Save Profile"}
                </button>
              </form>
            </div>
          )}

          {activeNav === "nodes" && (
            <div className="mx-auto max-w-3xl space-y-6 p-6">
              <div>
                <h1 className="text-xl font-semibold text-white">Nodes</h1>
                <p className="mt-1 text-sm text-slate-400">
                  Manage API, Augments, and BYOKey.
                </p>
              </div>

              <form
                onSubmit={handleAddNode}
                className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5"
              >
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                    API - BYOKey (ESSV)
                  </p>
                  <h2 className="mt-1 text-base font-semibold text-white">
                    Add Personal Node
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Keys are encrypted server-side in Supabase Vault and only
                    operate in rooms where you are present.
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Node Handle
                    </label>
                    <input
                      type="text"
                      value={nodeHandle}
                      onChange={(e) => setNodeHandle(e.target.value)}
                      placeholder="Prime"
                      required
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      API Key (Auto-detects provider)
                    </label>
                    <input
                      type="password"
                      value={nodeApiKey}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNodeApiKey(val);
                        const det = detectProviderFromKey(val);
                        setDetectedProvider(det);
                        if (det) {
                          setNodeProvider(det);
                          setNodeModel(PROVIDER_MODELS[det][0]);
                        }
                      }}
                      placeholder="Paste any API key..."
                      required
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                    {getApiKeyWarning(nodeApiKey) && (
                      <p className="mt-1.5 inline-block rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-200">
                        {getApiKeyWarning(nodeApiKey)}
                      </p>
                    )}
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-300">
                      Provider
                    </span>
                    {detectedProvider && (
                      <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                        Detected:{" "}
                        {PROVIDER_META.find((p) => p.id === detectedProvider)?.label}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {PROVIDER_META.map((p) => {
                      const active = nodeProvider === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setNodeProvider(p.id);
                            setNodeModel(PROVIDER_MODELS[p.id][0]);
                          }}
                          className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                            active
                              ? "border-sky-400 bg-sky-500/20 text-sky-200"
                              : "border-slate-700 bg-slate-950 text-slate-400 hover:text-white"
                          }`}
                        >
                          {p.label}
                          {p.badge ? ` (${p.badge})` : ""}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Model
                  </label>
                  <select
                    value={nodeModel}
                    onChange={(e) => setNodeModel(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-400 focus:outline-none"
                  >
                    {PROVIDER_MODELS[nodeProvider].map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Persona / Instructions (Optional)
                  </label>
                  <input
                    type="text"
                    value={nodePersona}
                    onChange={(e) => setNodePersona(e.target.value)}
                    placeholder="Helpful strategic collaborator..."
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </div>

                {nodeErr && (
                  <p className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                    {nodeErr}
                  </p>
                )}

                {nodeMsg && (
                  <p className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    {nodeMsg}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={savingNode || Boolean(getApiKeyWarning(nodeApiKey))}
                  className="rounded-xl bg-sky-500 px-5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
                >
                  {savingNode ? "Verifying & Saving..." : "Save Node"}
                </button>
              </form>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <h2 className="text-sm font-semibold text-white">Nodes</h2>
                  <span className="text-xs text-slate-500">
                    Handle · Model · Edit · Remove
                  </span>
                </div>

                {loadingNodes ? (
                  <p className="py-6 text-center text-xs text-slate-400">
                    Loading your Nodes...
                  </p>
                ) : myNodes.length === 0 ? (
                  <div className="py-8 text-center">
                    <p className="text-sm font-medium text-slate-300">
                      No Nodes onboarded yet
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Add a Gemini, OpenAI, or Claude key above to activate your
                      first Node.
                    </p>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2.5">
                    {myNodes.map((n) => (
                      <div
                        key={n.id}
                        className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-3 text-xs"
                      >
                        <div className="space-y-2">
                          <div>
                            <span className="font-semibold text-white">
                              @{n.handle}
                            </span>
                            <span className="ml-2 text-slate-400">
                              {n.provider} · {n.model}
                            </span>
                            <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                              {n.key_hint}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-3 pt-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmRemoveId(null);
                                if (editingNodeId === n.id) {
                                  setEditingNodeId(null);
                                } else {
                                  setEditingNodeId(n.id);
                                  setEditHandle(n.handle);
                                  setEditModel((PROVIDER_MODELS[n.provider] ?? []).includes(n.model) ? n.model : (PROVIDER_MODELS[n.provider]?.[0] ?? n.model));
                                  setEditPersona(n.persona_prompt || "");
                                  setEditApiKey("");
                                }
                              }}
                              className="text-sky-400 hover:text-sky-300"
                            >
                              {editingNodeId === n.id ? "Close" : "Edit"}
                            </button>

                            {confirmRemoveId === n.id ? (
                              <div className="flex items-center gap-2">
                                <span className="text-[11px] text-rose-200">
                                  Remove?
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmRemoveId(null);
                                    handleRemoveNode(n.id);
                                  }}
                                  className="rounded bg-rose-500/25 px-2 py-0.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/40"
                                >
                                  Yes
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveId(null)}
                                  className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:text-white"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveId(n.id)}
                                className="text-rose-300 hover:text-rose-200"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        </div>

                        {editingNodeId === n.id && (
                          <div className="space-y-2.5 border-t border-slate-800/80 pt-3">
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <label className="block space-y-1">
                                <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                  Handle
                                </span>
                                <input
                                  type="text"
                                  value={editHandle}
                                  onChange={(e) => setEditHandle(e.target.value)}
                                  placeholder="Node Handle (e.g. GemP)"
                                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                                />
                              </label>
                              <label className="block space-y-1">
                                <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                  Model
                                </span>
                                <select
                                  value={editModel}
                                  onChange={(e) => setEditModel(e.target.value)}
                                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                                >
                                  {(PROVIDER_MODELS[n.provider] ?? [n.model]).map((m) => (
                                    <option key={m} value={m}>
                                      {m}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>
                            <label className="block space-y-1">
                              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                Persona / Instructions
                              </span>
                              <input
                                type="text"
                                value={editPersona}
                                onChange={(e) => setEditPersona(e.target.value)}
                                placeholder="Optional persona or instructions..."
                                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                              />
                            </label>
                            <label className="block space-y-1">
                              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                Rotate API Key (Optional)
                              </span>
                              <div className="flex gap-2">
                                <input
                                  type="password"
                                  value={editApiKey}
                                  onChange={(e) => setEditApiKey(e.target.value)}
                                  placeholder="Leave blank to keep current key"
                                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditedNode(n.id)}
                                  className="rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                                >
                                  Save
                                </button>
                              </div>
                            </label>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeNav === "orbitroom" && (
            <ChatRoom user={user} displayName={displayName} initialRoomId={deepLinkRoomId} onClearInitialRoom={() => setDeepLinkRoomId(null)} />
          )}

          {activeNav === "settings" && (
            <div className="mx-auto max-w-lg space-y-5 p-6">
              <div>
                <h1 className="text-xl font-semibold text-white">Settings</h1>
                <p className="mt-1 text-sm text-slate-400">
                  Configure your notification preferences and workspace defaults.
                </p>
              </div>

              <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                  Notifications
                </h2>

                <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3">
                  <div>
                    <p className="text-sm font-medium text-white">
                      OrbitRoom Messages
                    </p>
                    <p className="text-xs text-slate-400">
                      Notify when new messages arrive in your rooms.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={notifyMessages}
                    disabled={savingSettings}
                    onChange={(e) =>
                      handleSaveNotifications(e.target.checked, notifyInvites)
                    }
                    className="h-4 w-4 accent-sky-500"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3">
                  <div>
                    <p className="text-sm font-medium text-white">
                      Room Invites
                    </p>
                    <p className="text-xs text-slate-400">
                      Notify when someone invites you to an OrbitRoom.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={notifyInvites}
                    disabled={savingSettings}
                    onChange={(e) =>
                      handleSaveNotifications(notifyMessages, e.target.checked)
                    }
                    className="h-4 w-4 accent-sky-500"
                  />
                </label>

                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-white">
                        Device Web Push Alerts
                      </p>
                      <p className="text-xs text-slate-400">
                        Get lock-screen alerts on this device for missed room messages.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={enablingPush}
                      onClick={handleEnablePush}
                      className="shrink-0 rounded-lg border border-sky-500/50 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      {enablingPush ? "Enabling..." : "Enable Push"}
                    </button>
                  </div>
                  {pushStatus && (
                    <p className="text-xs text-sky-300">{pushStatus}</p>
                  )}
                </div>

                {settingsMsg && (
                  <p className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    {settingsMsg}
                  </p>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
