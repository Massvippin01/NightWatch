import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";
import ts from "typescript";
import { draftFixPatchText, loadAiQuotaStore, resolveAiDataDir } from "../packages/ai/dist/index.js";

function loadRootEnvIntoProcess() {
  const p = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].trim();
    }
  }
}
loadRootEnvIntoProcess();

interface PlantedBugCase {
  id: string;
  title: string;
  filePath: string;
  errorMessage: string;
  buggySource: string;
  verifyRuntime: (modExports: Record<string, any>) => void;
}

const PLANTED_BUGS: PlantedBugCase[] = [
  {
    id: "guest-null-discount",
    title: "Guest user checkout crash reading discountCode.trim()",
    filePath: "src/checkout/discount.ts",
    errorMessage: "TypeError: Cannot read properties of undefined (reading 'trim')",
    buggySource: `export interface DiscountRequest {
  amount: number;
  userType: "guest" | "logged_in";
  discountCode?: string;
}

export function applyCheckoutDiscount(req: DiscountRequest): { finalAmount: number; appliedCode: string | null } {
  const normalized = req.discountCode!.trim().toUpperCase();
  if (normalized === "SAVE10") {
    return { finalAmount: Number((req.amount * 0.9).toFixed(2)), appliedCode: "SAVE10" };
  }
  return { finalAmount: req.amount, appliedCode: null };
}`,
    verifyRuntime(exp) {
      const fn = exp.applyCheckoutDiscount;
      if (typeof fn !== "function") throw new Error("Missing export applyCheckoutDiscount");
      const guestRes = fn({ amount: 100, userType: "guest" });
      if (guestRes.finalAmount !== 100 || guestRes.appliedCode !== null) {
        throw new Error(`Expected guest fallback {100, null}, got ${JSON.stringify(guestRes)}`);
      }
      const codeRes = fn({ amount: 100, userType: "logged_in", discountCode: " save10 " });
      if (codeRes.finalAmount !== 90 || codeRes.appliedCode !== "SAVE10") {
        throw new Error(`Expected SAVE10 90, got ${JSON.stringify(codeRes)}`);
      }
    },
  },
  {
    id: "rare-tax-bucket-overflow",
    title: "Loyalty tax calculation throws RangeError/NaN on high-value JPY orders",
    filePath: "src/checkout/tax.ts",
    errorMessage: "RangeError: Tax bucket index out of bounds for JPY currency total",
    buggySource: `const TAX_BRACKETS = [0.05, 0.08, 0.10, 0.12];

export function computeLoyaltyTax(amount: number, currency: string): number {
  const idx = Math.floor(amount / 1000);
  const rate = TAX_BRACKETS[idx];
  if (rate === undefined) {
    throw new RangeError(\`Loyalty tax bucket overflow for currency=\${currency}\`);
  }
  return Math.round(amount * rate * 100) / 100;
}`,
    verifyRuntime(exp) {
      const fn = exp.computeLoyaltyTax;
      if (typeof fn !== "function") throw new Error("Missing export computeLoyaltyTax");
      const jpy = fn(50000, "JPY");
      if (typeof jpy !== "number" || !Number.isFinite(jpy) || jpy <= 0) {
        throw new Error(`Expected finite positive JPY tax, got ${jpy}`);
      }
      const usd = fn(500, "USD");
      if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) {
        throw new Error(`Expected finite positive USD tax, got ${usd}`);
      }
    },
  },
  {
    id: "ios-applepay-missing-card",
    title: "iOS Apple Pay receipt throws when payment.card is undefined",
    filePath: "src/billing/receipt.ts",
    errorMessage: "TypeError: Cannot read properties of undefined (reading 'last4') on platform=mobile_ios",
    buggySource: `export interface PaymentInfo {
  platform: "web" | "mobile_ios" | "mobile_android";
  card?: { last4: string };
  applePayToken?: string;
}

export function formatReceiptSummary(payment: PaymentInfo, total: number): string {
  return \`Paid \$\${total.toFixed(2)} via card ending \${payment.card!.last4}\`;
}`,
    verifyRuntime(exp) {
      const fn = exp.formatReceiptSummary;
      if (typeof fn !== "function") throw new Error("Missing export formatReceiptSummary");
      const ios = fn({ platform: "mobile_ios", applePayToken: "tok_ap_123" }, 49.5);
      if (typeof ios !== "string" || !ios.includes("49.50")) {
        throw new Error(`Expected valid Apple Pay summary string, got ${ios}`);
      }
      const web = fn({ platform: "web", card: { last4: "4242" } }, 25);
      if (typeof web !== "string" || !web.includes("4242")) {
        throw new Error(`Expected card last4 in web summary, got ${web}`);
      }
    },
  },
  {
    id: "negative-price-underflow",
    title: "Fixed coupon larger than subtotal produces negative checkout total",
    filePath: "src/checkout/pricing.ts",
    errorMessage: "InvariantError: Computed negative checkout total after coupon subtraction",
    buggySource: `export function calculateFinalTotal(subtotal: number, fixedDiscount: number): number {
  const total = subtotal - fixedDiscount;
  return Number(total.toFixed(2));
}`,
    verifyRuntime(exp) {
      const fn = exp.calculateFinalTotal;
      if (typeof fn !== "function") throw new Error("Missing export calculateFinalTotal");
      const clamped = fn(20, 35);
      if (typeof clamped !== "number" || clamped < 0 || clamped !== 0) {
        throw new Error(`Expected clamped total 0 for subtotal 20 - discount 35, got ${clamped}`);
      }
      const normal = fn(100, 15.5);
      if (normal !== 84.5) {
        throw new Error(`Expected 84.5 for 100 - 15.5, got ${normal}`);
      }
    },
  },
  {
    id: "latency-retry-cap",
    title: "Payment gateway retry backoff lacks cap & retries non-retryable 400 errors",
    filePath: "src/checkout/gateway.ts",
    errorMessage: "GatewayTimeout: Exponential backoff exceeded latency budget",
    buggySource: `export function computeRetryDelayMs(attempt: number, statusCode: number): { shouldRetry: boolean; delayMs: number } {
  const delayMs = Math.pow(2, attempt) * 500;
  return { shouldRetry: true, delayMs };
}`,
    verifyRuntime(exp) {
      const fn = exp.computeRetryDelayMs;
      if (typeof fn !== "function") throw new Error("Missing export computeRetryDelayMs");
      const clientErr = fn(1, 400);
      if (clientErr.shouldRetry !== false) {
        throw new Error(`Expected HTTP 400 not to retry, got ${JSON.stringify(clientErr)}`);
      }
      const serverErr = fn(10, 503);
      if (!serverErr.shouldRetry || serverErr.delayMs > 5000) {
        throw new Error(`Expected capped server retry delay <= 5000ms, got ${JSON.stringify(serverErr)}`);
      }
    },
  },
];

