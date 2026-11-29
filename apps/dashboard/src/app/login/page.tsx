"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Fingerprint, KeyRound, LogIn, ShieldCheck, UserPlus } from "lucide-react";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { Card, CardContent, CardHeader, CardTitle, SkeletonCard } from "@/components/ui/primitives";
import {
  fetchParachuteSession,
  notifySessionChanged,
  parachuteFetch,
  type ParachuteSessionState,
} from "@/lib/parachuteAuth";

export default function LoginPage() {
  const router = useRouter();
  const [session, setSession] = useState<ParachuteSessionState | null>(null);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passkeyLabel, setPasskeyLabel] = useState("Laptop Passkey");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Hosted deploys need PARACHUTE_BOOTSTRAP_SECRET for the first owner, so a stranger cannot claim a fresh deployment.
  const [bootstrapSecret, setBootstrapSecret] = useState("");
  const [needSecret, setNeedSecret] = useState(process.env.NEXT_PUBLIC_PARACHUTE_HOSTED === "true");

  const load = useCallback(async () => {
    const s = await fetchParachuteSession();
    setSession(s);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The sandbox link only makes sense where the live demo is on (the core answers 404 otherwise).
  const [sandboxOn, setSandboxOn] = useState(false);
  useEffect(() => {
    parachuteFetch("/api/parachute/judge/state", { cache: "no-store" })
      .then((r) => setSandboxOn(r.ok))
      .catch(() => {});
  }, []);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await parachuteFetch("/api/parachute/auth/bootstrap", {
        method: "POST",
        body: JSON.stringify({
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          email: email.trim() || undefined,
          password,
          bootstrapSecret: bootstrapSecret.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 403 && /BOOTSTRAP_SECRET/.test(json.error || "")) {
          setNeedSecret(true);
          setErrorMsg("Enter the setup secret: the value of PARACHUTE_BOOTSTRAP_SECRET in your Render environment.");
          return;
        }
        setErrorMsg(json.error || "Could not create initial owner account.");
        return;
      }
      notifySessionChanged();
      setStatusMsg(`Owner account '@${json.user.username}' created. Add a passkey below so you can approve changes that raise exposure.`);
      await load();
    } catch (err: any) {
      setErrorMsg(err?.message || "Bootstrap failed.");
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await parachuteFetch("/api/parachute/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json.error || "Sign in failed.");
        return;
      }
      notifySessionChanged();
      setStatusMsg(`Signed in as @${json.user.username} (${json.user.role}).`);
      await load();
    } catch (err: any) {
      setErrorMsg(err?.message || "Login failed.");
    } finally {
      setBusy(false);
    }
  };

  const handlePasskeyLogin = async () => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const optRes = await parachuteFetch("/api/parachute/auth/passkey/login/options", {
        method: "POST",
        body: JSON.stringify({ username: username.trim() || undefined }),
      });
      const optJson = await optRes.json();
      if (!optRes.ok) {
        setErrorMsg(optJson.error || "Could not start passkey login.");
        return;
      }
      const assertion = await startAuthentication({ optionsJSON: optJson.options });
      const verRes = await parachuteFetch("/api/parachute/auth/passkey/login/verify", {
        method: "POST",
        body: JSON.stringify({ challengeId: optJson.challengeId, response: assertion }),
      });
      const verJson = await verRes.json();
      if (!verRes.ok) {
        setErrorMsg(verJson.error || "Passkey login verification failed.");
        return;
      }
      notifySessionChanged();
      setStatusMsg(`Signed in with passkey as @${verJson.user.username} (${verJson.user.role}).`);
      await load();
    } catch (err: any) {
      setErrorMsg(err?.message || "Passkey login cancelled or failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterPasskey = async () => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const optRes = await parachuteFetch("/api/parachute/auth/passkey/register/options", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const optJson = await optRes.json();
      if (!optRes.ok) {
        setErrorMsg(optJson.error || "Could not prepare passkey registration.");
        return;
      }
      const regResp = await startRegistration({ optionsJSON: optJson.options });
      const verRes = await parachuteFetch("/api/parachute/auth/passkey/register/verify", {
        method: "POST",
        body: JSON.stringify({
          challengeId: optJson.challengeId,
          response: regResp,
          name: passkeyLabel.trim() || "Passkey",
        }),
      });
      const verJson = await verRes.json();
      if (!verRes.ok) {
        setErrorMsg(verJson.error || "Passkey registration verification failed.");
        return;
      }
      notifySessionChanged();
      setStatusMsg(`Passkey '${verJson.passkey.name}' registered ✓`);
      await load();
    } catch (err: any) {
      setErrorMsg(err?.message || "Passkey registration cancelled or failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    try {
      await parachuteFetch("/api/parachute/auth/logout", { method: "POST", body: JSON.stringify({}) });
      notifySessionChanged();
      setStatusMsg("Signed out.");
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!session) {
    return (
      <div className="max-w-lg mx-auto py-8">
        <SkeletonCard lines={4} />
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto space-y-6 py-4">
      <div className="space-y-1">
        <div className="inline-flex items-center gap-2 text-xs font-medium text-sky-700">
          <ShieldCheck className="h-3.5 w-3.5" />
          Secured with passkeys
        </div>
        <h1 className="sky-title text-[28px] text-zinc-950 sm:text-[34px]">
          {session.needsBootstrap
            ? "Create the owner account"
            : session.authenticated
            ? "Your account"
            : "Sign in to Parachute"}
        </h1>
        <p className="text-sm text-zinc-600">
          Raising exposure always needs a signed-in owner or approver and a fresh passkey touch, bound to that exact change.
        </p>
      </div>

      {statusMsg && (
        <div
          data-testid="login-status-msg"
          className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div
          role="alert"
          data-testid="login-error-msg"
          className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {errorMsg}
        </div>
      )}

      {session.authenticated && session.user ? (
        <Card>
          <CardHeader>
            <CardTitle>
              Signed in as {session.user.displayName} (@{session.user.username})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5 text-sm">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-zinc-200 p-3">
                <div className="text-zinc-600">Role</div>
                <div className="font-mono font-bold text-zinc-950 mt-0.5">
                  {session.user.role}
                </div>
              </div>
              <div className="rounded-xl border border-zinc-200 p-3">
                <div className="text-zinc-600">Passkeys</div>
                <div className="font-bold text-zinc-950 mt-0.5">
                  {session.user.passkeys.length}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
              <div className="flex items-center gap-2 font-semibold text-zinc-900 text-xs">
                <Fingerprint className="h-4 w-4 text-emerald-600" />
                Add a passkey (Windows Hello, Touch ID or a security key)
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  aria-label="Passkey label"
                  value={passkeyLabel}
                  onChange={(e) => setPasskeyLabel(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-xl border border-zinc-300 bg-white text-xs text-zinc-900"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRegisterPasskey}
                  data-testid="register-passkey-btn"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                >
                  <Fingerprint className="h-3.5 w-3.5" />
                  Add passkey
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => router.push("/")}
                className="px-4 py-2 rounded-xl bg-zinc-900 text-white text-xs font-semibold"
              >
                Go to the Inbox
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleLogout}
                data-testid="logout-btn"
                className="px-3.5 py-2 rounded-xl border border-zinc-300 text-xs font-medium text-zinc-700"
              >
                Sign out
              </button>
            </div>
          </CardContent>
        </Card>
      ) : session.needsBootstrap ? (
        <>
        {sandboxOn && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-200 bg-sky-50 p-4" data-testid="bootstrap-demo-card">
            <div className="text-sm text-zinc-800">
              <b>Just looking around?</b> The live demo gives you a one-click account. No secret needed.
            </div>
            <Link href="/demo" className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700">
              Try the live demo
            </Link>
          </div>
        )}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-emerald-600" />
              <CardTitle>First-time setup (owner only)</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleBootstrap} className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="boot-username" className="block text-xs font-semibold text-zinc-700">
                  Owner username
                </label>
                <input
                  id="boot-username"
                  type="text"
                  required
                  placeholder="alice"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white text-sm text-zinc-900"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="boot-display" className="block text-xs font-semibold text-zinc-700">
                    Display name
                  </label>
                  <input
                    id="boot-display"
                    type="text"
                    placeholder="Alice"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white text-sm text-zinc-900"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="boot-email" className="block text-xs font-semibold text-zinc-700">
                    Email (optional)
                  </label>
                  <input
                    id="boot-email"
                    type="email"
                    placeholder="alice@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white text-sm text-zinc-900"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label htmlFor="boot-password" className="block text-xs font-semibold text-zinc-700">
                  Password fallback (min 4 chars)
                </label>
                <input
                  id="boot-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white text-sm text-zinc-900"
                />
              </div>
              {needSecret && (
                <div className="space-y-1">
                  <label htmlFor="boot-secret" className="block text-xs font-semibold text-zinc-700">
                    Setup secret (PARACHUTE_BOOTSTRAP_SECRET on the server)
                  </label>
                  <input
                    id="boot-secret"
                    type="password"
                    required
                    autoComplete="off"
                    value={bootstrapSecret}
                    onChange={(e) => setBootstrapSecret(e.target.value)}
                    data-testid="bootstrap-secret-input"
                    className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white text-sm text-zinc-900"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={busy}
                data-testid="bootstrap-submit-btn"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold"
              >
                <UserPlus className="h-4 w-4" />
                {busy ? "Creating owner..." : "Create account and sign in"}
              </button>
            </form>
          </CardContent>
        </Card>
        </>
      ) : (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <LogIn className="h-5 w-5 text-emerald-600" />
              <CardTitle>Sign In (Passkey or Password)</CardTitle>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handlePasswordLogin} className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="login-username" className="block text-xs font-semibold text-zinc-700">
                  Username or Email
                </label>
                <input
                  id="login-username"
                  type="text"
                  required
                  placeholder="alice"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white text-sm text-zinc-900"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="login-password" className="block text-xs font-semibold text-zinc-700">
                  Password
                </label>
                <input
                  id="login-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white text-sm text-zinc-900"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                data-testid="password-login-btn"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-white text-sm font-semibold"
              >
                <KeyRound className="h-4 w-4" />
                Sign in with Password
              </button>
            </form>

            <div className="relative flex items-center py-1">
              <div className="flex-grow border-t border-zinc-200" />
              <span className="mx-3 text-[11px] uppercase text-zinc-600">or</span>
              <div className="flex-grow border-t border-zinc-200" />
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={handlePasskeyLogin}
              data-testid="passkey-login-btn"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-emerald-500/50 bg-emerald-50/60 hover:bg-emerald-100/70 text-emerald-900 text-sm font-semibold"
            >
              <Fingerprint className="h-4 w-4" />
              Sign in with Passkey
            </button>

            {sandboxOn && <p className="pt-1 text-center text-xs text-zinc-600">
              No account yet?{" "}
              <Link href="/demo" data-testid="login-sandbox-link" className="font-semibold text-sky-700 underline-offset-2 hover:underline">
                Try the live demo
              </Link>{" "}
              with a one-click demo account.
            </p>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
