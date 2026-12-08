"use client";

import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";
import { AuthScreen } from "@/components/AuthScreen";
import { AppShell } from "@/components/AppShell";

export default function HomePage() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [updatingPw, setUpdatingPw] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setChecking(false);
      return;
    }

    if (
      typeof window !== "undefined" &&
      window.location.hash.includes("type=recovery")
    ) {
      setRecoveryMode(true);
    }

    const supabase = getSupabaseClient();

    supabase.auth.getSession().then(({ data }) => {
      setUser(data.session?.user ?? null);
      setChecking(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      setUser(session?.user ?? null);
      if (event === "PASSWORD_RECOVERY") {
        setRecoveryMode(true);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  async function handleUpdatePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwError(null);
    if (newPassword.length < 8) {
      setPwError("Password must be at least 8 characters.");
      return;
    }
    setUpdatingPw(true);
    const supabase = getSupabaseClient();
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      setPwError(error.message);
    } else {
      setNewPassword("");
      setRecoveryMode(false);
    }
    setUpdatingPw(false);
  }

  if (!isSupabaseConfigured) {
    return (
      <main className="flex min-h-[100dvh] items-center justify-center px-6">
        <div className="max-w-md rounded-2xl border border-amber-500/40 bg-slate-900 p-6 text-center">
          <h1 className="text-xl font-semibold text-white">
            Connect Supabase in Vercel
          </h1>
          <p className="mt-2 text-sm text-slate-300">
            Add <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
            <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> in Vercel, then redeploy.
          </p>
        </div>
      </main>
    );
  }

  if (checking) {
    return (
      <main className="flex min-h-[100dvh] items-center justify-center text-sm text-slate-400">
        Connecting to GyroSynk...
      </main>
    );
  }

  if (user && recoveryMode) {
    return (
      <main className="flex min-h-[100dvh] items-center justify-center px-5">
        <form
          onSubmit={handleUpdatePassword}
          className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-2xl"
        >
          <h1 className="text-xl font-semibold text-white">Set New Password</h1>
          <p className="text-xs text-slate-400">
            Enter a new password (at least 8 characters) for your GyroSynk
            account.
          </p>
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="New password"
            required
            minLength={8}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
          />
          {pwError && (
            <p className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {pwError}
            </p>
          )}
          <button
            type="submit"
            disabled={updatingPw}
            className="w-full rounded-xl bg-sky-500 py-3 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
          >
            {updatingPw ? "Updating..." : "Save New Password"}
          </button>
        </form>
      </main>
    );
  }

  return user ? <AppShell user={user} /> : <AuthScreen />;
}
