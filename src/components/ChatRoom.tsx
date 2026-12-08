"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { User } from "@supabase/supabase-js";
import { getSupabaseClient } from "@/lib/supabase";

interface Message {
  id: string;
  room_id: string;
  user_id: string | null;
  sender_name: string;
  sender_type: "human" | "ai";
  author_type?: "human" | "augment";
  author_handle?: string | null;
  hop_index?: number | null;
  hop_limit?: number | null;
  content: string;
  created_at: string;
}

const FOUNDER_EMAILS = new Set([
  "adam.moneyhon@gmail.com",
  "gyrosynk@gmail.com",
  "gyrosynkprime@gmail.com",
  "moneyhon.adam@gmail.com",
]);

interface Room {
  id: string;
  slug: string;
  name: string;
  created_at?: string;
  created_by: string | null;
  allowed_agents: string[];
  allowed_node_ids?: string[];
  node_weights?: Record<string, number> | null;
  max_hops?: number;
  trigger_mode?: "mention_only" | "auto_all" | "manual_pull";
  room_context?: string;
}

interface AugmentNode {
  id: string;
  owner_user_id: string;
  handle: string;
  provider: "gemini" | "openai" | "anthropic" | "groq" | "openrouter" | "perplexity" | "deepseek";
  model: string;
  is_active: boolean;
}

interface RoomMember {
  id: string;
  room_id: string;
  user_id: string | null;
  invited_email: string;
  role: "owner" | "member";
  status: "pending" | "accepted";
  shared_node_ids?: string[];
}

interface ProfileLookup {
  id: string;
  display_name: string;
  email: string | null;
}

interface PendingInvite {
  membershipId: string;
  roomId: string;
  roomName: string;
}

function formatYYYYMMDDHHMMSS(isoDate: string): string {
  const d = new Date(isoDate);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(
    d.getHours()
  )}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

interface RoomActivityMeta {
  lastAt: string;
  unreadCount: number;
  latestSender: string | null;
}

function getNormalizedWeights(
  nodeIds: string[],
  rawWeights?: Record<string, number> | null
): Record<string, number> {
  const out: Record<string, number> = {};
  if (nodeIds.length === 0) return out;
  const rawSum = nodeIds.reduce((acc, id) => {
    const v = Number(rawWeights?.[id] ?? 0);
    return acc + (Number.isFinite(v) && v > 0 ? v : 0);
  }, 0);

  if (rawSum <= 0) {
    const base = Math.floor(100 / nodeIds.length);
    let rem = 100 - base * nodeIds.length;
    for (const id of nodeIds) {
      out[id] = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
    }
    return out;
  }

  let assigned = 0;
  const fracs: Array<{ id: string; frac: number }> = [];
  for (const id of nodeIds) {
    const v = Number(rawWeights?.[id] ?? 0);
    const exact = (Math.max(0, Number.isFinite(v) ? v : 0) / rawSum) * 100;
    const flo = Math.floor(exact);
    out[id] = flo;
    assigned += flo;
    fracs.push({ id, frac: exact - flo });
  }
  fracs.sort((a, b) => b.frac - a.frac);
  let rem = 100 - assigned;
  for (const item of fracs) {
    if (rem <= 0) break;
    out[item.id] += 1;
    rem -= 1;
  }
  return out;
}

function rebalanceNodeWeights(
  nodeIds: string[],
  current: Record<string, number>,
  targetId: string,
  newValue: number
): Record<string, number> {
  const clamped = Math.max(0, Math.min(100, Math.round(newValue)));
  const others = nodeIds.filter((id) => id !== targetId);
  if (others.length === 0) return { [targetId]: 100 };

  const remaining = 100 - clamped;
  const otherSum = others.reduce((acc, id) => acc + Math.max(0, current[id] ?? 0), 0);
  const next: Record<string, number> = { [targetId]: clamped };

  if (otherSum <= 0) {
    const base = Math.floor(remaining / others.length);
    let rem = remaining - base * others.length;
    for (const id of others) {
      next[id] = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
    }
    return next;
  }

  let assigned = 0;
  const fracs: Array<{ id: string; frac: number }> = [];
  for (const id of others) {
    const exact = (Math.max(0, current[id] ?? 0) / otherSum) * remaining;
    const flo = Math.floor(exact);
    next[id] = flo;
    assigned += flo;
    fracs.push({ id, frac: exact - flo });
  }
  fracs.sort((a, b) => b.frac - a.frac);
  let rem = remaining - assigned;
  for (const item of fracs) {
    if (rem <= 0) break;
    next[item.id] += 1;
    rem -= 1;
  }
  return next;
}

function orderNodesByWeight(
  nodes: AugmentNode[],
  weights: Record<string, number>
): AugmentNode[] {
  const positive = nodes.filter((n) => (weights[n.id] ?? 0) > 0);
  const pool = positive.length > 0 ? [...positive] : [...nodes];
  const ordered: AugmentNode[] = [];
  while (pool.length > 0) {
    const total = pool.reduce((acc, n) => acc + Math.max(1, weights[n.id] ?? 1), 0);
    let roll = Math.random() * total;
    let pickIdx = 0;
    for (let i = 0; i < pool.length; i += 1) {
      roll -= Math.max(1, weights[pool[i].id] ?? 1);
      if (roll <= 0) {
        pickIdx = i;
        break;
      }
    }
    ordered.push(pool.splice(pickIdx, 1)[0]);
  }
  return ordered;
}

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " Code block omitted. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function CodeBlockCard({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-2 min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950 text-left">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-3 py-1.5">
        <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
          {lang || "code"}
        </span>
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="rounded border border-slate-700 px-2 py-0.5 text-[10px] font-medium text-sky-300 hover:border-sky-400 hover:text-white"
        >
          {copied ? "Copied!" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MessageContent({ content }: { content: string }) {
  const parts: Array<{ type: "text" | "code"; lang?: string; value: string }> = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRe.exec(content)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: "text", value: content.slice(lastIndex, match.index) });
    }
    parts.push({ type: "code", lang: match[1] || "code", value: match[2].replace(/\n$/, "") });
    lastIndex = fenceRe.lastIndex;
  }
  if (lastIndex < content.length) {
    parts.push({ type: "text", value: content.slice(lastIndex) });
  }

  if (parts.length === 0) {
    return <span className="whitespace-pre-wrap break-words">{content}</span>;
  }

  return (
    <div className="min-w-0 max-w-full space-y-1">
      {parts.map((part, idx) =>
        part.type === "code" ? (
          <CodeBlockCard key={idx} lang={part.lang || "code"} code={part.value} />
        ) : (
          <span key={idx} className="whitespace-pre-wrap break-words">
            {part.value}
          </span>
        )
      )}
    </div>
  );
}

const STARTER_NODES: AugmentNode[] = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    owner_user_id: "starter",
    handle: "Gemini",
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    is_active: true,
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    owner_user_id: "starter",
    handle: "Groq",
    provider: "groq",
    model: "openai/gpt-oss-120b",
    is_active: true,
  },
];

