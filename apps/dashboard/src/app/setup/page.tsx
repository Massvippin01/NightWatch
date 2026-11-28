"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Play,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/primitives";
import { ConnectFlagCard } from "@/components/ConnectFlagCard";

interface CheckItem {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
  fix?: string;
}

const STEP_NAMES = [
  "Connect Flagsmith",
  "Connect GitHub",
  "Add to your app",
  "Choose how it runs",
  "Done",
];

const GITHUB_ACTION_SNIPPET = `name: Parachute Auto-Start Rollout
on:
  pull_request:
    types: [closed]
permissions:
  contents: read
  pull-requests: read
  issues: write
jobs:
  nightwatch-auto-start:
    if: github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    steps:
      - uses: actions/github-script@v7
        with:
          script: |
            const pr = context.payload.pull_request;
            const { owner, repo } = context.repo;
            const files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: pr.number });
            const flags = new Set();
            for (const f of files) {
              for (const m of (f.patch || "").matchAll(/^\\+.*\\bget_?[eE]xperiment_?[fF]lag\\(["']([a-zA-Z0-9_.:-]+)["']/gm)) flags.add(m[1]);
            }
            for (const flag of flags) {
              await github.rest.issues.create({
                owner, repo, title: \`[Parachute] Guarded Rollout: \${flag}\`,
                body: \`<!-- nightwatch-flag:\${flag} -->\\nMerged PR #\${pr.number}\`,
                labels: ["nightwatch-start", "nightwatch"],
              });
            }`;

