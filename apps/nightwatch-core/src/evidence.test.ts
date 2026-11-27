import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildEvidenceReport,
  extractCohortLabel,
  normalizeErrorMessage,
  parseStackLocation,
} from "./evidence.js";

describe("Deterministic Evidence Forensics", () => {
  it("groups top 3 error messages with counts, share percentages, and tie sorting", () => {
    const stepStartedAt = "2026-11-27T01:00:00.000Z";
    const rows = [
      ...Array.from({ length: 6 }, (_, i) => ({
        identifier: `guest-${i}`,
        timestamp: `2026-11-27T01:00:${10 + i}.000Z`,
        traits: { cohort: "guest" },
        metadata: {
          message: "Cannot read properties of undefined (reading 'discount_code')",
          stack: "TypeError: err\n    at POST (src/app/api/checkout/route.ts:53:40)",
        },
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        identifier: `user-a-${i}`,
        timestamp: `2026-11-27T01:00:25.000Z`,
        traits: { user_type: "authenticated" },
        metadata: {
          message: "Timeout saving order",
          stack: "Error: Timeout\n    at saveOrder (src/lib/orders.ts:19:7)",
        },
      })),
      {
        identifier: "user-b-1",
        timestamp: "2026-11-27T01:00:30.000Z",
        traits: { user_type: "authenticated" },
        metadata: {
          message: "Invalid currency precision",
          stack: "RangeError\n    at formatPrice (src/lib/price.ts:11:3)",
        },
      },
      {
        identifier: "user-b-2",
        timestamp: "2026-11-27T01:00:35.000Z",
        traits: { user_type: "authenticated" },
        metadata: {
          message: "Cart locked",
          stack: "Error\n    at lockCart (src/lib/cart.ts:8:5)",
        },
      },
    ];

    const report = buildEvidenceReport({
      rows,
      controlExposed: 100,
      controlErrors: 1,
      treatmentExposed: 50,
      treatmentErrors: 10,
      stepNumber: 3,
      rolloutPercentage: 100,
      stepStartedAt,
    });

    expect(report.totalErrors).toBe(10);
    expect(report.topErrors).toHaveLength(3);
    expect(report.topErrors[0]).toEqual({
      message: "Cannot read properties of undefined (reading 'discount_code')",
      count: 6,
      sharePct: 60,
    });
    expect(report.topErrors[1]).toEqual({
      message: "Timeout saving order",
      count: 2,
      sharePct: 20,
    });
    // Tie between "Cart locked" (1) and "Invalid currency precision" (1) resolves alphabetically
    expect(report.topErrors[2]).toEqual({
      message: "Cart locked",
      count: 1,
      sharePct: 10,
    });

    expect(report.topCodeLocation?.location).toBe("src/app/api/checkout/route.ts:53");
    expect(report.topCodeLocation?.count).toBe(6);
    expect(report.cohortSummary).toBe("60% of errors: guest users (6/10); 40% authenticated users (4/10)");
    expect(report.oldErrorRatePct).toBe(1);
    expect(report.newErrorRatePct).toBe(20);
    expect(report.errorOnsetSummary).toContain("+10.0s (after step start)");
    expect(report.errorOnsetSummary).toContain("Step 3");
    expect(report.markdown).toContain("### 🔎 Evidence");
  });

  it("parses direct Node/TS, Python, and Go stack traces while skipping node:internal frames", () => {
    const nodeStack = [
      "TypeError: boom",
      "    at node:internal/process/task_queues:95:5",
      "    at Object.<anonymous> (/app/node_modules/pkg/index.js:12:4)",
      "    at handler (/app/apps/demo-shop/src/app/api/checkout/route.ts:53:40)",
    ].join("\n");
    expect(parseStackLocation(nodeStack)?.location).toBe("src/app/api/checkout/route.ts:53");

    const pyStack = [
      "Traceback (most recent call last):",
      '  File "examples/python-app/app.py", line 24, in checkout',
      "ZeroDivisionError: division by zero",
    ].join("\n");
    expect(parseStackLocation(pyStack)?.location).toBe("examples/python-app/app.py:24");

    const goStack = "goroutine 1:\n\tservices/checkout/discount.go:88 +0x1a2";
    expect(parseStackLocation(goStack)?.location).toBe("services/checkout/discount.go:88");
  });

  it("resolves Next.js compiled route bundle stacks back to the local discount source line", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-src-"));
    try {
      const routeDir = path.join(tmpDir, "app/api/checkout");
      fs.mkdirSync(routeDir, { recursive: true });
      fs.writeFileSync(
        path.join(routeDir, "route.ts"),
        [
          "export async function POST() {",
          "  // // PLANTED BUG (demo): missing discount_code check",
          "  const discountConfig: { discount_code: string } | undefined = undefined;",
          "  const code = (discountConfig as any).discount_code;",
          "  return code;",
          "}",
        ].join("\n"),
        "utf8"
      );

      const compiledStack = [
        "TypeError: Cannot read properties of undefined (reading 'discount_code')",
        "    at l (/app/apps/demo-shop/.next/server/app/api/checkout/route.js:1:1884)",
        "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
      ].join("\n");

      const parsed = parseStackLocation(
        compiledStack,
        "Cannot read properties of undefined (reading 'discount_code')",
        tmpDir
      );
      expect(parsed).toEqual({
        location: "app/api/checkout/route.ts:4",
        sourceLine: "const code = (discountConfig as any).discount_code;",
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts cohorts primarily from event traits and falls back safely", () => {
    expect(
      extractCohortLabel({
        identifier: "user-99",
        timestamp: new Date(),
        traits: { cohort: "guest" },
      })
    ).toBe("guest users");

    expect(
      extractCohortLabel({
        identifier: "user-42",
        timestamp: new Date(),
        traits: '{"segment":"enterprise_beta"}',
      })
    ).toBe("enterprise_beta");

    expect(
      extractCohortLabel({
        identifier: "guest-123",
        timestamp: new Date(),
        traits: null,
        metadata: null,
      })
    ).toBe("guest users");

    expect(normalizeErrorMessage("  First line   error \nsecond stack line")).toBe(
      "First line error"
    );
  });
});