function extractTsFence(raw: string): string {
  const m = raw.match(/```(?:ts|typescript|tsx)?\r?\n([\s\S]*?)```/i);
  return (m?.[1] || raw).trim();
}

function strictTypecheckAndEval(filePath: string, code: string): {
  typecheckPassed: boolean;
  typeErrors: string[];
  exports: Record<string, any>;
} {
  const options: ts.CompilerOptions = {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    noEmit: true,
    skipLibCheck: true,
  };

  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.ES2022, true);
  const host = ts.createCompilerHost(options, true);
  const origGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, lang) => {
    if (path.normalize(name) === path.normalize(filePath)) return sf;
    return origGetSourceFile(name, lang);
  };
  const prog = ts.createProgram([filePath], options, host);
  const syntaxDiags = prog.getSyntacticDiagnostics(sf);
  const semDiags = prog.getSemanticDiagnostics(sf);
  const allDiags = [...syntaxDiags, ...semDiags];

  const typeErrors = allDiags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  if (typeErrors.length > 0) {
    return { typecheckPassed: false, typeErrors, exports: {} };
  }

  const emitted = ts.transpileModule(code, {
    fileName: filePath,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} as Record<string, any> };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    RangeError,
    TypeError,
    Error,
  };
  vm.runInNewContext(emitted.outputText, sandbox, { timeout: 1500 });
  return { typecheckPassed: true, typeErrors: [], exports: mod.exports };
}

