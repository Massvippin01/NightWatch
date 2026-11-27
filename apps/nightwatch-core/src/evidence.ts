import * as fs from "node:fs";
import * as path from "node:path";

export interface RawKillErrorRow {
  identifier: string;
  timestamp: string | Date;
  traits?: Record<string, unknown> | string | null;
  metadata?: Record<string, unknown> | string | null;
}

export interface ErrorMessageGroup {
  message: string;
  count: number;
  sharePct: number;
}

export interface StackLocationSummary {
  location: string;
  count: number;
  sharePct: number;
  sourceLine?: string;
}

export interface CohortShare {
  cohort: string;
  count: number;
  sharePct: number;
}

export interface EvidenceReport {
  generatedAt: string;
  totalErrors: number;
  topErrors: ErrorMessageGroup[];
  topCodeLocation: StackLocationSummary | null;
  cohorts: CohortShare[];
  cohortSummary: string;
  oldErrorRatePct: number;
  oldErrors: number;
  oldExposed: number;
  newErrorRatePct: number;
  newErrors: number;
  newExposed: number;
  lastStepNumber: number;
  lastStepPercentage: number;
  firstErrorAt: string | null;
  errorOnsetSummary: string;
  detectorName?: string;
  detectorHeadline?: string;
  latencySummaryLine?: string;
  markdown: string;
}

