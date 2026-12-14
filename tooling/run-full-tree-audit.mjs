#!/usr/bin/env node
/**
 * Unified parallel runner and report merger for the 5 vibeOS graph auditors:
 *   1. audit-vibe-win-callgraph.mjs -> /tmp/vibeos-tree-audit/callgraph-rust.json
 *   2. audit-hwnd-window-trees.mjs  -> /tmp/vibeos-tree-audit/hwnd-trees.json
 *   3. audit-win32-dll-graph.mjs    -> /tmp/vibeos-tree-audit/dll-graph.json
 *   4. audit-ts-module-graph.mjs    -> /tmp/vibeos-tree-audit/ts-graph.json
 *   5. audit-asset-tree-parity.mjs  -> /tmp/vibeos-tree-audit/asset-tree.json
 *
 * Merges all 5 JSON reports into /tmp/vibeos-tree-audit/master-report.json
 * and prints a unified ASCII scorecard table.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const OUT_DIR = "/tmp/vibeos-tree-audit";
const MASTER_REPORT_PATH = path.join(OUT_DIR, "master-report.json");

const AUDITORS = [
  {
    id: "callgraph-rust",
    label: "vibe-win Callgraph",
    script: "tooling/audit-vibe-win-callgraph.mjs",
    jsonFile: "callgraph-rust.json",
    extract(data) {
      const stats = data.stats || {};
      const counts = countFindingSeverities(data.findings);
      const total =
        typeof stats.total_findings === "number"
          ? stats.total_findings
          : counts.total;
      return {
        nodesScanned: Number(stats.total_rs_files || 0),
        scope: `${stats.total_mod_edges || 0} mods, ${stats.recomp_app_ids || 0} apps`,
        findings: total,
        errors: counts.errors,
        warnings: counts.warnings,
        info: counts.info,
        highlights: [
          `orphans=${stats.orphan_rs_files || 0}`,
          `unwired=${stats.unwired_recomp_modules || 0}`,
          `competing=${stats.competing_domains || 0}`,
        ].join(", "),
      };
    },
  },
  {
    id: "hwnd-trees",
    label: "HWND Window Trees",
    script: "tooling/audit-hwnd-window-trees.mjs",
    jsonFile: "hwnd-trees.json",
    extract(data) {
      const summary = data.summary || {};
      const counts = countFindingSeverities(data.findings);
      const total =
        typeof summary.findingsCount === "number"
          ? summary.findingsCount
          : counts.total;
      return {
        nodesScanned: Number(summary.nodesScanned || 0),
        scope: `${summary.totalDialogs || 0} dlgs, ${summary.totalControls || 0} ctrls`,
        findings: total,
        errors: counts.errors,
        warnings: counts.warnings,
        info: counts.info,
        highlights: [
          `editions=${summary.snapshotEditions || 0}`,
          `apps=${summary.recompAppCount || 0}`,
          `classes=${summary.uniqueClassNames || 0}`,
        ].join(", "),
      };
    },
  },
  {
    id: "dll-graph",
    label: "Win32 DLL Graph",
    script: "tooling/audit-win32-dll-graph.mjs",
    jsonFile: "dll-graph.json",
    extract(data) {
      const stats = data.stats || {};
      const counts = countFindingSeverities(data.findings);
      const total =
        typeof stats.total_findings === "number"
          ? stats.total_findings
          : counts.total;
      return {
        nodesScanned: Number(stats.files_scanned || 0),
        scope: `${stats.dll_nodes || 0} dlls, ${stats.total_exports || 0} exports`,
        findings: total,
        errors: counts.errors,
        warnings: counts.warnings,
        info: counts.info,
        highlights: [
          `missing_core=${stats.total_missing_core_apis || 0}`,
          `unresolved=${stats.total_unresolved_refs || 0}`,
          `stubs=${stats.total_stubbed_apis || 0}`,
        ].join(", "),
      };
    },
  },
  {
    id: "ts-graph",
    label: "TS Module Graph",
    script: "tooling/audit-ts-module-graph.mjs",
    jsonFile: "ts-graph.json",
    extract(data) {
      const summary = data.summary || {};
      const errors =
        Number(summary.unresolvedRelativeImports || 0) +
        Number(summary.viteDirectVibeboxToElectronViolations || 0) +
        Number(summary.viteTransitiveVibeboxToElectronPaths || 0) +
        Number(summary.wasmSignatureMismatches || 0);
      const warnings =
        Number(summary.runtimeCircularSccs || 0) +
        Number(summary.wasmMissingInTs || 0) +
        Number(summary.wasmMissingInRust || 0);
      const total =
        typeof summary.totalFindings === "number"
          ? summary.totalFindings
          : errors + warnings;
      const info = Math.max(0, total - errors - warnings);
      return {
        nodesScanned: Number(summary.nodesScanned || 0),
        scope: `${summary.totalEdges || 0} edges, ${summary.wasmMatched || 0} abi`,
        findings: total,
        errors,
        warnings,
        info,
        highlights: [
          `cycles=${summary.runtimeCircularSccs || 0}`,
          `abi_gap=${Number(summary.wasmMissingInTs || 0) + Number(summary.wasmMissingInRust || 0)}`,
          `boundary_err=${Number(summary.viteDirectVibeboxToElectronViolations || 0) + Number(summary.viteTransitiveVibeboxToElectronPaths || 0)}`,
        ].join(", "),
      };
    },
  },
  {
    id: "asset-tree",
    label: "Asset Tree Parity",
    script: "tooling/audit-asset-tree-parity.mjs",
    jsonFile: "asset-tree.json",
    extract(data) {
      const counts = countFindingSeverities(data.findings);
      const total =
        typeof data.findingCount === "number" ? data.findingCount : counts.total;
      const errors =
        typeof data.errorCount === "number" ? data.errorCount : counts.errors;
      const warnings =
        typeof data.warnCount === "number" ? data.warnCount : counts.warnings;
      const info = Math.max(0, total - errors - warnings);
      const integrity = data.integrity || {};
      const coverage = data.coverage || {};
      return {
        nodesScanned: Number(data.nodesScanned || 0),
        scope: `${integrity.manifestRefsChecked || 0} refs, ${coverage.editionsCovered || 0} eds`,
        findings: total,
        errors,
        warnings,
        info,
        highlights: [
          `invalid=${integrity.invalidFiles || 0}`,
          `broken_refs=${integrity.manifestRefsBroken || 0}`,
          `sha_fail=${integrity.sha256ChecksFailed || 0}`,
        ].join(", "),
      };
    },
  },
];

function countFindingSeverities(findings) {
  let errors = 0;
  let warnings = 0;
  let info = 0;
  if (!Array.isArray(findings)) {
    return { total: 0, errors: 0, warnings: 0, info: 0 };
  }
  for (const item of findings) {
    const raw = String(item?.severity || item?.level || "info").toLowerCase();
    if (raw === "error" || raw === "err" || raw === "critical" || raw === "fatal") {
      errors += 1;
    } else if (raw === "warn" || raw === "warning") {
      warnings += 1;
    } else {
      info += 1;
    }
  }
  return {
    total: findings.length,
    errors,
    warnings,
    info,
  };
}

function runAuditor(auditor) {
  const scriptPath = path.join(REPO_ROOT, auditor.script);
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      resolve({
        auditor,
        exitCode: -1,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        spawnError: err.message,
      });
    });

    child.on("close", (code) => {
      resolve({
        auditor,
        exitCode: code === null ? -1 : code,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
        spawnError: null,
      });
    });
  });
}

function formatTable(headers, rows, rightAlignCols) {
  const widths = headers.map((h, i) => {
    let w = h.length;
    for (const row of rows) {
      const cell = String(row[i] ?? "");
      if (cell.length > w) w = cell.length;
    }
    return w;
  });

  const sep = "+" + widths.map((w) => "-".repeat(w + 2)).join("+") + "+";
  const renderRow = (cells) =>
    "|" +
    cells
      .map((cell, i) => {
        const text = String(cell ?? "");
        const pad = widths[i] - text.length;
        return rightAlignCols.has(i)
          ? " " + " ".repeat(pad) + text + " "
          : " " + text + " ".repeat(pad) + " ";
      })
      .join("|") +
    "|";

  const lines = [sep, renderRow(headers), sep];
  for (const row of rows) {
    lines.push(renderRow(row));
  }
  lines.push(sep);
  return lines.join("\n");
}

function formatInt(n) {
  return Number(n || 0).toLocaleString("en-US");
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const wallStart = Date.now();
  const runs = await Promise.all(AUDITORS.map((auditor) => runAuditor(auditor)));
  const wallClockMs = Date.now() - wallStart;

  const scorecard = [];
  const mergedAuditors = {};

  let totalNodesScanned = 0;
  let totalFindings = 0;
  let totalErrors = 0;
  let totalWarnings = 0;
  let totalInfo = 0;
  let sumAuditorMs = 0;
  let auditorsPassed = 0;
  let auditorsWarn = 0;
  let auditorsFailed = 0;
  let executionFailures = 0;

  for (const run of runs) {
    const { auditor, exitCode, durationMs, stdout, stderr, spawnError } = run;
    const reportPath = path.join(OUT_DIR, auditor.jsonFile);
    sumAuditorMs += durationMs;

    let parsed = null;
    let parseError = null;
    if (fs.existsSync(reportPath)) {
      try {
        parsed = JSON.parse(fs.readFileSync(reportPath, "utf8"));
      } catch (err) {
        parseError = err.message;
      }
    } else {
      parseError = `Missing output JSON: ${reportPath}`;
    }

    let metrics;
    if (parsed) {
      metrics = auditor.extract(parsed);
    } else {
      metrics = {
        nodesScanned: 0,
        scope: "unavailable",
        findings: 0,
        errors: 1,
        warnings: 0,
        info: 0,
        highlights: parseError || spawnError || "failed",
      };
    }

    const execFailed = exitCode !== 0 || Boolean(spawnError) || Boolean(parseError);
    if (execFailed) {
      executionFailures += 1;
    }

    let status;
    if (execFailed || metrics.errors > 0) {
      status = "FAIL";
      auditorsFailed += 1;
    } else if (metrics.warnings > 0) {
      status = "WARN";
      auditorsWarn += 1;
    } else {
      status = "PASS";
      auditorsPassed += 1;
    }

    totalNodesScanned += metrics.nodesScanned;
    totalFindings += metrics.findings;
    totalErrors += metrics.errors;
    totalWarnings += metrics.warnings;
    totalInfo += metrics.info;

    const row = {
      id: auditor.id,
      label: auditor.label,
      script: auditor.script,
      reportFile: auditor.jsonFile,
      exitCode,
      status,
      durationMs,
      nodesScanned: metrics.nodesScanned,
      scope: metrics.scope,
      findings: metrics.findings,
      errors: metrics.errors,
      warnings: metrics.warnings,
      info: metrics.info,
      highlights: metrics.highlights,
    };
    scorecard.push(row);

    mergedAuditors[auditor.id] = {
      script: auditor.script,
      reportPath,
      exitCode,
      durationMs,
      status,
      parseError,
      spawnError,
      metrics,
      stdoutLines: stdout ? stdout.trim().split(/\r?\n/).length : 0,
      stderr: stderr ? stderr.trim() : "",
      report: parsed,
    };
  }

  const parallelSpeedup =
    wallClockMs > 0 ? Number((sumAuditorMs / wallClockMs).toFixed(2)) : 1;

  const masterReport = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    repoRoot: REPO_ROOT,
    outputDir: OUT_DIR,
    wallClockMs,
    sumAuditorMs,
    parallelSpeedup,
    totals: {
      auditorsTotal: AUDITORS.length,
      auditorsPassed,
      auditorsWarn,
      auditorsFailed,
      executionFailures,
      nodesScanned: totalNodesScanned,
      findings: totalFindings,
      errors: totalErrors,
      warnings: totalWarnings,
      info: totalInfo,
    },
    scorecard,
    auditors: mergedAuditors,
  };

  fs.writeFileSync(
    MASTER_REPORT_PATH,
    JSON.stringify(masterReport, null, 2) + "\n",
    "utf8"
  );

  const headers = [
    "Auditor",
    "Status",
    "Nodes",
    "Scope",
    "Find",
    "Err",
    "Warn",
    "Info",
    "Time",
    "Key Metrics",
  ];
  const tableRows = scorecard.map((row) => [
    row.label,
    row.status,
    formatInt(row.nodesScanned),
    row.scope,
    formatInt(row.findings),
    formatInt(row.errors),
    formatInt(row.warnings),
    formatInt(row.info),
    `${row.durationMs}ms`,
    row.highlights,
  ]);
  tableRows.push([
    "TOTAL (5 auditors)",
    `${auditorsPassed}P/${auditorsWarn}W/${auditorsFailed}F`,
    formatInt(totalNodesScanned),
    "all 5 graphs",
    formatInt(totalFindings),
    formatInt(totalErrors),
    formatInt(totalWarnings),
    formatInt(totalInfo),
    `${wallClockMs}ms`,
    `sum=${sumAuditorMs}ms (${parallelSpeedup}x parallel)`,
  ]);

  const rightAlignCols = new Set([2, 4, 5, 6, 7, 8]);

  console.log("vibeOS Full Tree Audit Scorecard");
  console.log(formatTable(headers, tableRows, rightAlignCols));
  console.log(`Master report: ${MASTER_REPORT_PATH}`);
  console.log(
    `Totals: nodes=${formatInt(totalNodesScanned)}, findings=${formatInt(totalFindings)} ` +
      `(errors=${formatInt(totalErrors)}, warnings=${formatInt(totalWarnings)}, info=${formatInt(totalInfo)}), ` +
      `wall=${wallClockMs}ms (sum=${sumAuditorMs}ms, ${parallelSpeedup}x)`
  );

  if (executionFailures > 0) {
    for (const row of scorecard) {
      const entry = mergedAuditors[row.id];
      if (entry.exitCode !== 0 || entry.parseError || entry.spawnError) {
        console.error(
          `[ERROR] ${row.id}: exit=${entry.exitCode}` +
            (entry.parseError ? ` parseError=${entry.parseError}` : "") +
            (entry.spawnError ? ` spawnError=${entry.spawnError}` : "")
        );
        if (entry.stderr) {
          console.error(entry.stderr);
        }
      }
    }
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Fatal error in run-full-tree-audit:", err);
  process.exitCode = 1;
});