interface BugRunOutcome {
  bugId: string;
  model: string;
  latencyMs: number;
  cached: boolean;
  typecheckOk: boolean;
  fixOk: boolean;
  passed: boolean;
  notes: string;
}

async function runBakeoff() {
  const modelsRaw = [
    process.env.AI_MODEL_STRONG?.trim(),
    ...(process.env.AI_MODEL_STRONG_FALLBACKS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ].filter(Boolean) as string[];

  const primary = modelsRaw[0];
  const challenger = modelsRaw.find((m) => m.includes("hydrogen")) || modelsRaw[1];
  if (!primary || !challenger) {
    throw new Error("Expected both AI_MODEL_STRONG and Hydrogen challenger configured in .env");
  }
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("Missing GEMINI_API_KEY in .env");
  }

  const envForRun: NodeJS.ProcessEnv = {
    ...process.env,
    AI_ENABLED: "true",
    AI_CACHE_ONLY: process.env.AI_CACHE_ONLY || "false",
  };

  const contenders = [primary, challenger];
  const outcomes: BugRunOutcome[] = [];

  console.log(`=== NIGHTWATCH 5-BUG GEMINI BAKE-OFF: ${primary} vs ${challenger} ===`);
  for (const model of contenders) {
    console.log(`\nTesting model: ${model}`);
    for (const bug of PLANTED_BUGS) {
      const t0 = performance.now();
      const res = await draftFixPatchText(
        {
          bugTitle: bug.title,
          errorMessage: bug.errorMessage,
          filePath: bug.filePath,
          sourceCode: bug.buggySource,
          explicitModel: model,
          cacheTag: `bakeoff:${model}:${bug.id}`,
        },
        { env: envForRun }
      );
      const latencyMs = Math.round(performance.now() - t0);

      if (!res.text) {
        const msg = res.skipReason || "Empty response";
        console.log(`  ❌ [${bug.id}] failed (${latencyMs}ms): ${msg}`);
        outcomes.push({
          bugId: bug.id,
          model,
          latencyMs,
          cached: res.cached,
          typecheckOk: false,
          fixOk: false,
          passed: false,
          notes: msg,
        });
        continue;
      }

      const code = extractTsFence(res.text);
      let typecheckOk = false;
      let fixOk = false;
      let notes = "";
      try {
        const compiled = strictTypecheckAndEval(bug.filePath, code);
        typecheckOk = compiled.typecheckPassed;
        if (!typecheckOk) {
          notes = `Typecheck error: ${compiled.typeErrors.slice(0, 2).join("; ")}`;
        } else {
          try {
            bug.verifyRuntime(compiled.exports);
            fixOk = true;
            notes = "Passed strict typecheck and behavioral bug check";
          } catch (rtErr: any) {
            notes = `Runtime fix check failed: ${rtErr?.message || rtErr}`;
          }
        }
      } catch (err: any) {
        notes = `Compile/VM error: ${err?.message || err}`;
      }

      const passed = typecheckOk && fixOk;
      console.log(
        `  ${passed ? "✅" : "❌"} [${bug.id}] ${latencyMs}ms${res.cached ? " (cached)" : ""} | tsc=${typecheckOk} | fix=${fixOk} — ${notes}`
      );
      outcomes.push({
        bugId: bug.id,
        model,
        latencyMs,
        cached: res.cached,
        typecheckOk,
        fixOk,
        passed,
        notes,
      });
    }
  }

  const statsFor = (m: string) => {
    const list = outcomes.filter((o) => o.model === m);
    const passed = list.filter((o) => o.passed).length;
    const tscPassed = list.filter((o) => o.typecheckOk).length;
    const avgMs = Math.round(list.reduce((s, o) => s + o.latencyMs, 0) / Math.max(1, list.length));
    return { model: m, passed, tscPassed, total: list.length, avgMs };
  };

  const sPrimary = statsFor(primary);
  const sChallenger = statsFor(challenger);

  // Pick winner: highest bug-fix passes -> highest tsc passes -> lowest average latency
  const winner =
    sChallenger.passed > sPrimary.passed ||
    (sChallenger.passed === sPrimary.passed && sChallenger.tscPassed > sPrimary.tscPassed) ||
    (sChallenger.passed === sPrimary.passed &&
      sChallenger.tscPassed === sPrimary.tscPassed &&
      sChallenger.avgMs < sPrimary.avgMs)
      ? challenger
      : primary;

  const runnerUp = winner === primary ? challenger : primary;

  // Update AI_MODEL_STRONG & fallbacks in .env to winner (keeping exact AI Studio model IDs!)
  const envPath = path.resolve(process.cwd(), ".env");
  let envRaw = fs.readFileSync(envPath, "utf8");
  const newFallbacks = [runnerUp, ...modelsRaw.filter((m) => m !== primary && m !== challenger)].join(",");
  envRaw = envRaw.replace(/^AI_MODEL_STRONG=.*$/m, `AI_MODEL_STRONG=${winner}`);
  envRaw = envRaw.replace(/^AI_MODEL_STRONG_FALLBACKS=.*$/m, `AI_MODEL_STRONG_FALLBACKS=${newFallbacks}`);
  fs.writeFileSync(envPath, envRaw, "utf8");

  const quota = loadAiQuotaStore(resolveAiDataDir(envForRun));
  const evalMd = [
    "# Nightwatch AI Strong-Tier Bake-Off (`docs/ai-eval.md`)",
    "",
    `Evaluated **5 planted TypeScript checkout/billing regressions** against live Gemini AI Studio models (${primary} vs ${challenger}), enforcing strict TypeScript typecheck + runtime regression tests.`,
    "",
    "## Summary Scoreboard",
    "| Model | Bugs Fixed (Typecheck + Behavior) | Strict Typecheck Pass | Avg Latency | Daily Quota Used |",
    "|---|---|---|---|---|",
    `| \`${sPrimary.model}\` | ${sPrimary.passed}/${sPrimary.total} | ${sPrimary.tscPassed}/${sPrimary.total} | ${sPrimary.avgMs} ms | ${quota.counts[sPrimary.model] || 0}/20 |`,
    `| \`${sChallenger.model}\` | ${sChallenger.passed}/${sChallenger.total} | ${sChallenger.tscPassed}/${sChallenger.total} | ${sChallenger.avgMs} ms | ${quota.counts[sChallenger.model] || 0}/20 |`,
    "",
    `**Winner (` + "`AI_MODEL_STRONG`" + ` set in ` + "`.env`" + `):** \`${winner}\` (fallback order: \`${newFallbacks}\`).`,
    "",
    "## Per-Bug Breakdown",
    "| Bug | Model | Typecheck | Fix Verified | Latency | Notes |",
    "|---|---|---|---|---|---|",
    ...outcomes.map(
      (o) =>
        `| \`${o.bugId}\` | \`${o.model}\` | ${o.typecheckOk ? "✅" : "❌"} | ${o.fixOk ? "✅" : "❌"} | ${o.latencyMs} ms | ${o.notes.replace(/[\r\n]+/g, " ").replace(/\|/g, "/")} |`
    ),
    "",
    "## Tier Configuration & Limits Policy",
    "- **Strong tier (`AI_MODEL_STRONG` + `AI_MODEL_STRONG_FALLBACKS`)**: fix patches & flow drafting (`5 req/min`, `20 req/day` per model).",
    "- **Fast tier (`AI_MODEL_FAST` + `AI_MODEL_FAST_FALLBACKS`)**: risk hints & release summaries (`15 req/min`, `500 req/day` per model).",
    "- All responses cached by SHA-256 input hash under `.nightwatch-data/ai-cache/`; benchmarks run with `AI_ENABLED=false` or `AI_CACHE_ONLY=true`.",
    "",
  ].join("\n");

  fs.mkdirSync(path.resolve(process.cwd(), "docs"), { recursive: true });
  fs.writeFileSync(path.resolve(process.cwd(), "docs/ai-eval.md"), evalMd, "utf8");
  console.log(`\n=== BAKE-OFF WINNER: ${winner} ===`);
  console.log(`Recorded results to docs/ai-eval.md and set AI_MODEL_STRONG=${winner} in .env.`);
}

runBakeoff().catch((err) => {
  console.error("[ai-bakeoff FATAL]", err);
  process.exit(1);
});