export default function SetupWizardPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [setupCode, setSetupCode] = useState("");
  const [statusError, setStatusError] = useState<string | null>(null);
  const [alreadyConfigured, setAlreadyConfigured] = useState(false);

  // Step 1: Flagsmith
  const [flagsmithUrl, setFlagsmithUrl] = useState("http://localhost:8000/api/v1/");
  const [flagsmithApiKey, setFlagsmithApiKey] = useState("");
  const [flagName, setFlagName] = useState("new_checkout");
  const [testingFlagsmith, setTestingFlagsmith] = useState(false);
  const [flagsmithOk, setFlagsmithOk] = useState(false);
  const [flagsmithChecks, setFlagsmithChecks] = useState<CheckItem[]>([]);
  const [serverSdkKey, setServerSdkKey] = useState("");
  const [displayApiUrl, setDisplayApiUrl] = useState("http://localhost:8000/api/v1/");

  // Step 2: GitHub
  const [githubRepo, setGithubRepo] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [testingGithub, setTestingGithub] = useState(false);
  const [githubOk, setGithubOk] = useState(false);
  const [githubChecks, setGithubChecks] = useState<CheckItem[]>([]);

  // Step 3: App Events
  const [sdkTab, setSdkTab] = useState<"node" | "python">("node");
  const [copiedSdk, setCopiedSdk] = useState(false);
  const [copiedAction, setCopiedAction] = useState(false);
  const [eventsReceived, setEventsReceived] = useState(false);
  const [eventCount, setEventCount] = useState(0);
  const [sendingDemoVisit, setSendingDemoVisit] = useState(false);

  // Step 4: Mode
  const [mode, setMode] = useState<"guarded" | "autopilot">("autopilot");
  const [ship, setShip] = useState<"ask" | "auto">("ask");
  const [saving, setSaving] = useState(false);
  const [startingRelease, setStartingRelease] = useState(false);

  useEffect(() => {
    fetch("/api/setup/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        if (data.error) {
          setStatusError(data.error);
          return;
        }
        if (data.flagsmithUrl) {
          setFlagsmithUrl(data.flagsmithUrl);
          setDisplayApiUrl(data.flagsmithUrl);
        }
        if (data.githubRepo) setGithubRepo(data.githubRepo);
        if (data.flagName) setFlagName(data.flagName);
        if (data.mode) setMode(data.mode);
        if (data.ship) setShip(data.ship);
        if (data.configured && !data.setupCodeRequired) {
          setAlreadyConfigured(true);
        }
      })
      .catch(() => { });
  }, []);

  // Poll for app events automatically on Step 3
  useEffect(() => {
    if (step !== 3 || !setupCode.trim()) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch("/api/setup/events", {
          headers: { "x-nightwatch-setup-code": setupCode.trim() },
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!active) return;
        setEventsReceived(Boolean(data.received));
        setEventCount(data.count || 0);
      } catch { }
    };
    poll();
    const timer = setInterval(poll, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [step, setupCode]);

  const callSetupPost = async (endpoint: string, body: any) => {
    setStatusError(null);
    const res = await fetch(`/api/setup/${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-nightwatch-setup-code": setupCode.trim(),
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  };

  const handleTestFlagsmith = async (bootstrapLocal = false) => {
    if (!setupCode.trim()) {
      setStatusError("Enter the one-time setup code shown in nightwatch-core logs first.");
      return;
    }
    setTestingFlagsmith(true);
    try {
      const res = await callSetupPost("flagsmith", {
        flagsmithUrl,
        apiKey: bootstrapLocal ? "" : flagsmithApiKey,
        bootstrapLocal,
        flagName,
      });
      setFlagsmithChecks(res.checks || []);
      setFlagsmithOk(Boolean(res.ok));
      if (res.displayApiUrl) setDisplayApiUrl(res.displayApiUrl);
      if (res.serverKey) setServerSdkKey(res.serverKey);
    } catch (err: any) {
      setStatusError(err.message);
      setFlagsmithOk(false);
    } finally {
      setTestingFlagsmith(false);
    }
  };

  const handleTestGithub = async () => {
    setTestingGithub(true);
    try {
      const res = await callSetupPost("github", { githubRepo, githubToken });
      setGithubChecks(res.checks || []);
      setGithubOk(Boolean(res.ok));
    } catch (err: any) {
      setStatusError(err.message);
      setGithubOk(false);
    } finally {
      setTestingGithub(false);
    }
  };

  const handlePingDemo = async () => {
    setSendingDemoVisit(true);
    try {
      await fetch("/api/setup/ping-demo", { method: "POST" });
    } catch { }
    setTimeout(() => setSendingDemoVisit(false), 1200);
  };

  const handleSaveAndFinishStep4 = async () => {
    setSaving(true);
    try {
      await callSetupPost("save", {
        flagsmithUrl,
        apiKey: flagsmithApiKey,
        githubRepo,
        githubToken,
        mode,
        ship,
        flagName,
        finalize: false,
      });
      setFlagsmithApiKey("");
      setGithubToken("");
      setStep(5);
    } catch (err: any) {
      setStatusError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleStartFirstRelease = async () => {
    setStartingRelease(true);
    try {
      const data = await callSetupPost("start-first", {});
      router.push(`/releases/${encodeURIComponent(data.releaseId || flagName)}`);
    } catch (err: any) {
      setStatusError(err.message);
      setStartingRelease(false);
    }
  };

  const handleDoneGoHome = async () => {
    try {
      await callSetupPost("complete", {});
    } catch { }
    router.push("/");
  };

  const eventsRoot = `${displayApiUrl.replace(/\/api\/v1\/?$/, "")}/api`;
  const sdkKeyPreview = serverSdkKey || "YOUR_FLAGSMITH_SERVER_KEY";

  const nodeSnippet = `const flag = await flagsmith.getExperimentFlag("${flagName}", userId);
await flagsmith.trackEvent("checkout_view", { identifier: userId });
await flagsmith.trackEvent("checkout", { identifier: userId }); // or "error" on failure`;

  const pythonSnippet = `variant = fs.get_experiment_flag("${flagName}", user_id).value or "control"
fs.track_event("checkout_view", identifier=user_id)
fs.track_event("checkout", identifier=user_id)  # events URL: ${eventsRoot}`;

  const renderCheckList = (items: CheckItem[]) => (
    <div className="space-y-2.5 pt-2">
      {items.map((c) => (
        <div
          key={c.id}
          className={`rounded-xl border px-4 py-3 text-sm ${c.status === "pass"
            ? "border-emerald-200 bg-emerald-50/80 dark:border-emerald-500/30 dark:bg-emerald-500/10"
            : c.status === "warn"
              ? "border-amber-200 bg-amber-50/80 dark:border-amber-500/30 dark:bg-amber-500/10"
              : "border-red-200 bg-red-50/80 dark:border-red-500/30 dark:bg-red-500/10"
            }`}
        >
          <div className="flex items-start gap-2.5">
            {c.status === "pass" ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            ) : c.status === "warn" ? (
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1">
              <div className="font-medium text-zinc-950 dark:text-white">
                {c.label} — <span className="font-normal text-zinc-600 dark:text-slate-300">{c.detail}</span>
              </div>
              {c.fix && c.status !== "pass" && (
                <div className="text-xs text-zinc-700 dark:text-slate-300">
                  Fix: {c.fix}
                </div>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );

  if (alreadyConfigured) {
    return (
      <div className="max-w-3xl mx-auto py-4 space-y-6">
        <ConnectFlagCard />
        <Card>
          <CardContent className="p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-center">
                <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-zinc-950 dark:text-white">Flagsmith &amp; GitHub Connected</h1>
                <p className="text-xs text-zinc-600 dark:text-slate-400">
                  Credentials stored safely in Parachute volume. Manage keys, roles, and environments in Project Settings.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <Link
                href="/settings"
                className="px-4 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 text-xs sm:text-sm font-semibold text-zinc-800 dark:text-slate-200 hover:bg-zinc-50 dark:hover:bg-slate-800"
              >
                Project Settings
              </Link>
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-semibold transition-colors"
              >
                Overview
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <ConnectFlagCard />
      {/* Progress Bar */}
      <div className="space-y-3">
        <div className="flex items-center justify-between text-xs sm:text-sm font-medium text-zinc-600 dark:text-slate-400">
          <span>Setup wizard · Step {step} of 5</span>
          <span>{STEP_NAMES[step - 1]}</span>
        </div>
        <div className="h-2 w-full rounded-full bg-zinc-200 dark:bg-slate-800 overflow-hidden">
          <div
            className="h-full bg-emerald-600 dark:bg-emerald-500 transition-all duration-300"
            style={{ width: `${(step / 5) * 100}%` }}
          />
        </div>
      </div>

      {statusError && (
        <div className="rounded-xl border border-red-200 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 px-4 py-3 text-sm text-red-800 dark:text-red-200 flex items-start gap-2.5">
          <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{statusError}</span>
        </div>
      )}

      {/* Step 1: Connect Flagsmith */}
      {step === 1 && (
        <Card>
          <CardContent className="p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <h1 className="text-2xl font-bold text-zinc-950 dark:text-white">
                1. Connect Flagsmith
              </h1>
              <p className="text-sm sm:text-base text-zinc-600 dark:text-slate-400">
                Enter the one-time setup code from your Parachute Core logs, then connect Flagsmith.
              </p>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-zinc-800 dark:text-slate-200 mb-1.5">
                  One-time setup code
                </label>
                <div className="relative">
                  <KeyRound className="h-4 w-4 text-zinc-400 absolute left-3.5 top-3" />
                  <input
                    type="text"
                    value={setupCode}
                    onChange={(e) => setSetupCode(e.target.value)}
                    placeholder="NW-XXXX-XXXX (from docker compose logs nightwatch-core)"
                    className="w-full rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-4 py-2.5 text-sm text-zinc-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-800 dark:text-slate-200 mb-1.5">
                    Flagsmith API URL
                  </label>
                  <input
                    type="text"
                    value={flagsmithUrl}
                    onChange={(e) => {
                      setFlagsmithUrl(e.target.value);
                      setFlagsmithOk(false);
                    }}
                    className="w-full rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-zinc-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-800 dark:text-slate-200 mb-1.5">
                    Feature flag name
                  </label>
                  <input
                    type="text"
                    value={flagName}
                    onChange={(e) => {
                      setFlagName(e.target.value);
                      setFlagsmithOk(false);
                    }}
                    className="w-full rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-zinc-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-zinc-800 dark:text-slate-200 mb-1.5">
                  Flagsmith Master API key
                </label>
                <input
                  type="password"
                  value={flagsmithApiKey}
                  onChange={(e) => {
                    setFlagsmithApiKey(e.target.value);
                    setFlagsmithOk(false);
                  }}
                  placeholder="Paste your Flagsmith Organisation Master API Key"
                  className="w-full rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-zinc-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={testingFlagsmith}
                  onClick={() => handleTestFlagsmith(false)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-100 text-white dark:text-zinc-950 text-sm font-semibold transition-colors disabled:opacity-50"
                >
                  {testingFlagsmith && <Loader2 className="h-4 w-4 animate-spin" />}
                  Test connection
                </button>

                <button
                  type="button"
                  disabled={testingFlagsmith}
                  onClick={() => handleTestFlagsmith(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-zinc-300 dark:border-slate-700 text-sm font-medium text-zinc-700 dark:text-slate-200 hover:bg-zinc-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
                >
                  Fresh local Flagsmith? Create project & key automatically
                </button>
              </div>

              {flagsmithChecks.length > 0 && renderCheckList(flagsmithChecks)}
            </div>

            <div className="flex justify-end pt-2 border-t border-zinc-100 dark:border-slate-800">
              <button
                type="button"
                disabled={!flagsmithOk}
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold transition-colors disabled:opacity-40"
              >
                Next
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 2: Connect GitHub */}
      {step === 2 && (
        <Card>
          <CardContent className="p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <h1 className="text-2xl font-bold text-zinc-950 dark:text-white">
                2. Connect GitHub
              </h1>
              <p className="text-sm sm:text-base text-zinc-600 dark:text-slate-400">
                Parachute uses a separate GitHub bot account so you — the human collaborator — remain the only one who can approve your own releases.
              </p>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-zinc-800 dark:text-slate-200 mb-1.5">
                  Repository (<code>owner/repo</code>)
                </label>
                <input
                  type="text"
                  value={githubRepo}
                  onChange={(e) => {
                    setGithubRepo(e.target.value);
                    setGithubOk(false);
                  }}
                  placeholder="your-org/your-app"
                  className="w-full rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-zinc-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-zinc-800 dark:text-slate-200 mb-1.5">
                  Bot GitHub token
                </label>
                <input
                  type="password"
                  value={githubToken}
                  onChange={(e) => {
                    setGithubToken(e.target.value);
                    setGithubOk(false);
                  }}
                  placeholder="github_pat_..."
                  className="w-full rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-zinc-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <button
                type="button"
                disabled={testingGithub}
                onClick={handleTestGithub}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-100 text-white dark:text-zinc-950 text-sm font-semibold transition-colors disabled:opacity-50"
              >
                {testingGithub && <Loader2 className="h-4 w-4 animate-spin" />}
                Test GitHub checks
              </button>

              {githubChecks.length > 0 && renderCheckList(githubChecks)}
            </div>

            <div className="flex justify-between pt-2 border-t border-zinc-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-zinc-300 dark:border-slate-700 text-sm font-medium text-zinc-700 dark:text-slate-200"
              >
                <ArrowLeft className="h-4 w-4" />
                Back
              </button>
              <button
                type="button"
                disabled={!githubOk}
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold transition-colors disabled:opacity-40"
              >
                Next
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 3: Add to your app */}
      {step === 3 && (
        <Card>
          <CardContent className="p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <h1 className="text-2xl font-bold text-zinc-950 dark:text-white">
                3. Add to your app
              </h1>
              <p className="text-sm sm:text-base text-zinc-600 dark:text-slate-400">
                Add these 3 lines where users enter your feature (configured with key <code>{sdkKeyPreview}</code>).
              </p>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-100 dark:bg-slate-900 p-1 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setSdkTab("node")}
                    className={`px-3 py-1 rounded-lg transition-colors ${sdkTab === "node"
                      ? "bg-white dark:bg-slate-800 text-zinc-950 dark:text-white shadow-sm"
                      : "text-zinc-600 dark:text-slate-400"
                      }`}
                  >
                    Node.js
                  </button>
                  <button
                    type="button"
                    onClick={() => setSdkTab("python")}
                    className={`px-3 py-1 rounded-lg transition-colors ${sdkTab === "python"
                      ? "bg-white dark:bg-slate-800 text-zinc-950 dark:text-white shadow-sm"
                      : "text-zinc-600 dark:text-slate-400"
                      }`}
                  >
                    Python
                  </button>
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(sdkTab === "node" ? nodeSnippet : pythonSnippet);
                      setCopiedSdk(true);
                      setTimeout(() => setCopiedSdk(false), 1800);
                    } catch { }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-slate-700 text-xs font-medium text-zinc-700 dark:text-slate-200 hover:bg-zinc-50 dark:hover:bg-slate-800"
                >
                  {copiedSdk ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedSdk ? "Copied" : "Copy"}
                </button>
              </div>

              <pre className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-950 p-4 text-xs sm:text-sm text-zinc-900 dark:text-slate-100 overflow-x-auto leading-relaxed">
                <code>{sdkTab === "node" ? nodeSnippet : pythonSnippet}</code>
              </pre>
            </div>

            {/* Live event check panel */}
            <div
              className={`rounded-2xl border p-5 flex flex-wrap items-center justify-between gap-4 transition-colors ${eventsReceived
                ? "border-emerald-300 bg-emerald-50/90 dark:border-emerald-500/40 dark:bg-emerald-500/10"
                : "border-amber-200 bg-amber-50/80 dark:border-amber-500/30 dark:bg-amber-500/10"
                }`}
            >
              <div className="flex items-center gap-3">
                {eventsReceived ? (
                  <CheckCircle2 className="h-6 w-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <Loader2 className="h-5 w-5 text-amber-600 dark:text-amber-400 animate-spin shrink-0" />
                )}
                <div>
                  <div className="font-semibold text-zinc-950 dark:text-white">
                    {eventsReceived ? "✅ Received from your app!" : "Waiting for your first event…"}
                  </div>
                  <div className="text-xs sm:text-sm text-zinc-600 dark:text-slate-300">
                    {eventsReceived
                      ? `${eventCount} events arrived in Flagsmith Postgres.`
                      : "Trigger a page view or checkout in your app (or send one via the Demo Shop)."}
                  </div>
                </div>
              </div>

              {!eventsReceived && (
                <button
                  type="button"
                  disabled={sendingDemoVisit}
                  onClick={handlePingDemo}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs sm:text-sm font-semibold transition-colors"
                >
                  <Play className="h-3.5 w-3.5" />
                  {sendingDemoVisit ? "Sending..." : "Send test visit to Demo Shop"}
                </button>
              )}
            </div>

            <div className="flex justify-between pt-2 border-t border-zinc-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-zinc-300 dark:border-slate-700 text-sm font-medium text-zinc-700 dark:text-slate-200"
              >
                <ArrowLeft className="h-4 w-4" />
                Back
              </button>
              <button
                type="button"
                disabled={!eventsReceived}
                onClick={() => setStep(4)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold transition-colors disabled:opacity-40"
              >
                Next
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 4: Choose how it runs */}
      {step === 4 && (
        <Card>
          <CardContent className="p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <h1 className="text-2xl font-bold text-zinc-950 dark:text-white">
                4. Choose how it runs
              </h1>
              <p className="text-sm sm:text-base text-zinc-600 dark:text-slate-400">
                Pick how Parachute advances healthy steps after your approval.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => setMode("guarded")}
                className={`text-left rounded-2xl border p-5 transition-colors ${mode === "guarded"
                  ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-500/10"
                  : "border-zinc-200 dark:border-slate-800 hover:border-zinc-300 dark:hover:border-slate-700"
                  }`}
              >
                <div className="text-base font-semibold text-zinc-950 dark:text-white">Guarded</div>
                <p className="mt-1 text-sm text-zinc-600 dark:text-slate-300">
                  Approve every step yourself in GitHub before traffic increases.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setMode("autopilot")}
                className={`text-left rounded-2xl border p-5 transition-colors ${mode === "autopilot"
                  ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-500/10"
                  : "border-zinc-200 dark:border-slate-800 hover:border-zinc-300 dark:hover:border-slate-700"
                  }`}
              >
                <div className="text-base font-semibold text-zinc-950 dark:text-white">Autopilot</div>
                <p className="mt-1 text-sm text-zinc-600 dark:text-slate-300">
                  Approve the plan once with 👍; Parachute advances healthy steps and stops automatically on errors.
                </p>
              </button>
            </div>

            {mode === "autopilot" && (
              <label className="flex items-center gap-2.5 text-sm text-zinc-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={ship === "auto"}
                  onChange={(e) => setShip(e.target.checked ? "auto" : "ask")}
                  className="h-4 w-4 rounded border-zinc-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Also ship automatically to 100% after Step 3 holds cleanly</span>
              </label>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-zinc-800 dark:text-slate-200">
                  Optional GitHub Action (<code>.github/workflows/nightwatch.yml</code>)
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(GITHUB_ACTION_SNIPPET);
                      setCopiedAction(true);
                      setTimeout(() => setCopiedAction(false), 1800);
                    } catch { }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-zinc-200 dark:border-slate-700 text-xs font-medium text-zinc-700 dark:text-slate-200"
                >
                  {copiedAction ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedAction ? "Copied" : "Copy Action"}
                </button>
              </div>
              <pre className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-950 p-3.5 text-xs text-zinc-800 dark:text-slate-200 max-h-40 overflow-auto">
                <code>{GITHUB_ACTION_SNIPPET}</code>
              </pre>
            </div>

            <div className="flex justify-between pt-2 border-t border-zinc-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-zinc-300 dark:border-slate-700 text-sm font-medium text-zinc-700 dark:text-slate-200"
              >
                <ArrowLeft className="h-4 w-4" />
                Back
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleSaveAndFinishStep4}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold transition-colors disabled:opacity-50"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                Save & continue
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 5: Done */}
      {step === 5 && (
        <Card>
          <CardContent className="p-8 sm:p-10 text-center space-y-6">
            <div className="h-14 w-14 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-center mx-auto">
              <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div className="space-y-2 max-w-md mx-auto">
              <h1 className="text-2xl sm:text-3xl font-bold text-zinc-950 dark:text-white">
                You’re ready!
              </h1>
              <p className="text-sm sm:text-base text-zinc-600 dark:text-slate-400">
                Your configuration is saved in Parachute’s data volume. Every new release starts at 0% until you approve it in GitHub.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                disabled={startingRelease}
                onClick={handleStartFirstRelease}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-base font-semibold transition-colors shadow-sm disabled:opacity-50"
              >
                {startingRelease && <Loader2 className="h-4 w-4 animate-spin" />}
                Start your first guarded release
                <ArrowRight className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={handleDoneGoHome}
                className="px-4 py-3 rounded-xl border border-zinc-200 dark:border-slate-700 text-sm font-medium text-zinc-700 dark:text-slate-200 hover:bg-zinc-50 dark:hover:bg-slate-800"
              >
                View Releases
              </button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