function safeParseJsonObject(val: unknown): Record<string, unknown> {
  if (!val) return {};
  if (typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function normalizeErrorMessage(raw: string): string {
  const firstLine = String(raw || "")
    .split(/\r?\n/)[0]
    .trim()
    .replace(/\s+/g, " ");
  if (!firstLine) return "Unknown error";
  return firstLine.length > 140 ? `${firstLine.slice(0, 137)}...` : firstLine;
}

function cleanFramePath(rawPath: string): string {
  let p = rawPath.trim().replace(/\\/g, "/");
  // Strip webpack-internal or Next.js RSC prefixes
  p = p.replace(/^webpack-internal:\/\/\/(?:\([^)]+\)\/)?(?:\.\/)?/, "");
  p = p.replace(/^\([^)]+\)\/\.\//, "");
  p = p.replace(/^file:\/\//, "");
  p = p.replace(/^\/app\/apps\/[^/]+\//, "");
  p = p.replace(/^\/app\//, "");
  return p;
}

function extractMessageTokens(errorMessage?: string): string[] {
  if (!errorMessage) return [];
  const tokens: string[] = [];
  // Prefer quoted property/symbol names e.g. (reading 'discount_code')
  const quoted = errorMessage.matchAll(/['"`]([A-Za-z_][A-Za-z0-9_]{2,})['"`]/g);
  for (const m of quoted) {
    if (!tokens.includes(m[1])) tokens.push(m[1]);
  }
  return tokens;
}

function findSourceFileFromBundle(
  bundlePath: string,
  sourceDir: string
): { filePath: string; relPath: string } | null {
  // e.g. ".next/server/app/api/checkout/route.js" -> "app/api/checkout/route.ts"
  const nextAppMatch = bundlePath.match(/(?:^|\/)\.next\/server\/(app\/.+?)\.(?:js|mjs|cjs)$/);
  const relCandidates: string[] = [];
  if (nextAppMatch) {
    const stem = nextAppMatch[1];
    relCandidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.js`, `${stem}.jsx`);
  }
  const distMatch = bundlePath.match(/(?:^|\/)dist\/(.+?)\.(?:js|mjs|cjs)$/);
  if (distMatch) {
    const stem = distMatch[1];
    relCandidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.js`);
  }

  for (const rel of relCandidates) {
    const full = path.join(sourceDir, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return { filePath: full, relPath: rel.replace(/\\/g, "/") };
    }
  }
  return null;
}

function findMatchingCodeLine(
  filePath: string,
  tokens: string[]
): { lineNumber: number; lineText: string } | null {
  if (tokens.length === 0 || !fs.existsSync(filePath)) return null;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

  const isCodeLine = (raw: string) => {
    const trimmed = raw.trim();
    return Boolean(trimmed) && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*");
  };

  // Pass 1: prefer executable dereference/invocation (e.g. ".discount_code") over type annotations
  for (const tok of tokens) {
    const propAccessRe = new RegExp(`\\.${tok}\\b`);
    for (let i = 0; i < lines.length; i++) {
      if (!isCodeLine(lines[i])) continue;
      if (propAccessRe.test(lines[i])) {
        return { lineNumber: i + 1, lineText: lines[i].trim() };
      }
    }
  }

  // Pass 2: fallback to any non-comment code line containing token
  for (const tok of tokens) {
    for (let i = 0; i < lines.length; i++) {
      if (!isCodeLine(lines[i])) continue;
      if (lines[i].includes(tok)) {
        return { lineNumber: i + 1, lineText: lines[i].trim() };
      }
    }
  }
  return null;
}

/**
 * Pure deterministic parser for stack traces -> "file:line" (+ optional local source line).
 */
export function parseStackLocation(
  stack: string,
  errorMessage?: string,
  sourceDir?: string
): { location: string; sourceLine?: string } | null {
  if (!stack && !errorMessage) return null;
  const lines = String(stack || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  interface RawFrame {
    file: string;
    line: number;
  }
  const frames: RawFrame[] = [];

  for (const line of lines) {
    // Skip framework/runtime internals when looking for app frames
    if (
      line.includes("node:internal/") ||
      line.includes("node_modules/") ||
      line.includes("node_modules\\")
    ) {
      continue;
    }

    // 1. V8/Node/TypeScript stack frame: at [fn] (file:line[:col]) or at file:line[:col]
    const v8Match = line.match(
      /(?:at\s+(?:.+?\s+)?\(?|^)([^\s()<>]+?\.(?:tsx?|jsx?|mjs|cjs)):(\d+)(?::\d+)?\)?/
    );
    if (v8Match) {
      frames.push({ file: cleanFramePath(v8Match[1]), line: parseInt(v8Match[2], 10) });
      continue;
    }

    // 2. Python traceback frame: File "path/app.py", line 42
    const pyMatch = line.match(/File\s+"([^"]+?\.py)",\s+line\s+(\d+)/);
    if (pyMatch) {
      frames.push({ file: cleanFramePath(pyMatch[1]), line: parseInt(pyMatch[2], 10) });
      continue;
    }

    // 3. Go stack frame: /path/file.go:42
    const goMatch = line.match(/([^\s:]+\.go):(\d+)/);
    if (goMatch) {
      frames.push({ file: cleanFramePath(goMatch[1]), line: parseInt(goMatch[2], 10) });
      continue;
    }
  }

  if (frames.length === 0) return null;

  const primary = frames[0];
  let location = `${primary.file}:${primary.line}`;
  let sourceLine: string | undefined;

  if (sourceDir && fs.existsSync(sourceDir)) {
    // Case A: frame already points at source file present under sourceDir
    const directCandidates = [
      path.join(sourceDir, primary.file),
      path.join(sourceDir, primary.file.replace(/^src\//, "")),
    ];
    for (const candidate of directCandidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const srcLines = fs.readFileSync(candidate, "utf8").split(/\r?\n/);
        const lineText = srcLines[primary.line - 1]?.trim();
        if (lineText) sourceLine = lineText;
        break;
      }
    }

    // Case B: frame is a compiled bundle (.next/server/... or dist/...); resolve back to source line deterministically
    if (!sourceLine) {
      const resolved = findSourceFileFromBundle(primary.file, sourceDir);
      if (resolved) {
        const tokens = extractMessageTokens(errorMessage);
        const match = findMatchingCodeLine(resolved.filePath, tokens);
        if (match) {
          location = `${resolved.relPath}:${match.lineNumber}`;
          sourceLine = match.lineText;
        } else {
          location = `${resolved.relPath}:1`;
        }
      }
    }
  }

  return sourceLine ? { location, sourceLine } : { location };
}

export function extractCohortLabel(row: RawKillErrorRow): string {
  const traits = safeParseJsonObject(row.traits);
  const meta = safeParseJsonObject(row.metadata);

  const rawTrait =
    traits.cohort ??
    traits.user_type ??
    traits.segment ??
    traits.tier ??
    (traits.is_guest === true ? "guest" : traits.is_guest === false ? "authenticated" : undefined) ??
    meta.cohort;

  if (typeof rawTrait === "string" && rawTrait.trim().length > 0) {
    const val = rawTrait.trim().toLowerCase();
    if (val === "guest" || val === "guest_user" || val === "guest users") return "guest users";
    if (val === "authenticated" || val === "auth" || val === "logged_in") {
      return "authenticated users";
    }
    return val;
  }

  if (row.identifier && row.identifier.startsWith("guest-")) {
    return "guest users";
  }
  return "authenticated users";
}

function roundPct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function formatOffsetDuration(ms: number): string {
  const abs = Math.abs(ms);
  const dir = ms >= 0 ? "after" : "before";
  const prefix = ms >= 0 ? "+" : "-";
  if (abs < 60_000) {
    return `${prefix}${(abs / 1000).toFixed(1)}s (${dir} step start)`;
  }
  const mins = Math.floor(abs / 60_000);
  const secs = Math.round((abs % 60_000) / 1000);
  return `${prefix}${mins}m ${secs}s (${dir} step start)`;
}

/**
 * Pure deterministic grouping and formatting of post-kill forensic Evidence.
 * Zero external / LLM calls.
 */
export function buildEvidenceReport(params: {
  rows: RawKillErrorRow[];
  controlExposed: number;
  controlErrors: number;
  treatmentExposed: number;
  treatmentErrors: number;
  stepNumber: number;
  rolloutPercentage: number;
  stepStartedAt: string;
  sourceDir?: string;
  detectorName?: string;
  detectorHeadline?: string;
  latencySummaryLine?: string;
  now?: Date;
}): EvidenceReport {
  const {
    rows,
    controlExposed,
    controlErrors,
    treatmentExposed,
    treatmentErrors,
    stepNumber,
    rolloutPercentage,
    stepStartedAt,
    sourceDir,
  } = params;

  const totalErrors = rows.length;
  const msgCounts = new Map<string, number>();
  const locCounts = new Map<string, { count: number; sourceLine?: string }>();
  const cohortCounts = new Map<string, number>();
  let earliestErrorMs: number | null = null;

  for (const row of rows) {
    const meta = safeParseJsonObject(row.metadata);
    const msg = normalizeErrorMessage(String(meta.message || meta.code || "Unknown error"));
    msgCounts.set(msg, (msgCounts.get(msg) ?? 0) + 1);

    const parsedLoc = parseStackLocation(String(meta.stack || meta.location || ""), msg, sourceDir);
    if (parsedLoc) {
      const prev = locCounts.get(parsedLoc.location);
      locCounts.set(parsedLoc.location, {
        count: (prev?.count ?? 0) + 1,
        sourceLine: prev?.sourceLine || parsedLoc.sourceLine,
      });
    }

    const cohort = extractCohortLabel(row);
    cohortCounts.set(cohort, (cohortCounts.get(cohort) ?? 0) + 1);

    const ts = new Date(row.timestamp).getTime();
    if (Number.isFinite(ts) && (earliestErrorMs === null || ts < earliestErrorMs)) {
      earliestErrorMs = ts;
    }
  }

  const topErrors: ErrorMessageGroup[] = Array.from(msgCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([message, count]) => ({
      message,
      count,
      sharePct: roundPct(count, totalErrors),
    }));

  const sortedLocations = Array.from(locCounts.entries()).sort(
    (a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])
  );
  const topCodeLocation: StackLocationSummary | null =
    sortedLocations.length > 0
      ? {
          location: sortedLocations[0][0],
          count: sortedLocations[0][1].count,
          sharePct: roundPct(sortedLocations[0][1].count, totalErrors),
          ...(sortedLocations[0][1].sourceLine
            ? { sourceLine: sortedLocations[0][1].sourceLine }
            : {}),
        }
      : null;

  const cohorts: CohortShare[] = Array.from(cohortCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([cohort, count]) => ({
      cohort,
      count,
      sharePct: roundPct(count, totalErrors),
    }));

  const cohortSummary =
    cohorts.length === 0
      ? "No cohort traits captured"
      : cohorts
          .map((c, idx) =>
            idx === 0
              ? `${c.sharePct}% of errors: ${c.cohort} (${c.count}/${totalErrors})`
              : `${c.sharePct}% ${c.cohort} (${c.count}/${totalErrors})`
          )
          .join("; ");

  const oldErrorRatePct = roundPct(controlErrors, controlExposed);
  const newErrorRatePct = roundPct(treatmentErrors, treatmentExposed);

  const firstErrorAt = earliestErrorMs !== null ? new Date(earliestErrorMs).toISOString() : null;
  const stepStartMs = new Date(stepStartedAt).getTime();
  const errorOnsetSummary =
    firstErrorAt && Number.isFinite(stepStartMs)
      ? `${formatOffsetDuration(earliestErrorMs! - stepStartMs)} relative to Step ${stepNumber} (${Math.round(rolloutPercentage / 2)}% new version)`
      : `Unavailable (Step ${stepNumber})`;

  const reportWithoutMarkdown: Omit<EvidenceReport, "markdown"> = {
    generatedAt: (params.now ?? new Date()).toISOString(),
    totalErrors,
    topErrors,
    topCodeLocation,
    cohorts,
    cohortSummary,
    oldErrorRatePct,
    oldErrors: controlErrors,
    oldExposed: controlExposed,
    newErrorRatePct,
    newErrors: treatmentErrors,
    newExposed: treatmentExposed,
    lastStepNumber: stepNumber,
    lastStepPercentage: rolloutPercentage,
    firstErrorAt,
    errorOnsetSummary,
    ...(params.detectorName ? { detectorName: params.detectorName } : {}),
    ...(params.detectorHeadline ? { detectorHeadline: params.detectorHeadline } : {}),
    ...(params.latencySummaryLine ? { latencySummaryLine: params.latencySummaryLine } : {}),
  };

  return {
    ...reportWithoutMarkdown,
    markdown: formatEvidenceMarkdown(reportWithoutMarkdown),
  };
}

export function formatEvidenceMarkdown(report: Omit<EvidenceReport, "markdown">): string {
  const topErrLines =
    report.topErrors.length > 0
      ? report.topErrors
          .map(
            (e, idx) =>
              `  ${idx + 1}. \`${e.message}\` — **${e.count}** (${e.sharePct}%)`
          )
          .join("\n")
      : "  - None captured in Postgres error events";

  const codeLocLine = report.topCodeLocation
    ? `\`${report.topCodeLocation.location}\` (${report.topCodeLocation.count}/${report.totalErrors}, ${report.topCodeLocation.sharePct}%)${
        report.topCodeLocation.sourceLine
          ? ` — \`${report.topCodeLocation.sourceLine}\``
          : ""
      }`
    : "No stack trace location captured";

  const detectorLine = report.detectorHeadline
    ? `- **Detector triggered:** ${report.detectorName || "Safety detector"} — **${report.detectorHeadline}**`
    : report.detectorName
    ? `- **Detector triggered:** ${report.detectorName}`
    : null;

  const lines = [
    "### 🔎 Evidence",
    "",
    ...(detectorLine ? [detectorLine] : []),
    ...(report.latencySummaryLine ? [`- **Latency (new vs current version):** ${report.latencySummaryLine}`] : []),
    `- **Top error messages (new version):**\n${topErrLines}`,
    `- **Most common code location:** ${codeLocLine}`,
    `- **Cohort breakdown (event traits):** ${report.cohortSummary}`,
    `- **Error rate (current vs new version):** Current version **${report.oldErrorRatePct}%** (${report.oldErrors}/${report.oldExposed}) vs New version **${report.newErrorRatePct}%** (${report.newErrors}/${report.newExposed})`,
    `- **Error onset vs last ramp step:** ${report.errorOnsetSummary}`,
  ];
  return lines.join("\n");
}
