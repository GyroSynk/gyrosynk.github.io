"use client";

import { useState, type FormEvent } from "react";
import { getSupabaseClient } from "@/lib/supabase";

export function AuthScreen() {
  const [mode, setMode] = useState<"signin" | "signup" | "reset">("signin");
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);

    if (mode === "reset") {
      setLoading(true);
      const supabase = getSupabaseClient();
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(
        email.trim(),
        { redirectTo: window.location.origin }
      );
      if (resetErr) {
        setError(resetErr.message);
      } else {
        setInfo(
          "Password reset link sent! Check your email inbox and click the link to set a new password."
        );
        setMode("signin");
      }
      setLoading(false);
      return;
    }

    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }

    setLoading(true);
    const supabase = getSupabaseClient();

    try {
      if (mode === "signup") {
        const cleanName = displayName.trim() || email.split("@")[0];
        const cleanPhone = phone.trim();
        const cleanEmail = email.trim().toLowerCase();

        const { data, error: signUpError } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: {
              display_name: cleanName,
              phone: cleanPhone,
            },
          },
        });

        if (signUpError) {
          setError(signUpError.message);
          return;
        }

        if (data.user && data.session) {
          const { error: profErr } = await supabase.from("profiles").upsert({
            id: data.user.id,
            display_name: cleanName,
            email: cleanEmail,
            phone: cleanPhone || null,
          });
          if (profErr?.code === "23505") {
            const suffix = Math.random().toString(36).slice(2, 5);
            await supabase.from("profiles").upsert({
              id: data.user.id,
              display_name: `${cleanName}-${suffix}`,
              email: cleanEmail,
              phone: cleanPhone || null,
            });
          }
        } else {
          setInfo(
            "Account created! Check your email inbox to confirm your address, then sign in."
          );
          setMode("signin");
        }
      } else {
        const cleanEmail = email.trim().toLowerCase();
        const { data, error: signInError } =
          await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password,
          });

        if (signInError) {
          setError(signInError.message);
          return;
        }

        if (data.user) {
          const fallbackName =
            (data.user.user_metadata?.display_name as string | undefined) ||
            data.user.email?.split("@")[0] ||
            "Member";
          const metaPhone =
            (data.user.user_metadata?.phone as string | undefined) || null;
          await supabase.from("profiles").upsert({
            id: data.user.id,
            display_name: fallbackName,
            email: cleanEmail,
            ...(metaPhone ? { phone: metaPhone } : {}),
          });
        }
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Something went wrong. Try again."
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center px-5 py-10">
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-2xl">
        <div className="mb-6 flex flex-col items-center text-center">
          <img
            src="/wordmark-transparent.png"
            alt="GyroSynk"
            className="mb-2 h-11 w-auto object-contain"
          />
          <p className="mt-1 text-sm text-slate-400">
            {mode === "signin"
              ? "Sign in to your GyroSynk workspace"
              : mode === "signup"
              ? "Create your human login"
              : "Reset your GyroSynk password"}
          </p>
        </div>

        <div className="mb-5 grid grid-cols-2 rounded-xl bg-slate-950 p-1 text-sm">
          <button
            type="button"
            onClick={() => {
              setMode("signin");
              setError(null);
              setInfo(null);
            }}
            className={`rounded-lg py-2 font-medium transition ${
              mode === "signin"
                ? "bg-sky-500 text-slate-950"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("signup");
              setError(null);
              setInfo(null);
            }}
            className={`rounded-lg py-2 font-medium transition ${
              mode === "signup"
                ? "bg-sky-500 text-slate-950"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Create Account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "signup" && (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Display Name
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Adam"
                  required
                  autoComplete="name"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Phone Number
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="(555) 123-4567"
                  autoComplete="tel"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                />
              </div>
            </>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Email
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
              autoComplete="email"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-base text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>

          {mode !== "reset" && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-300">
                  Password
                </label>
                {mode === "signin" && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode("reset");
                      setError(null);
                      setInfo(null);
                    }}
                    className="text-xs font-medium text-sky-400 hover:text-sky-300"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  required
                  minLength={8}
                  autoComplete={
                    mode === "signup" ? "new-password" : "current-password"
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 pr-16 text-base text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-sky-400"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </div>
          )}

          {error && (
            <p className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </p>
          )}

          {info && (
            <p className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              {info}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-sky-500 py-3 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
          >
            {loading
              ? "Please wait..."
              : mode === "signin"
              ? "Sign In"
              : mode === "signup"
              ? "Create Account"
              : "Send Reset Email"}
          </button>

          {mode === "reset" && (
            <button
              type="button"
              onClick={() => {
                setMode("signin");
                setError(null);
                setInfo(null);
              }}
              className="w-full text-center text-xs text-slate-400 hover:text-white"
            >
              Back to Sign In
            </button>
          )}
        </form>
      </div>
    </main>
  );
}
