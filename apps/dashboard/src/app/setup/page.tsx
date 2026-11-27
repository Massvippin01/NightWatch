import React from "react";
import Link from "next/link";
import { ArrowLeft, Terminal, ExternalLink } from "lucide-react";
import { Card, CardContent } from "@/components/ui/primitives";

const COMMANDS = [
  {
    step: "1. Configure environment",
    cmd: "cp .env.example .env   # add GITHUB_TOKEN and GITHUB_REPO",
  },
  {
    step: "2. Start Flagsmith & setup keys",
    cmd: "docker compose up -d postgres flagsmith flagsmith-task-processor && pnpm run setup",
  },
  {
    step: "3. Verify pre-flight checks",
    cmd: "docker compose up -d && pnpm sim -- --users 25 --rate 2 && pnpm nightwatch doctor",
  },
  {
    step: "4. Start a guarded release",
    cmd: "pnpm nightwatch start new_checkout --mode autopilot",
  },
];

export default function SetupPage() {
  return (
    <div className="space-y-8 max-w-3xl">
      <div className="space-y-2">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-slate-400 dark:hover:text-white transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          All releases
        </Link>
        <h1 className="text-3xl font-bold tracking-tight text-zinc-950 dark:text-white">
          Start your first guarded release
        </h1>
        <p className="text-base text-zinc-600 dark:text-slate-400">
          Run these steps in your repository root. Every release starts at 0% until you approve it in GitHub.
        </p>
      </div>

      <Card>
        <CardContent className="p-6 space-y-5">
          {COMMANDS.map((item) => (
            <div key={item.step} className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white">
                <Terminal className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <span>{item.step}</span>
              </div>
              <pre className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-950 px-4 py-3 text-xs sm:text-sm text-zinc-800 dark:text-slate-200 overflow-x-auto">
                <code>{item.cmd}</code>
              </pre>
            </div>
          ))}

          <div className="pt-2 flex flex-wrap items-center justify-between gap-4 border-t border-zinc-100 dark:border-slate-800">
            <span className="text-sm text-zinc-600 dark:text-slate-400">
              Want automatic start when PRs merge? Copy <code>examples/github-action/nightwatch.yml</code>.
            </span>
            <a
              href="https://github.com/Massvippin01/NightWatch#quick-start"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 dark:text-emerald-300 hover:underline"
            >
              Read full guide
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
