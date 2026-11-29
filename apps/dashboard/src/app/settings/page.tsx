"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Bell,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Fingerprint,
  KeyRound,
  LogIn,
  Plus,
  Server,
  Shield,
  Trash2,
  Users,
} from "lucide-react";
import { startRegistration } from "@simplewebauthn/browser";
import { Card, CardContent, CardHeader, CardTitle, SkeletonCard } from "@/components/ui/primitives";
import {
  fetchParachuteSession,
  notifySessionChanged,
  parachuteFetch,
  type ParachuteSessionUser,
} from "@/lib/parachuteAuth";

interface ApiKeyView {
  id: string;
  name: string;
  scope: "browser" | "ingest" | "agent" | "admin";
  projectId: number;
  allowedFlags?: string[];
  prefix: string;
  createdAt: string;
  revokedAt?: string;
}

interface ProjectSettingsData {
  flagsmithMode: "self-hosted" | "cloud";
  flagsmithApiUrl: string;
  environments: Array<{
    name: string;
    apiKey: string;
    active: boolean;
    localEvalIdentityOverrides: boolean;
  }>;
  notifications: {
    slackWebhookUrl?: string;
    emailRecipients?: string[];
    githubCommentsEnabled?: boolean;
    lastTestAt?: string;
  };
  team: Array<{
    id: string;
    username: string;
    name: string;
    email: string;
    role: "owner" | "approver" | "viewer";
    passkeyCount?: number;
    createdAt: string;
  }>;
  updatedAt: string;
}