export function ChatRoom({
  user,
  displayName,
  initialRoomId = null,
  onClearInitialRoom,
}: {
  user: User;
  displayName: string;
  initialRoomId?: string | null;
  onClearInitialRoom?: () => void;
}) {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [pendingInvites, setPendingInvites] = useState<PendingInvite[]>([]);
  const [activeRoom, setActiveRoom] = useState<Room | null>(null);
  const [showRoster, setShowRoster] = useState(false);

  const [profilesById, setProfilesById] = useState<Record<string, ProfileLookup>>({});
  const [profilesByEmail, setProfilesByEmail] = useState<Record<string, ProfileLookup>>({});
  const [allNodes, setAllNodes] = useState<AugmentNode[]>([]);

  const [creatingRoom, setCreatingRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState("");

  const [renameInput, setRenameInput] = useState("");
  const [maxHopsInput, setMaxHopsInput] = useState("9");
  const [roomContextInput, setRoomContextInput] = useState("");
  const [roomHumansById, setRoomHumansById] = useState<Record<string, string[]>>({});
  const [inviteEmail, setInviteEmail] = useState("");
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [configMsg, setConfigMsg] = useState<string | null>(null);

  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [runningNode, setRunningNode] = useState<string | null>(null);
  const [activeHop, setActiveHop] = useState<{ current: number; limit: number } | null>(null);
  const [copiedMd, setCopiedMd] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [turnDisabledNodeIds, setTurnDisabledNodeIds] = useState<string[]>([]);
  const [autoRead, setAutoRead] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const autoReadRef = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    autoReadRef.current = autoRead;
    if (!autoRead && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      setSpeakingMsgId(null);
    }
  }, [autoRead]);

  function speakMessage(id: string, rawText: string) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    if (speakingMsgId === id) {
      window.speechSynthesis.cancel();
      setSpeakingMsgId(null);
      return;
    }
    const clean = cleanTextForSpeech(rawText);
    if (!clean) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.onend = () => setSpeakingMsgId((cur) => (cur === id ? null : cur));
    utter.onerror = () => setSpeakingMsgId((cur) => (cur === id ? null : cur));
    setSpeakingMsgId(id);
    window.speechSynthesis.speak(utter);
  }
  const [roomActivityById, setRoomActivityById] = useState<Record<string, RoomActivityMeta>>({});
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const stopRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const userEmail = (user.email ?? "").toLowerCase();

  const loadProfilesAndNodes = useCallback(async () => {
    const supabase = getSupabaseClient();
    const [{ data: profData }, { data: nodeData }] = await Promise.all([
      supabase.from("profiles").select("id, display_name, email"),
      supabase
        .from("augment_nodes")
        .select("id, owner_user_id, handle, provider, model, is_active")
        .eq("is_active", true),
    ]);

    if (profData) {
      const byId: Record<string, ProfileLookup> = {};
      const byEmail: Record<string, ProfileLookup> = {};
      for (const p of profData as ProfileLookup[]) {
        byId[p.id] = p;
        if (p.email) byEmail[p.email.toLowerCase()] = p;
      }
      setProfilesById(byId);
      setProfilesByEmail(byEmail);
    }

    if (nodeData) {
      setAllNodes(nodeData as AugmentNode[]);
    }
  }, []);

  const loadRoomsAndInvites = useCallback(async () => {
    const supabase = getSupabaseClient();
    setStatusError(null);

    const { data: roomRows, error: roomErr } = await supabase
      .from("rooms")
      .select("id, slug, name, created_by, allowed_agents, allowed_node_ids, node_weights, max_hops, trigger_mode, room_context, created_at")
      .order("created_at", { ascending: true });

    if (roomErr) {
      setStatusError(
        "OrbitRoom needs supabase/phase0_60.sql run in your Supabase SQL Editor."
      );
      setLoadingRooms(false);
      return;
    }

    const { data: myMemberships } = await supabase
      .from("room_members")
      .select("id, room_id, status, invited_email")
      .or(`user_id.eq.${user.id},invited_email.eq.${userEmail}`);

    const allRooms = (roomRows as Room[]) ?? [];
    const membershipMap = new Map<string, { id: string; status: string }>();
    for (const m of myMemberships ?? []) {
      membershipMap.set(m.room_id, { id: m.id, status: m.status });
    }

    const accessible: Room[] = [];
    const invites: PendingInvite[] = [];

    for (const r of allRooms) {
      if (r.created_by === user.id) {
        accessible.push(r);
      } else {
        const mem = membershipMap.get(r.id);
        if (mem?.status === "accepted") accessible.push(r);
        else if (mem?.status === "pending") {
          invites.push({ membershipId: mem.id, roomId: r.id, roomName: r.name });
        }
      }
    }

    if (accessible.length > 0) {
      const [{ data: accMembers }, { data: accProfs }] = await Promise.all([
        supabase
          .from("room_members")
          .select("room_id, user_id, invited_email")
          .in(
            "room_id",
            accessible.map((r) => r.id)
          )
          .eq("status", "accepted"),
        supabase.from("profiles").select("id, display_name, email"),
      ]);

      const profMap = new Map<string, string>();
      const emailMap = new Map<string, string>();
      for (const p of (accProfs as ProfileLookup[]) ?? []) {
        if (p.display_name) profMap.set(p.id, p.display_name);
        if (p.email && p.display_name) {
          emailMap.set(p.email.toLowerCase(), p.display_name);
        }
      }

      const humansMap: Record<string, string[]> = {};
      for (const r of accessible) {
        const list: string[] = [];
        const seen = new Set<string>();
        if (r.created_by) {
          const ownerHandle = profMap.get(r.created_by) || "Owner";
          list.push(ownerHandle);
          seen.add(r.created_by);
        }
        for (const m of accMembers ?? []) {
          if (m.room_id !== r.id) continue;
          if (m.user_id && seen.has(m.user_id)) continue;
          const label =
            (m.user_id && profMap.get(m.user_id)) ||
            (m.invited_email && emailMap.get(m.invited_email.toLowerCase())) ||
            m.invited_email?.split("@")[0] ||
            "Member";
          list.push(label);
          if (m.user_id) seen.add(m.user_id);
        }
        humansMap[r.id] = list;
      }
      setRoomHumansById(humansMap);

      const [{ data: readRows }, { data: recentMsgRows }] = await Promise.all([
        supabase
          .from("room_reads")
          .select("room_id, last_read_at")
          .eq("user_id", user.id),
        supabase
          .from("messages")
          .select("room_id, created_at, user_id, sender_type, sender_name, author_handle")
          .in(
            "room_id",
            accessible.map((r) => r.id)
          )
          .order("created_at", { ascending: false })
          .limit(500),
      ]);

      const readMap = new Map<string, string>();
      for (const rr of readRows ?? []) {
        readMap.set(rr.room_id, rr.last_read_at);
      }

      const activityMap: Record<string, RoomActivityMeta> = {};
      for (const r of accessible) {
        activityMap[r.id] = {
          lastAt: r.created_at || "",
          unreadCount: 0,
          latestSender: null,
        };
      }

      for (const m of recentMsgRows ?? []) {
        const meta = activityMap[m.room_id];
        if (!meta) continue;
        if (!meta.lastAt || m.created_at > meta.lastAt) {
          meta.lastAt = m.created_at;
        }
        const lastRead = readMap.get(m.room_id);
        const isFromSelf = m.user_id === user.id && m.sender_type !== "ai";
        if (!isFromSelf && (!lastRead || m.created_at > lastRead)) {
          meta.unreadCount += 1;
          if (!meta.latestSender) {
            meta.latestSender = m.author_handle || m.sender_name || "New";
          }
        }
      }

      setRoomActivityById(activityMap);
      accessible.sort((a, b) => {
        const ta = activityMap[a.id]?.lastAt || "";
        const tb = activityMap[b.id]?.lastAt || "";
        return tb.localeCompare(ta);
      });
    } else {
      setRoomHumansById({});
      setRoomActivityById({});
    }

    setRooms(accessible);
    setActiveRoom((prev) => {
      if (prev) return accessible.find((r) => r.id === prev.id) ?? prev;
      if (initialRoomId) {
        const target = accessible.find((r) => r.id === initialRoomId) ?? null;
        if (target) {
          if (typeof window !== "undefined") {
            window.history.replaceState({ gsNav: "orbitroom", gsRoom: target.id }, "");
          }
          onClearInitialRoom?.();
          return target;
        }
      }
      return null;
    });
    setPendingInvites(invites);
    setLoadingRooms(false);
  }, [user.id, userEmail]);

  useEffect(() => {
    loadProfilesAndNodes();
    loadRoomsAndInvites();
  }, [loadProfilesAndNodes, loadRoomsAndInvites]);

  useEffect(() => {
    if (!activeRoom) {
      setMessages([]);
      setMembers([]);
      return;
    }

    setRenameInput(activeRoom.name);
    setMaxHopsInput(String(activeRoom.max_hops ?? 5));
    setRoomContextInput(activeRoom.room_context ?? "");
    setConfigMsg(null);
    const supabase = getSupabaseClient();
    let active = true;

    async function loadRoomData() {
      await loadProfilesAndNodes();
      const { data: msgData, error: msgErr } = await supabase
        .from("messages")
        .select("*")
        .eq("room_id", activeRoom!.id)
        .order("created_at", { ascending: false })
        .limit(200);

      if (!active) return;
      if (msgErr) setStatusError(msgErr.message);
      else setMessages([...((msgData as Message[]) ?? [])].reverse());

      const { data: memData } = await supabase
        .from("room_members")
        .select("*")
        .eq("room_id", activeRoom!.id)
        .order("created_at", { ascending: true });

      if (active) setMembers((memData as RoomMember[]) ?? []);
    }

    loadRoomData();

    const channel = supabase
      .channel(`room:${activeRoom.id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "rooms",
          filter: `id=eq.${activeRoom.id}`,
        },
        (payload) => {
          const updatedRoom = payload.new as Room;
          setActiveRoom((prev) => (prev && prev.id === updatedRoom.id ? updatedRoom : prev));
          setRooms((prev) => prev.map((r) => (r.id === updatedRoom.id ? updatedRoom : r)));
        }
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `room_id=eq.${activeRoom.id}`,
        },
        (payload) => {
          const incoming = payload.new as Message;
          setMessages((prev) =>
            prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
          );
          if (
            autoReadRef.current &&
            (incoming.author_type === "augment" || incoming.sender_type === "ai")
          ) {
            speakMessage(incoming.id, incoming.content);
          }
        }
      )
      .subscribe();

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [activeRoom, loadProfilesAndNodes]);

  useEffect(() => {
    if (!statusError) return;
    const t = setTimeout(() => setStatusError(null), 5000);
    return () => clearTimeout(t);
  }, [statusError]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPop = (ev: PopStateEvent) => {
      const st = ev.state;
      if (st?.gsInRoom) {
        setShowRoster(true);
      } else if (st?.gsRoom) {
        setShowRoster(false);
      } else {
        setShowRoster(false);
        setActiveRoom(null);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!activeRoom || showRoster) return;
    requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ behavior: "auto" });
    });
    const supabase = getSupabaseClient();
    const nowIso = new Date().toISOString();
    supabase
      .from("room_reads")
      .upsert(
        { user_id: user.id, room_id: activeRoom.id, last_read_at: nowIso },
        { onConflict: "user_id,room_id" }
      )
      .then(() => {
        setRoomActivityById((prev) => ({
          ...prev,
          [activeRoom.id]: {
            lastAt: prev[activeRoom.id]?.lastAt || nowIso,
            unreadCount: 0,
            latestSender: null,
          },
        }));
      });
  }, [activeRoom, showRoster, messages.length, user.id]);

  function resolveMemberHandle(m: RoomMember): string {
    if (m.user_id && profilesById[m.user_id]?.display_name) {
      return profilesById[m.user_id].display_name;
    }
    const byMail = profilesByEmail[m.invited_email.toLowerCase()];
    if (byMail?.display_name) return byMail.display_name;
    return "—";
  }

  // Enforce two-key human consent: Room Owner's Nodes OR Member's explicitly shared Nodes
  const presentUserIds = new Set<string>();
  const sharedByMember = new Map<string, Set<string>>();
  if (activeRoom?.created_by) presentUserIds.add(activeRoom.created_by);
  for (const m of members) {
    if (m.status === "accepted" && m.user_id) {
      presentUserIds.add(m.user_id);
      sharedByMember.set(
        m.user_id,
        new Set<string>(Array.isArray(m.shared_node_ids) ? m.shared_node_ids : [])
      );
    }
  }
  const dbEligibleRoomNodes = allNodes.filter((n) => {
    if (!presentUserIds.has(n.owner_user_id)) return false;
    if (n.owner_user_id === activeRoom?.created_by) return true;
    return sharedByMember.get(n.owner_user_id)?.has(n.id) ?? false;
  });
  const eligibleRoomNodes = [...STARTER_NODES, ...dbEligibleRoomNodes];
  const myMembership = members.find(
    (m) => m.status === "accepted" && m.user_id === user.id
  );
  const myOwnNodes = allNodes.filter((n) => n.owner_user_id === user.id);
  const allowedRoomNodes = eligibleRoomNodes.filter((n) =>
    (activeRoom?.allowed_node_ids ?? []).includes(n.id)
  );

  async function executeSingleHop(
    roomId: string,
    node: AugmentNode,
    hopIndex: number,
    token: string
  ): Promise<{ message: Message | null; orbitDone: boolean; passed: boolean } | null> {
    setRunningNode(node.handle);
    const res = await fetch("/api/orbit/run", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        roomId,
        nodeId: node.id,
        hopIndex,
      }),
    });

    const json = await res.json();
    if (!res.ok) {
      setStatusError(json.error || "Failed to run Node.");
      return null;
    }
    if (json.passed) {
      return { message: null, orbitDone: false, passed: true };
    }
    if (json.message) {
      const inserted = json.message as Message;
      setMessages((prev) =>
        prev.some((m) => m.id === inserted.id) ? prev : [...prev, inserted]
      );
      if (autoReadRef.current) {
        speakMessage(inserted.id, inserted.content);
      }
      return { message: inserted, orbitDone: Boolean(json.orbitDone), passed: false };
    }
    return null;
  }

  async function runOrbitChain(
    startNode: AugmentNode,
    startHop = 1,
    activeRoster: AugmentNode[] = allowedRoomNodes
  ) {
    if (!activeRoom) return;
    stopRef.current = false;
    setStatusError(null);

    const isFounderUser = FOUNDER_EMAILS.has((user.email ?? "").toLowerCase());
    const hopCeiling = isFounderUser ? 99 : 5;
    const maxHops = Math.min(hopCeiling, Math.max(1, activeRoom.max_hops ?? 5));
    const mode = activeRoom.trigger_mode === "auto_all" ? "auto_all" : "mention_only";

    try {
      const supabase = getSupabaseClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session?.access_token) {
        setStatusError("Session expired. Please sign in again.");
        return;
      }

      let currentNode: AugmentNode | null = startNode;
      let hop = startHop;
      let consecutivePasses = 0;
      let consecutiveErrors = 0;

      while (currentNode && hop <= maxHops && !stopRef.current) {
        setActiveHop({ current: hop, limit: maxHops });
        const result = await executeSingleHop(
          activeRoom.id,
          currentNode,
          hop,
          session.access_token
        );
        if (stopRef.current) break;

        if (!result) {
          consecutiveErrors += 1;
          if (mode === "auto_all" && consecutiveErrors < activeRoster.length) {
            const idx = activeRoster.findIndex((n) => n.id === currentNode?.id);
            currentNode =
              activeRoster[(idx + 1) % activeRoster.length] ?? null;
            continue;
          }
          break;
        }

        consecutiveErrors = 0;

        if (result.passed) {
          consecutivePasses += 1;
          if (consecutivePasses >= activeRoster.length) break;
          if (mode === "auto_all") {
            const idx = activeRoster.findIndex((n) => n.id === currentNode?.id);
            currentNode =
              activeRoster[(idx + 1) % activeRoster.length] ?? null;
            continue;
          }
          break;
        }

        consecutivePasses = 0;

        if (
          result.orbitDone &&
          (mode !== "auto_all" || hop >= activeRoster.length)
        ) {
          break;
        }

        hop += 1;
        if (hop > maxHops) break;

        const lowerReply = (result.message?.content ?? "").toLowerCase();
        const nextMentioned = activeRoster.find(
          (n) =>
            n.id !== currentNode?.id &&
            lowerReply.includes(`@${n.handle.toLowerCase()}`)
        );

        if (nextMentioned) {
          currentNode = nextMentioned;
        } else if (mode === "auto_all") {
          const idx = activeRoster.findIndex((n) => n.id === currentNode?.id);
          currentNode =
            activeRoster[(idx + 1) % activeRoster.length] ?? null;
        } else {
          currentNode = null;
        }
      }
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : "Error running Orbit hops."
      );
    } finally {
      setRunningNode(null);
      setActiveHop(null);
    }
  }


  async function handleCreateRoom(e: FormEvent) {
    e.preventDefault();
    const clean = newRoomName.trim().slice(0, 32);
    if (!clean) return;
    const isFounderUser = FOUNDER_EMAILS.has((user.email ?? "").toLowerCase());
    const myOwnedCount = rooms.filter((r) => r.created_by === user.id).length;
    if (!isFounderUser && myOwnedCount >= 5) {
      setStatusError("Free accounts can create up to 5 OrbitRooms.");
      return;
    }

    setStatusError(null);
    const supabase = getSupabaseClient();
    const slug = `${clean
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "")}-${Math.random().toString(36).slice(2, 6)}`;

    const { data, error } = await supabase
      .from("rooms")
      .insert({
        name: clean,
        slug: slug || `room-${Date.now()}`,
        created_by: user.id,
        allowed_agents: [],
        allowed_node_ids: [],
        max_hops: isFounderUser ? 9 : 5,
        trigger_mode: "auto_all",
      })
      .select("id, slug, name, created_by, allowed_agents, allowed_node_ids, node_weights, max_hops, trigger_mode, room_context, created_at")
      .single();

    if (error) {
      setStatusError(error.message);
      return;
    }

    const created = data as Room;
    setRooms((prev) => [...prev, created]);
    setNewRoomName("");
    setCreatingRoom(false);
    setActiveRoom(created);
    setShowRoster(false);
  }

  async function handleAcceptInvite(invite: PendingInvite) {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("room_members")
      .update({ status: "accepted", user_id: user.id })
      .eq("id", invite.membershipId);

    if (error) {
      setStatusError(error.message);
      return;
    }

    await loadRoomsAndInvites();
  }

  async function handleDeclineInvite(invite: PendingInvite) {
    const supabase = getSupabaseClient();
    await supabase.from("room_members").delete().eq("id", invite.membershipId);
    await loadRoomsAndInvites();
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    if (!activeRoom || !draft.trim() || sending) return;

    const text = draft.trim();
    setDraft("");
    if (composerRef.current) {
      composerRef.current.style.height = "";
      composerRef.current.style.overflowY = "hidden";
    }
    setSending(true);
    setStatusError(null);

    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from("messages")
      .insert({
        room_id: activeRoom.id,
        user_id: user.id,
        sender_name: displayName,
        sender_type: "human",
        author_type: "human",
        author_handle: displayName,
        content: text,
      })
      .select()
      .single();

    if (error) {
      setStatusError(error.message);
      setDraft(text);
      setSending(false);
      return;
    }

    if (data) {
      const inserted = data as Message;
      setMessages((prev) =>
        prev.some((m) => m.id === inserted.id) ? prev : [...prev, inserted]
      );
    }

    setSending(false);

    // Fire Web Push notification to other room members (non-blocking)
    supabase.auth.getSession().then(({ data: s }) => {
      if (s.session?.access_token) {
        fetch("/api/push/notify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${s.session.access_token}`,
          },
          body: JSON.stringify({
            roomId: activeRoom.id,
            senderName: displayName,
            preview: text,
          }),
        }).catch(() => {});
      }
    });

    const disabledSet = new Set(turnDisabledNodeIds);
    setTurnDisabledNodeIds([]);

    // Check for @Handle summon (always 100%) or weighted AutoOrbit trigger
    const lower = text.toLowerCase();
    const mentioned = allowedRoomNodes.find((n) =>
      lower.includes(`@${n.handle.toLowerCase()}`)
    );
    if (mentioned) {
      await runOrbitChain(mentioned, 1, allowedRoomNodes);
    } else if (allowedRoomNodes.length > 0) {
      const turnNodes = allowedRoomNodes.filter((n) => !disabledSet.has(n.id));
      const pool = turnNodes.length > 0 ? turnNodes : allowedRoomNodes;
      const weights = getNormalizedWeights(
        pool.map((n) => n.id),
        activeRoom.node_weights
      );
      const ordered = orderNodesByWeight(pool, weights);
      await runOrbitChain(ordered[0], 1, ordered);
    }
  }

  async function handleCopyMarkdown() {
    if (!activeRoom) return;
    const supabase = getSupabaseClient();
    const allRows: Message[] = [];
    let from = 0;
    const pageSize = 1000;

    while (true) {
      const { data, error } = await supabase
        .from("messages")
        .select("*")
        .eq("room_id", activeRoom.id)
        .order("created_at", { ascending: true })
        .range(from, from + pageSize - 1);

      if (error || !data || data.length === 0) break;
      allRows.push(...(data as Message[]));
      if (data.length < pageSize) break;
      from += pageSize;
    }

    const sourceRows = allRows.length > 0 ? allRows : messages;
    const md = sourceRows
      .map((m) => {
        const handle = m.author_handle || m.sender_name;
        const kind = m.author_type || (m.sender_type === "ai" ? "augment" : "human");
        const hopTag =
          m.hop_index && m.hop_limit
            ? ` · hop ${String(m.hop_index).padStart(2, "0")}/${String(
                m.hop_limit
              ).padStart(2, "0")}`
            : "";
        return `${formatYYYYMMDDHHMMSS(
          m.created_at
        )}\n**${handle}** [${kind}${hopTag}]: ${m.content}`;
      })
      .join("\n\n");
    await navigator.clipboard.writeText(
      md || `# ${activeRoom.name}\n\nNo messages yet.`
    );
    setCopiedMd(true);
    setTimeout(() => setCopiedMd(false), 2000);
  }

  async function handleRenameRoom(e: FormEvent) {
    e.preventDefault();
    if (!activeRoom) return;
    const clean = renameInput.trim().slice(0, 32);
    if (!clean) return;

    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("rooms")
      .update({ name: clean })
      .eq("id", activeRoom.id);

    if (error) {
      setConfigMsg(error.message);
      return;
    }

    const updated = { ...activeRoom, name: clean };
    setActiveRoom(updated);
    setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    setConfigMsg("Room name updated.");
  }

  async function handleSaveRoomContext(e: FormEvent) {
    e.preventDefault();
    if (!activeRoom || !isOwner) return;
    setConfigMsg(null);
    const clean = roomContextInput.trim();
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("rooms")
      .update({ room_context: clean })
      .eq("id", activeRoom.id);

    if (error) {
      setConfigMsg(error.message);
      return;
    }

    const updated = { ...activeRoom, room_context: clean };
    setActiveRoom(updated);
    setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    setConfigMsg("Room context saved.");
  }

  async function handleSaveMaxHops(e: FormEvent) {
    e.preventDefault();
    if (!activeRoom) return;
    const isFounderUser = FOUNDER_EMAILS.has((user.email ?? "").toLowerCase());
    const hopCeiling = isFounderUser ? 99 : 5;
    const parsed = Math.min(hopCeiling, Math.max(1, Number(maxHopsInput) || 9));
    setMaxHopsInput(String(parsed));

    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("rooms")
      .update({ max_hops: parsed })
      .eq("id", activeRoom.id);

    if (error) {
      setConfigMsg(error.message);
      return;
    }

    const updated = { ...activeRoom, max_hops: parsed };
    setActiveRoom(updated);
    setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    setConfigMsg(`Max hops set to ${String(parsed).padStart(2, "0")}.`);
  }

  async function handleSetTriggerMode(mode: "mention_only" | "auto_all") {
    if (!activeRoom || !isOwner) return;
    setConfigMsg(null);
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("rooms")
      .update({ trigger_mode: mode })
      .eq("id", activeRoom.id);

    if (error) {
      setConfigMsg(error.message);
      return;
    }
    const updated = { ...activeRoom, trigger_mode: mode };
    setActiveRoom(updated);
    setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    setConfigMsg(
      mode === "auto_all"
        ? "Orbit Hop Mode set to AutoOrbit."
        : "Orbit Hop Mode set to @MentionNode."
    );
  }

  async function handleInviteHuman(e: FormEvent) {
    e.preventDefault();
    if (!activeRoom) return;
    const email = inviteEmail.trim().toLowerCase();
    if (!email) return;

    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from("room_members")
      .insert({
        room_id: activeRoom.id,
        invited_email: email,
        role: "member",
        status: "pending",
      })
      .select()
      .single();

    if (error) {
      setConfigMsg(error.message);
      return;
    }

    setMembers((prev) => [...prev, data as RoomMember]);
    setInviteEmail("");
    setConfigMsg(`Invite sent to ${email}.`);
  }

  async function handleRemoveMember(memberId: string) {
    const supabase = getSupabaseClient();
    await supabase.from("room_members").delete().eq("id", memberId);
    setMembers((prev) => prev.filter((m) => m.id !== memberId));
  }

  async function handleToggleShareMyNode(nodeId: string) {
    if (!activeRoom || !myMembership) return;
    setConfigMsg(null);
    const current = Array.isArray(myMembership.shared_node_ids)
      ? myMembership.shared_node_ids
      : [];
    const next = current.includes(nodeId)
      ? current.filter((id) => id !== nodeId)
      : [...current, nodeId];

    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("room_members")
      .update({ shared_node_ids: next })
      .eq("id", myMembership.id);

    if (error) {
      setConfigMsg(error.message);
      return;
    }

    setMembers((prev) =>
      prev.map((m) =>
        m.id === myMembership.id ? { ...m, shared_node_ids: next } : m
      )
    );
  }

  async function handleResetWeightsEven() {
    if (!activeRoom || !isOwner) return;
    const enabledIds = (activeRoom.allowed_node_ids ?? []).filter((id) =>
      eligibleRoomNodes.some((n) => n.id === id)
    );
    if (enabledIds.length === 0) return;
    const evenWeights = getNormalizedWeights(enabledIds, null);
    const updated = { ...activeRoom, node_weights: evenWeights };
    setActiveRoom(updated);
    setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    const supabase = getSupabaseClient();
    await supabase
      .from("rooms")
      .update({ node_weights: evenWeights })
      .eq("id", activeRoom.id);
  }

  async function handleWeightChange(nodeId: string, newPct: number) {
    if (!activeRoom || !isOwner) return;
    const enabledIds = (activeRoom.allowed_node_ids ?? []).filter((id) =>
      eligibleRoomNodes.some((n) => n.id === id)
    );
    if (enabledIds.length === 0) return;
    const currentNorm = getNormalizedWeights(enabledIds, activeRoom.node_weights);
    const nextWeights = rebalanceNodeWeights(enabledIds, currentNorm, nodeId, newPct);
    const updated = { ...activeRoom, node_weights: nextWeights };
    setActiveRoom(updated);
    setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    const supabase = getSupabaseClient();
    await supabase
      .from("rooms")
      .update({ node_weights: nextWeights })
      .eq("id", activeRoom.id);
  }

  async function handleToggleNode(nodeId: string) {
    if (!activeRoom || activeRoom.created_by !== user.id) return;
    const current = activeRoom.allowed_node_ids ?? [];
    const next = current.includes(nodeId)
      ? current.filter((id) => id !== nodeId)
      : [...current, nodeId];

    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("rooms")
      .update({ allowed_node_ids: next })
      .eq("id", activeRoom.id);

    if (error) {
      setConfigMsg(error.message);
      return;
    }

    const updated = { ...activeRoom, allowed_node_ids: next };
    setActiveRoom(updated);
    setRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  }

  async function handleDeleteRoom() {
    if (!activeRoom || activeRoom.created_by !== user.id) return;
    const supabase = getSupabaseClient();
    await supabase.from("rooms").delete().eq("id", activeRoom.id);
    setRooms((prev) => prev.filter((r) => r.id !== activeRoom.id));
    setActiveRoom(null);
    setShowRoster(false);
  }

  // View 1: Private OrbitRooms Lobby
  if (!activeRoom) {
    return (
      <div className="mx-auto max-w-3xl space-y-6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-white">OrbitRoom</h1>
            <p className="mt-1 text-sm text-slate-400">
              Private rooms owned by you or shared via invite.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCreatingRoom((prev) => !prev)}
            className="rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
          >
            {creatingRoom ? "Cancel" : "+ New OrbitRoom"}
          </button>
        </div>

        {statusError && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            {statusError}
          </div>
        )}

        {creatingRoom && (
          <form
            onSubmit={handleCreateRoom}
            className="flex flex-wrap items-center gap-2 rounded-2xl border border-sky-500/30 bg-slate-900/90 p-4"
          >
            <input
              type="text"
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
              placeholder="Room name (e.g. Build Lab, Strategy)"
              required
              className="min-w-[200px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              Create Room
            </button>
          </form>
        )}

        {pendingInvites.length > 0 && (
          <div className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-amber-400">
              Pending Room Invites
            </h2>
            {pendingInvites.map((inv) => (
              <div
                key={inv.membershipId}
                className="flex items-center justify-between rounded-2xl border border-amber-500/30 bg-amber-500/5 px-4 py-3"
              >
                <span className="text-sm font-medium text-white">
                  {inv.roomName}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleAcceptInvite(inv)}
                    className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeclineInvite(inv)}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {loadingRooms ? (
          <p className="text-sm text-slate-400">Loading your OrbitRooms...</p>
        ) : rooms.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-8 text-center">
            <p className="text-sm font-medium text-white">
              No private OrbitRooms yet
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Click <strong>+ New OrbitRoom</strong> above to create your first
              private room.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {rooms.map((r) => {
              const ownerRole = r.created_by === user.id;
              const activeNames = allNodes
                .filter((n) => (r.allowed_node_ids ?? []).includes(n.id))
                .map((n) => n.handle);
              const meta = roomActivityById[r.id];
              const unread = meta?.unreadCount ?? 0;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setStatusError(null);
                    setActiveRoom(r);
                    setShowRoster(false);
                    if (typeof window !== "undefined") {
                      window.history.pushState({ gsNav: "orbitroom", gsRoom: r.id }, "");
                    }
                  }}
                  className={`flex flex-col rounded-2xl border p-5 text-left transition hover:border-sky-500/50 ${
                    unread > 0
                      ? "border-sky-500/50 bg-sky-950/20"
                      : "border-slate-800 bg-slate-900/90"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-base font-semibold text-white">
                      {r.name}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {unread > 0 && (
                        <span className="rounded-full bg-sky-500/25 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                          {unread} new
                          {meta?.latestSender ? ` · ${meta.latestSender}` : ""}
                        </span>
                      )}
                      <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                        {ownerRole ? "Owner" : "Member"}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2.5 space-y-0.5 text-xs text-slate-400">
                    <div className="font-medium text-slate-300">Nodes</div>
                    <div>
                      Humans:{" "}
                      {(roomHumansById[r.id] ?? []).length
                        ? roomHumansById[r.id].join(", ")
                        : ownerRole
                        ? displayName
                        : "Owner"}
                    </div>
                    <div>
                      AI:{" "}
                      {activeNames.length ? activeNames.join(", ") : "None"}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  const isOwner = activeRoom.created_by === user.id;
  const inChat = !showRoster;
  const ownerProfile = activeRoom.created_by
    ? profilesById[activeRoom.created_by]
    : undefined;
  const ownerHandle =
    ownerProfile?.display_name || (isOwner ? displayName : "Owner");
  const ownerEmail = ownerProfile?.email || (isOwner ? userEmail : "—");

  // View 2: Inside an OrbitRoom (4-button header + merged InRoom + @Node summon)
  return (
    <div className="flex h-full flex-col bg-slate-950">
      <div className="flex flex-col gap-1.5 border-b border-slate-800 bg-slate-900/60 px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => {
              setStatusError(null);
              setActiveRoom(null);
              setShowRoster(false);
              loadRoomsAndInvites();
              if (typeof window !== "undefined" && window.history.state?.gsRoom) {
                window.history.replaceState({ gsNav: "orbitroom" }, "");
              }
            }}
            className="shrink-0 whitespace-nowrap rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:text-white"
          >
            &larr; Rooms
          </button>
          <button
            type="button"
            onClick={() => {
              setShowRoster(false);
              if (typeof window !== "undefined" && activeRoom && window.history.state?.gsInRoom) {
                window.history.replaceState(
                  { gsNav: "orbitroom", gsRoom: activeRoom.id },
                  ""
                );
              }
            }}
            className={`min-w-0 truncate rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              inChat
                ? "border-sky-500 bg-sky-500/15 text-sky-300"
                : "border-slate-700 text-slate-200 hover:text-white"
            }`}
          >
            {activeRoom.name}
          </button>
        </div>
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => {
              const next = !showRoster;
              setShowRoster(next);
              if (next) {
                loadRoomsAndInvites();
              }
              if (typeof window !== "undefined" && activeRoom) {
                if (next) {
                  window.history.pushState(
                    { gsNav: "orbitroom", gsRoom: activeRoom.id, gsInRoom: true },
                    ""
                  );
                } else if (window.history.state?.gsInRoom) {
                  window.history.replaceState(
                    { gsNav: "orbitroom", gsRoom: activeRoom.id },
                    ""
                  );
                }
              }
            }}
            className={`whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
              showRoster
                ? "border-sky-500 bg-sky-500/15 text-sky-300"
                : "border-slate-700 text-slate-300 hover:text-white"
            }`}
          >
            InRoom
          </button>
          <button
            type="button"
            onClick={() => setAutoRead((prev) => !prev)}
            className={`whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
              autoRead
                ? "border-sky-500 bg-sky-500/15 text-sky-300"
                : "border-slate-700 text-slate-300 hover:text-white"
            }`}
          >
            {autoRead ? "AutoRead On" : "AutoRead"}
          </button>
          <button
            type="button"
            onClick={handleCopyMarkdown}
            className="whitespace-nowrap rounded-lg border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-sky-500/60 hover:text-white"
          >
            {copiedMd ? "Copied!" : "CopyMD"}
          </button>
        </div>
      </div>

      {statusError && (
        <button
          type="button"
          onClick={() => setStatusError(null)}
          className="w-full border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-left text-xs text-rose-200 hover:bg-rose-500/20"
        >
          {statusError}
        </button>
      )}

      {showRoster ? (
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-xl space-y-5">
            <div>
              <h3 className="text-lg font-semibold text-white">InRoom</h3>
              <p className="text-xs text-slate-400">
                {isOwner
                  ? `Manage who is inside ${activeRoom.name}, permitted Nodes, and hop limits.`
                  : `Who is inside ${activeRoom.name} and permitted Nodes.`}
              </p>
            </div>

            {configMsg && (
              <p className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
                {configMsg}
              </p>
            )}

            {!isOwner && (
              <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                  ROOM CONTEXT
                </h4>
                <p className="whitespace-pre-wrap text-xs text-slate-300">
                  {activeRoom.room_context?.trim() ||
                    "No room context set by the Owner yet."}
                </p>
              </div>
            )}

            {isOwner && (
              <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
                <form onSubmit={handleRenameRoom} className="space-y-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Room Name
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={renameInput}
                      onChange={(e) => setRenameInput(e.target.value)}
                      className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-400 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      Rename
                    </button>
                  </div>
                </form>
                <form onSubmit={handleSaveRoomContext} className="space-y-2 border-t border-slate-800/80 pt-3">
                  <label className="block text-xs font-medium text-slate-300">
                    Room Context (Visible to all; Owner-editable)
                  </label>
                  <textarea
                    rows={3}
                    value={roomContextInput}
                    onChange={(e) => setRoomContextInput(e.target.value)}
                    placeholder="Shared mission, rules, or pre-briefing for all Nodes in this room..."
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-200 hover:border-sky-400"
                  >
                    Save Context
                  </button>
                </form>

                <form onSubmit={handleSaveMaxHops} className="space-y-2 pt-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Max Hops Guardrail (
                    {FOUNDER_EMAILS.has((user.email ?? "").toLowerCase())
                      ? "01–99"
                      : "01–05"}
                    )
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      min={1}
                      max={
                        FOUNDER_EMAILS.has((user.email ?? "").toLowerCase())
                          ? 99
                          : 5
                      }
                      value={maxHopsInput}
                      onChange={(e) => setMaxHopsInput(e.target.value)}
                      className="w-28 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-400 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-200 hover:border-sky-400"
                    >
                      Save Limit
                    </button>
                  </div>
                </form>
                <div className="border-t border-slate-800/80 pt-3">
                  <div className="mb-1.5 text-xs font-medium text-slate-300">
                    Orbit Hop Mode
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => handleSetTriggerMode("mention_only")}
                      className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        (activeRoom.trigger_mode ?? "mention_only") === "mention_only"
                          ? "border-sky-400/70 bg-sky-500/15 text-sky-200"
                          : "border-slate-800 bg-slate-950 text-slate-400"
                      }`}
                    >
                      @MentionNode
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSetTriggerMode("auto_all")}
                      className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        activeRoom.trigger_mode === "auto_all"
                          ? "border-indigo-400/70 bg-indigo-500/15 text-indigo-200"
                          : "border-slate-800 bg-slate-950 text-slate-400"
                      }`}
                    >
                      AutoOrbit
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                IN ROOM
              </h4>
              <div className="grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                <span className="font-semibold text-sky-300">{ownerHandle}</span>
                <span className="truncate text-slate-300">{ownerEmail}</span>
                <span className="rounded bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                  Owner
                </span>
              </div>
              {members
                .filter((m) => m.status === "accepted")
                .map((m) => (
                  <div
                    key={m.id}
                    className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs"
                  >
                    <span className="font-semibold text-slate-100">
                      {resolveMemberHandle(m)}
                    </span>
                    <span className="truncate text-slate-300">
                      {m.invited_email}
                    </span>
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      Member
                    </span>
                    {isOwner && (
                      <button
                        type="button"
                        onClick={() => handleRemoveMember(m.id)}
                        className="text-rose-300 hover:text-rose-200"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
            </div>

            <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-400">
                INVITED (PENDING)
              </h4>
              {isOwner && (
                <form onSubmit={handleInviteHuman} className="flex gap-2">
                  <input
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="Invite human by email..."
                    required
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    Invite
                  </button>
                </form>
              )}
              {members.filter((m) => m.status === "pending").length === 0 ? (
                <p className="text-xs text-slate-500">No pending invites.</p>
              ) : (
                members
                  .filter((m) => m.status === "pending")
                  .map((m) => (
                    <div
                      key={m.id}
                      className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs"
                    >
                      <span className="font-semibold text-slate-300">
                        {resolveMemberHandle(m)}
                      </span>
                      <span className="truncate text-slate-300">
                        {m.invited_email}
                      </span>
                      <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                        pending
                      </span>
                      {isOwner && (
                        <button
                          type="button"
                          onClick={() => handleRemoveMember(m.id)}
                          className="text-rose-300 hover:text-rose-200"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ))
              )}
            </div>

            {!isOwner && myMembership && (
              <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                  MY NODES SHARED WITH THIS ROOM
                </h4>
                <p className="text-xs text-slate-400">
                  Your Nodes stay private until you choose to share them with
                  this room.
                </p>
                {myOwnNodes.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    You have no Nodes onboarded yet. Add one in Nodes.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {myOwnNodes.map((node) => {
                      const shared = (
                        myMembership.shared_node_ids ?? []
                      ).includes(node.id);
                      return (
                        <button
                          key={node.id}
                          type="button"
                          onClick={() => handleToggleShareMyNode(node.id)}
                          className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-xs font-medium transition ${
                            shared
                              ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                              : "border-slate-800 bg-slate-950 text-slate-400"
                          }`}
                        >
                          <span>
                            @{node.handle}{" "}
                            <span className="text-[11px] text-slate-400">
                              ({node.provider} · {node.model})
                            </span>
                          </span>
                          <span>{shared ? "Shared" : "Private"}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
                  ALLOWED NODES (HUMAN-LINKED)
                </h4>
                {isOwner && (activeRoom.allowed_node_ids ?? []).length >= 2 && (
                  <button
                    type="button"
                    onClick={handleResetWeightsEven}
                    className="shrink-0 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                  >
                    Reset to Even
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-400">
                Only the Owner&apos;s Nodes and Nodes explicitly shared by room
                members appear here.
              </p>
              {eligibleRoomNodes.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No Nodes onboarded yet by members in this room. Add one in
                  Nodes (API - BYOKey).
                </p>
              ) : (
                <div className="space-y-2">
                  {(() => {
                    const enabledIds = (activeRoom.allowed_node_ids ?? []).filter((id) =>
                      eligibleRoomNodes.some((n) => n.id === id)
                    );
                    const normWeights = getNormalizedWeights(enabledIds, activeRoom.node_weights);
                    return eligibleRoomNodes.map((node) => {
                      const enabled = enabledIds.includes(node.id);
                      const pct = normWeights[node.id] ?? 0;
                      const ownerLabel =
                        node.owner_user_id === "starter"
                          ? "Starter · Free"
                          : profilesById[node.owner_user_id]?.display_name || "Owner";
                      return (
                        <div
                          key={node.id}
                          className={`rounded-xl border px-3 py-2.5 text-xs transition ${
                            enabled
                              ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200"
                              : "border-slate-800 bg-slate-950 text-slate-400"
                          }`}
                        >
                          <button
                            type="button"
                            disabled={!isOwner}
                            onClick={() => handleToggleNode(node.id)}
                            className="flex w-full items-center justify-between text-left font-medium disabled:opacity-70"
                          >
                            <span>
                              @{node.handle}{" "}
                              <span className="text-[11px] text-slate-400">
                                ({node.provider} · {node.model} · via {ownerLabel})
                              </span>
                            </span>
                            <span>{enabled ? `Allowed · ${pct}%` : "Off"}</span>
                          </button>
                          {enabled && enabledIds.length >= 2 && (
                            <div className="mt-2 flex items-center gap-2">
                              <input
                                type="range"
                                min={0}
                                max={100}
                                value={pct}
                                disabled={!isOwner}
                                onChange={(e) =>
                                  handleWeightChange(node.id, Number(e.target.value))
                                }
                                className="h-1.5 flex-1 accent-sky-400"
                              />
                              <span className="w-9 text-right font-mono text-[11px] text-sky-300">
                                {pct}%
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
            </div>

            {isOwner && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleDeleteRoom}
                  className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20"
                >
                  Delete Room
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 space-y-3 overflow-y-auto overflow-x-hidden px-4 py-4">
            {messages.length === 0 && !statusError && (
              <div className="mt-16 text-center text-sm text-slate-500">
                No messages yet in {activeRoom.name}. Start the thread!
              </div>
            )}

            {messages.map((msg) => {
              const handle = msg.author_handle || msg.sender_name;
              const isAI =
                msg.author_type === "augment" || msg.sender_type === "ai";
              const isMe = msg.user_id === user.id && !isAI;
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isMe ? "items-end" : "items-start"}`}
                >
                  <div
                    className={`flex min-w-0 max-w-[85%] flex-col ${
                      isMe ? "items-end" : "items-start"
                    }`}
                  >
                    <div className="mb-1 flex w-full items-center justify-between gap-3 px-1 text-[11px] text-slate-400">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-slate-300">
                          {handle}
                        </span>
                        {isAI && (
                          <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
                            Node
                          </span>
                        )}
                        {msg.hop_index && msg.hop_limit && (
                          <span className="font-mono text-[10px] text-indigo-300/80">
                            hop {String(msg.hop_index).padStart(2, "0")}/
                            {String(msg.hop_limit).padStart(2, "0")}
                          </span>
                        )}
                        <span className="font-mono text-[10px] text-slate-500">
                          {formatYYYYMMDDHHMMSS(msg.created_at)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(msg.content);
                          setCopiedMsgId(msg.id);
                          setTimeout(() => setCopiedMsgId(null), 1500);
                        }}
                        className="shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-medium text-slate-400 transition hover:bg-slate-800 hover:text-white"
                      >
                        {copiedMsgId === msg.id ? "Copied!" : "Copy"}
                      </button>
                    </div>
                    <div
                      className={`min-w-0 max-w-full break-words [overflow-wrap:anywhere] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                        isMe
                          ? "rounded-br-sm bg-sky-500 text-slate-950"
                          : isAI
                          ? "rounded-bl-sm border border-indigo-500/40 bg-indigo-950/60 text-slate-100"
                          : "rounded-bl-sm border border-slate-800 bg-slate-900 text-slate-100"
                      }`}
                    >
                      <MessageContent content={msg.content} />
                      <div className="mt-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => speakMessage(msg.id, msg.content)}
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                            isMe
                              ? "text-slate-900/70 hover:bg-slate-950/10 hover:text-slate-950"
                              : "text-slate-400 hover:bg-slate-800/80 hover:text-white"
                          }`}
                        >
                          {speakingMsgId === msg.id ? (
                            <span className="inline-flex items-center gap-1">
                              <span>Stop</span>
                              <svg viewBox="0 0 16 16" className="h-2.5 w-2.5 fill-current" aria-hidden="true">
                                <rect x="3" y="3" width="10" height="10" rx="1.5" />
                              </svg>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <span>Listen</span>
                              <svg viewBox="0 0 24 24" className="h-3 w-3 fill-none stroke-current" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                              </svg>
                            </span>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>

          <div className="border-t border-slate-800 bg-slate-900/95 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {runningNode && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-indigo-500/30 bg-indigo-950/50 px-3 py-1.5">
                <span className="text-xs font-medium text-indigo-200">
                  {activeHop
                    ? `Hop ${String(activeHop.current).padStart(2, "0")}/${String(
                        activeHop.limit
                      ).padStart(2, "0")} · @${runningNode} thinking...`
                    : `@${runningNode} thinking...`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    stopRef.current = true;
                  }}
                  className="shrink-0 rounded-full border border-rose-500/50 bg-rose-500/20 px-3 py-0.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/30"
                >
                  Stop
                </button>
              </div>
            )}

            {allowedRoomNodes.length >= 2 && (
              <div className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {(() => {
                  const disabledSet = new Set(turnDisabledNodeIds);
                  const onIds = allowedRoomNodes
                    .filter((n) => !disabledSet.has(n.id))
                    .map((n) => n.id);
                  const activeNorm = getNormalizedWeights(onIds, activeRoom.node_weights);
                  return allowedRoomNodes.map((n) => {
                    const isOn = !disabledSet.has(n.id);
                    const pct = isOn ? activeNorm[n.id] ?? 0 : 0;
                    return (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() =>
                          setTurnDisabledNodeIds((prev) =>
                            prev.includes(n.id)
                              ? prev.filter((id) => id !== n.id)
                              : [...prev, n.id]
                          )
                        }
                        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                          isOn
                            ? "border-indigo-500/60 bg-indigo-500/20 text-indigo-200"
                            : "border-slate-800 bg-slate-950 text-slate-500 line-through"
                        }`}
                      >
                        @{n.handle} {isOn ? `${pct}%` : "Off"}
                      </button>
                    );
                  });
                })()}
              </div>
            )}
            <form onSubmit={handleSend} className="flex items-end gap-2">
              <textarea
                ref={composerRef}
                rows={2}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  e.currentTarget.style.height = "auto";
                  const sh = e.currentTarget.scrollHeight;
                  e.currentTarget.style.height = `${Math.min(sh, 120)}px`;
                  e.currentTarget.style.overflowY = sh > 120 ? "auto" : "hidden";
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={
                  allowedRoomNodes.length > 0
                    ? `Message ${activeRoom.name} (or @${allowedRoomNodes[0].handle})...`
                    : `Message ${activeRoom.name}...`
                }
                className="min-h-[58px] max-h-[120px] flex-1 resize-none overflow-y-hidden rounded-2xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-base leading-snug text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!draft.trim() || sending}
                className="shrink-0 rounded-full bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
              >
                Send
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}