export default function ProjectSettingsPage() {
  const [settings, setSettings] = useState<ProjectSettingsData | null>(null);
  const [sessionUser, setSessionUser] = useState<ParachuteSessionUser | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [keys, setKeys] = useState<ApiKeyView[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Form inputs
  const [flagsmithMode, setFlagsmithMode] = useState<"self-hosted" | "cloud">("self-hosted");
  const [flagsmithApiUrl, setFlagsmithApiUrl] = useState("http://localhost:8000/api/v1/");
  const [slackUrl, setSlackUrl] = useState("");
  const [emailCsv, setEmailCsv] = useState("");
  const [githubComments, setGithubComments] = useState(true);

  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyScope, setNewKeyScope] = useState<"browser" | "ingest" | "agent" | "admin">("ingest");
  const [newKeyFlags, setNewKeyFlags] = useState("");
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberUsername, setNewMemberUsername] = useState("");
  const [newMemberPassword, setNewMemberPassword] = useState("");
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<"owner" | "approver" | "viewer">("approver");
  const [passkeyLabel, setPasskeyLabel] = useState("Browser Passkey");
  const [learnings, setLearnings] = useState<
    Array<{ id: string; pattern: string; kind: string; reason: string; active: boolean; updatedBy: string }>
  >([]);
  const [newLearningPattern, setNewLearningPattern] = useState("");
  const [newLearningReason, setNewLearningReason] = useState("");

  const load = useCallback(async () => {
    try {
      const sess = await fetchParachuteSession();
      setSessionUser(sess.user);
      const res = await parachuteFetch("/api/parachute/project-settings", { cache: "no-store" });
      if (res.status === 401) {
        setAuthRequired(true);
        return;
      }
      if (!res.ok) return;
      setAuthRequired(false);
      const json = await res.json();
      const ps: ProjectSettingsData | undefined = json.projectSettings;
      if (ps) {
        setSettings(ps);
        setFlagsmithMode(ps.flagsmithMode);
        setFlagsmithApiUrl(ps.flagsmithApiUrl);
        setSlackUrl(ps.notifications.slackWebhookUrl || "");
        setEmailCsv((ps.notifications.emailRecipients || []).join(", "));
        setGithubComments(ps.notifications.githubCommentsEnabled !== false);
      }
      setKeys(Array.isArray(json.keys) ? json.keys : []);
      const learnRes = await fetch("/api/parachute/agent/learnings", { cache: "no-store" });
      if (learnRes.ok) {
        const lJson = await learnRes.json();
        if (Array.isArray(lJson.learnings)) setLearnings(lJson.learnings);
      }
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    load();
    const handler = () => load();
    window.addEventListener("parachute-session-changed", handler);
    return () => window.removeEventListener("parachute-session-changed", handler);
  }, [load]);

  const isOwner = sessionUser?.role === "owner";

  const saveConnection = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await parachuteFetch("/api/parachute/project-settings", {
      method: "POST",
      body: JSON.stringify({
        flagsmithMode,
        flagsmithApiUrl,
      }),
    });
    if (!res.ok) {
      const err = await res.json();
      setErrorMsg(err.error || "Failed saving Flagsmith connection");
      return;
    }
    setStatusMsg(`Saved Flagsmith connection (${flagsmithMode})`);
    await load();
  };

  const toggleEnvironment = async (name: string) => {
    if (!settings) return;
    setErrorMsg(null);
    const nextEnvs = settings.environments.map((e) => ({
      ...e,
      active: e.name === name,
    }));
    const res = await parachuteFetch("/api/parachute/project-settings", {
      method: "POST",
      body: JSON.stringify({ environments: nextEnvs }),
    });
    if (res.ok) {
      setStatusMsg(`Switched active environment to '${name}'`);
      await load();
    } else {
      const err = await res.json();
      setErrorMsg(err.error || "Failed switching environment");
    }
  };

  const saveNotifications = async (testNotification = false) => {
    setErrorMsg(null);
    setStatusMsg(null);
    const emailRecipients = emailCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await parachuteFetch("/api/parachute/project-settings", {
      method: "POST",
      body: JSON.stringify({
        notifications: {
          slackWebhookUrl: slackUrl,
          emailRecipients,
          githubCommentsEnabled: githubComments,
        },
        testNotification,
      }),
    });
    if (res.ok) {
      setStatusMsg(testNotification ? "Test notification recorded ✓" : "Notification settings saved ✓");
      await load();
    } else {
      const err = await res.json();
      setErrorMsg(err.error || "Failed updating notifications");
    }
  };

  const createKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setCreatedSecret(null);
    const res = await parachuteFetch("/api/parachute/keys", {
      method: "POST",
      body: JSON.stringify({
        name: newKeyName.trim() || `${newKeyScope}-key`,
        scope: newKeyScope,
        allowedFlags: newKeyFlags
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setErrorMsg(json.error || "Failed creating API key");
      return;
    }
    setCreatedSecret(json.secret);
    setNewKeyName("");
    setNewKeyFlags("");
    await load();
  };

  const revokeKey = async (id: string) => {
    setErrorMsg(null);
    const res = await parachuteFetch(`/api/parachute/keys/${encodeURIComponent(id)}/revoke`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    if (res.ok) {
      setStatusMsg("API key revoked ✓");
      await load();
    } else {
      const json = await res.json();
      setErrorMsg(json.error || "Failed revoking API key");
    }
  };

  const registerPasskey = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const optRes = await parachuteFetch("/api/parachute/auth/passkey/register/options", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const optJson = await optRes.json();
      if (!optRes.ok) {
        setErrorMsg(optJson.error || "Could not start passkey registration");
        return;
      }
      const regResp = await startRegistration({ optionsJSON: optJson.options });
      const verRes = await parachuteFetch("/api/parachute/auth/passkey/register/verify", {
        method: "POST",
        body: JSON.stringify({
          challengeId: optJson.challengeId,
          response: regResp,
          name: passkeyLabel.trim() || "Browser Passkey",
        }),
      });
      const verJson = await verRes.json();
      if (!verRes.ok) {
        setErrorMsg(verJson.error || "Passkey verification failed");
        return;
      }
      notifySessionChanged();
      setStatusMsg(`Passkey '${verJson.passkey.name}' registered for @${sessionUser?.username} ✓`);
      await load();
    } catch (err: any) {
      setErrorMsg(err?.message || "Passkey registration cancelled or failed.");
    }
  };

  const changeRole = async (memberId: string, role: "owner" | "approver" | "viewer") => {
    setErrorMsg(null);
    const res = await parachuteFetch("/api/parachute/project-settings/team", {
      method: "POST",
      body: JSON.stringify({ memberId, role }),
    });
    if (res.ok) {
      notifySessionChanged();
      setStatusMsg("Updated member role ✓");
      await load();
    } else {
      const json = await res.json();
      setErrorMsg(json.error || "Only an owner can change roles.");
    }
  };

  const addMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!newMemberName.trim() || !newMemberPassword) {
      setErrorMsg("Name and initial password are required to create a team account.");
      return;
    }
    const res = await parachuteFetch("/api/parachute/project-settings/team", {
      method: "POST",
      body: JSON.stringify({
        member: {
          username: newMemberUsername.trim() || newMemberName.trim().toLowerCase(),
          name: newMemberName.trim(),
          email: newMemberEmail.trim() || undefined,
          password: newMemberPassword,
          role: newMemberRole,
        },
      }),
    });
    const json = await res.json();
    if (res.ok) {
      setNewMemberName("");
      setNewMemberUsername("");
      setNewMemberPassword("");
      setNewMemberEmail("");
      notifySessionChanged();
      setStatusMsg("Created team user account ✓");
      await load();
    } else {
      setErrorMsg(json.error || "Failed creating team account.");
    }
  };

  if (authRequired) {
    return (
      <div className="max-w-lg mx-auto py-8">
        <Card>
          <CardHeader>
            <CardTitle>Sign in required</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm text-zinc-600 dark:text-slate-400">
            <p>Project settings, team roles, and API keys are protected. Sign in to continue.</p>
            <Link
              href="/login"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
            >
              <LogIn className="h-4 w-4" />
              Go to Sign In / Setup Owner →
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="space-y-6">
        <SkeletonCard lines={4} />
        <SkeletonCard lines={4} />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-zinc-950 dark:text-white">
          Project Settings
        </h1>
        <p className="text-base text-zinc-600 dark:text-slate-400">
          Flagsmith connection, environments, scoped API keys, team roles, and optional notifications.
        </p>
      </div>

      {statusMsg && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 px-4 py-3 text-sm text-red-900 dark:text-red-200">
          {errorMsg}
        </div>
      )}

      {/* 1. Flagsmith Connection & Environments */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Server className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <CardTitle>Flagsmith Connection &amp; Environments</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => {
                setFlagsmithMode("self-hosted");
                if (flagsmithApiUrl.includes("api.flagsmith.com")) {
                  setFlagsmithApiUrl("http://localhost:8000/api/v1/");
                }
              }}
              className={`p-4 rounded-xl border text-left transition-colors ${
                flagsmithMode === "self-hosted"
                  ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-500/10"
                  : "border-zinc-200 dark:border-slate-800"
              }`}
            >
              <div className="flex items-center gap-2 font-semibold text-sm text-zinc-950 dark:text-white">
                <Server className="h-4 w-4" />
                Self-Hosted Flagsmith
              </div>
              <p className="text-xs text-zinc-600 dark:text-slate-400 mt-1">
                Docker Compose or private cluster instance with CLI &amp; local-eval overrides enabled.
              </p>
            </button>
            <button
              type="button"
              onClick={() => {
                setFlagsmithMode("cloud");
                if (flagsmithApiUrl.includes("localhost")) {
                  setFlagsmithApiUrl("https://api.flagsmith.com/api/v1/");
                }
              }}
              className={`p-4 rounded-xl border text-left transition-colors ${
                flagsmithMode === "cloud"
                  ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-500/10"
                  : "border-zinc-200 dark:border-slate-800"
              }`}
            >
              <div className="flex items-center gap-2 font-semibold text-sm text-zinc-950 dark:text-white">
                <Cloud className="h-4 w-4" />
                Flagsmith Cloud
              </div>
              <p className="text-xs text-zinc-600 dark:text-slate-400 mt-1">
                Connect directly to managed Flagsmith SaaS via <code className="font-mono">api.flagsmith.com</code>.
              </p>
            </button>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[240px] space-y-1">
              <label htmlFor="flagsmith-api-url" className="block text-xs font-semibold text-zinc-700 dark:text-slate-300">
                Flagsmith API URL
              </label>
              <input
                id="flagsmith-api-url"
                type="url"
                value={flagsmithApiUrl}
                onChange={(e) => setFlagsmithApiUrl(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm text-zinc-900 dark:text-white"
              />
            </div>
            <button
              type="button"
              onClick={saveConnection}
              className="px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-900 text-xs sm:text-sm font-semibold transition-colors"
            >
              Save Connection
            </button>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-slate-400">
              Environments
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {settings.environments.map((env) => (
                <div
                  key={env.name}
                  className="rounded-xl border border-zinc-200 dark:border-slate-800 p-3.5 flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="font-semibold text-sm text-zinc-900 dark:text-white">{env.name}</div>
                    <div className="text-xs text-zinc-500 dark:text-slate-400 font-mono">
                      local_eval_overrides={String(env.localEvalIdentityOverrides)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleEnvironment(env.name)}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                      env.active
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                        : "border border-zinc-300 dark:border-slate-700 text-zinc-700 dark:text-slate-300"
                    }`}
                  >
                    {env.active ? "Active ✓" : "Select"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 2. Scoped API Keys */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            <CardTitle>Scoped API Keys (G5 Least-Privilege)</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={createKey} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div className="space-y-1">
              <label htmlFor="key-name" className="block text-xs font-semibold text-zinc-700 dark:text-slate-300">
                Key label
              </label>
              <input
                id="key-name"
                type="text"
                placeholder="e.g. demo-browser-key"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="key-scope" className="block text-xs font-semibold text-zinc-700 dark:text-slate-300">
                Scope
              </label>
              <select
                id="key-scope"
                value={newKeyScope}
                onChange={(e) => setNewKeyScope(e.target.value as any)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
              >
                <option value="ingest">ingest (server SDK telemetry)</option>
                <option value="browser">browser (single-user quarantine only)</option>
                <option value="agent">agent (can lower risk only)</option>
                <option value="admin">admin (manage keys &amp; lower risk)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="key-flags" className="block text-xs font-semibold text-zinc-700 dark:text-slate-300">
                Allowed flags (optional CSV)
              </label>
              <input
                id="key-flags"
                type="text"
                placeholder="all project flags"
                value={newKeyFlags}
                onChange={(e) => setNewKeyFlags(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-zinc-900 dark:text-white"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
            >
              <Plus className="h-3.5 w-3.5" />
              Create Scoped Key
            </button>
          </form>

          {createdSecret && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-mono text-emerald-950 dark:text-emerald-200 break-all">
                New key secret (copy once): <strong>{createdSecret}</strong>
              </span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(createdSecret);
                    setCopiedSecret(true);
                  } catch {}
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold"
              >
                {copiedSecret ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedSecret ? "Copied" : "Copy"}
              </button>
            </div>
          )}

          <div className="divide-y divide-zinc-200 dark:divide-slate-800 text-xs">
            {keys.length === 0 ? (
              <p className="py-3 text-zinc-500 dark:text-slate-400">
                No scoped API keys created yet. Create an <code className="font-mono">ingest</code> key for your backend SDK or <code className="font-mono">browser</code> key for client apps.
              </p>
            ) : (
              keys.map((k) => (
                <div key={k.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-zinc-900 dark:text-white">{k.name}</span>
                      <span className="px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800 font-mono text-[11px] text-zinc-700 dark:text-slate-300">
                        {k.scope}
                      </span>
                      <span className="font-mono text-zinc-500 dark:text-slate-400">{k.prefix}...</span>
                    </div>
                    {k.allowedFlags && k.allowedFlags.length > 0 && (
                      <div className="text-zinc-500 dark:text-slate-400 font-mono">
                        Flags: {k.allowedFlags.join(", ")}
                      </div>
                    )}
                  </div>
                  {k.revokedAt ? (
                    <span className="text-red-600 dark:text-red-400 font-medium">Revoked</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => revokeKey(k.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 dark:border-red-500/40 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/10 font-medium"
                    >
                      <Trash2 className="h-3 w-3" />
                      Revoke
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      {/* 3. Team Roles (owner / approver / viewer) & Passkeys */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <CardTitle>Team Accounts, Passkeys &amp; Roles</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-zinc-600 dark:text-slate-400">
            Only signed-in <strong className="text-zinc-900 dark:text-white">owner</strong> and{" "}
            <strong className="text-zinc-900 dark:text-white">approver</strong> accounts with a registered passkey can approve risk-raising changes. Only an <strong className="text-zinc-900 dark:text-white">owner</strong> can assign or change roles.
          </p>

          {sessionUser && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/60 dark:bg-emerald-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs">
                <div className="font-semibold text-zinc-900 dark:text-white flex items-center gap-1.5">
                  <Fingerprint className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  Your Passkeys (@{sessionUser.username} · {sessionUser.passkeys.length} registered)
                </div>
                <div className="text-zinc-600 dark:text-slate-400 mt-0.5">
                  Required for WebAuthn step-up before promoting modes or loosening thresholds.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="New passkey label"
                  value={passkeyLabel}
                  onChange={(e) => setPasskeyLabel(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white w-36"
                />
                <button
                  type="button"
                  onClick={registerPasskey}
                  data-testid="settings-register-passkey-btn"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                >
                  <Fingerprint className="h-3.5 w-3.5" />
                  Register Passkey
                </button>
              </div>
            </div>
          )}

          <div className="divide-y divide-zinc-200 dark:divide-slate-800 text-xs">
            {settings.team.map((m) => {
              const isCurrent = m.id === sessionUser?.id;
              return (
                <div key={m.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
                      {m.name} <span className="font-mono text-zinc-500">@{m.username}</span>
                      {isCurrent && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300 text-[10px]">
                          You
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800 text-zinc-600 dark:text-slate-300 text-[10px] font-mono">
                        {m.passkeyCount ?? 0} passkey{(m.passkeyCount ?? 0) === 1 ? "" : "s"}
                      </span>
                    </div>
                    <div className="text-zinc-500 dark:text-slate-400">{m.email}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {isOwner ? (
                      <select
                        aria-label={`Role for ${m.name}`}
                        value={m.role}
                        onChange={(e) => changeRole(m.id, e.target.value as any)}
                        className="px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
                      >
                        <option value="owner">owner</option>
                        <option value="approver">approver</option>
                        <option value="viewer">viewer</option>
                      </select>
                    ) : (
                      <span className="px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-slate-800 font-mono text-xs text-zinc-700 dark:text-slate-300">
                        {m.role}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {isOwner && (
            <form onSubmit={addMember} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 pt-2 border-t border-zinc-100 dark:border-slate-800 items-end">
              <input
                type="text"
                placeholder="Username (e.g. bob)"
                value={newMemberUsername}
                onChange={(e) => setNewMemberUsername(e.target.value)}
                className="px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
              />
              <input
                type="text"
                placeholder="Display Name (e.g. Bob)"
                value={newMemberName}
                onChange={(e) => setNewMemberName(e.target.value)}
                className="px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
              />
              <input
                type="password"
                placeholder="Initial password"
                value={newMemberPassword}
                onChange={(e) => setNewMemberPassword(e.target.value)}
                className="px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
              />
              <select
                aria-label="New member role"
                value={newMemberRole}
                onChange={(e) => setNewMemberRole(e.target.value as any)}
                className="px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
              >
                <option value="approver">approver</option>
                <option value="viewer">viewer</option>
                <option value="owner">owner</option>
              </select>
              <button
                type="submit"
                data-testid="add-member-submit-btn"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-900 text-xs font-semibold"
              >
                <Shield className="h-3.5 w-3.5" />
                Add Account
              </button>
            </form>
          )}
        </CardContent>
      </Card>

      {/* 4. Notifications (Slack / Email / GitHub optional) */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Bell className="h-5 w-5 text-amber-500" />
            <CardTitle>Notifications (Slack / Email / GitHub — optional)</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="slack-webhook" className="block text-xs font-semibold text-zinc-700 dark:text-slate-300">
                Slack Incoming Webhook URL
              </label>
              <input
                id="slack-webhook"
                type="url"
                placeholder="https://hooks.slack.com/services/..."
                value={slackUrl}
                onChange={(e) => setSlackUrl(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-zinc-900 dark:text-white"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="email-recipients" className="block text-xs font-semibold text-zinc-700 dark:text-slate-300">
                Email Recipients (comma-separated)
              </label>
              <input
                id="email-recipients"
                type="text"
                placeholder="oncall@company.com, eng-leads@company.com"
                value={emailCsv}
                onChange={(e) => setEmailCsv(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-zinc-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={githubComments}
              onChange={(e) => setGithubComments(e.target.checked)}
              className="rounded border-zinc-300 text-emerald-600 focus:ring-emerald-500"
            />
            Post escalation &amp; incident summaries as GitHub PR/Issue comments
          </label>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => saveNotifications(false)}
              className="px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-900 text-xs font-semibold"
            >
              Save Notifications
            </button>
            <button
              type="button"
              onClick={() => saveNotifications(true)}
              className="px-4 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 hover:bg-zinc-50 dark:hover:bg-slate-800 text-xs font-semibold text-zinc-800 dark:text-slate-200"
            >
              Send Test Notification
            </button>
            {settings.notifications.lastTestAt && (
              <span className="text-xs text-emerald-700 dark:text-emerald-400">
                Last tested: {new Date(settings.notifications.lastTestAt).toLocaleTimeString()}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 5. Jumpmaster Repo Learnings (PR Suggestion & Feedback Rules) */}
      <Card>
        <CardHeader>
          <CardTitle>Jumpmaster Repo Learnings ({learnings.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <p className="text-zinc-600 dark:text-slate-400">
            Dismissed PR suggestions and 👎 feedback create persistent rules here so Jumpmaster skips those functions or files in future reviews.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              placeholder="Pattern (e.g. legacyHelper or src/legacy.ts)"
              value={newLearningPattern}
              onChange={(e) => setNewLearningPattern(e.target.value)}
              className="px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
            />
            <input
              type="text"
              placeholder="Reason"
              value={newLearningReason}
              onChange={(e) => setNewLearningReason(e.target.value)}
              className="px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button
              type="button"
              onClick={async () => {
                if (!newLearningPattern.trim()) return;
                const r = await parachuteFetch("/api/parachute/agent/learnings", {
                  method: "POST",
                  body: JSON.stringify({
                    pattern: newLearningPattern.trim(),
                    reason: newLearningReason.trim() || "Configured in Project Settings",
                    active: true,
                  }),
                });
                if (r.ok) {
                  setNewLearningPattern("");
                  setNewLearningReason("");
                  await load();
                }
              }}
              className="px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 font-semibold"
            >
              Add Repo Learning
            </button>
          </div>
          {learnings.length > 0 && (
            <div className="divide-y divide-zinc-100 dark:divide-slate-800/80">
              {learnings.map((l) => (
                <div key={l.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <span className="font-mono font-semibold text-zinc-900 dark:text-white">{l.pattern}</span>
                    <span className="ml-2 text-zinc-500 dark:text-slate-400">({l.reason})</span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await parachuteFetch("/api/parachute/agent/learnings", {
                        method: "POST",
                        body: JSON.stringify({ id: l.id, pattern: l.pattern, active: !l.active }),
                      });
                      await load();
                    }}
                    className={`px-2.5 py-1 rounded-lg font-semibold ${
                      l.active
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                        : "bg-zinc-100 text-zinc-600 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                  >
                    {l.active ? "Active" : "Paused"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
