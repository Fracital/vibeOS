#!/usr/bin/env node
// Verifies 1:1 porting progress against tooling/port-ledgers/*.json by scanning
// rust/crates/{vibe-win,vibe-box,vibe-wasm}/src/ for PORT-REF provenance tags
// and running a static Anti-Fake-Shortcut Audit.
//
// Usage:
//   node tooling/port-pipeline/verify-port.mjs
//   node tooling/port-pipeline/verify-port.mjs [--ledgers-dir=tooling/port-ledgers] [--out=/tmp/port-pipeline-report.json]

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_LEDGERS_DIR = resolve(ROOT, 'tooling/port-ledgers');
const DEFAULT_OUT_PATH = '/tmp/port-pipeline-report.json';

const SCAN_DIRS = [
	resolve(ROOT, 'rust/crates/vibe-win/src'),
	resolve(ROOT, 'rust/crates/vibe-box/src'),
	resolve(ROOT, 'rust/crates/vibe-wasm/src'),
];

function walkRsFiles(dir) {
	const out = [];
	if (!existsSync(dir)) return out;
	const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
	for (const ent of entries) {
		const full = join(dir, ent.name);
		if (ent.isDirectory()) {
			out.push(...walkRsFiles(full));
		} else if (ent.isFile() && extname(ent.name) === '.rs') {
			out.push(full);
		}
	}
	return out;
}

// Identify line ranges inside #[cfg(test)] blocks so the audit only flags production code
function findTestLineSet(lines) {
	const testLines = new Set();
	for (let i = 0; i < lines.length; i++) {
		if (/^\s*#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]/.test(lines[i])) {
			let depth = 0;
			let started = false;
			for (let j = i; j < lines.length; j++) {
				testLines.add(j + 1);
				const line = lines[j];
				for (let k = 0; k < line.length; k++) {
					if (line[k] === '{') {
						depth++;
						started = true;
					} else if (line[k] === '}') {
						depth--;
					}
				}
				if (started && depth <= 0) {
					i = j;
					break;
				}
				if (!started && line.includes(';')) {
					i = j;
					break;
				}
			}
		}
	}
	return testLines;
}

function scanRustSources(rsFiles) {
	// refs: Map<normalizedBinary, Array<{ binary, symbol, file, line }>>
	const refs = [];
	const auditFindings = [];

	const addFinding = (kind, severity, file, line, message, snippet) => {
		auditFindings.push({
			kind,
			severity,
			file,
			line,
			message,
			snippet: snippet.trim().slice(0, 140),
		});
	};

	const portRefRe = /PORT-REF:\s*([A-Za-z0-9_.-]+):([A-Za-z0-9_:~*.-]+)/g;

	for (const fullPath of rsFiles) {
		const relFile = relative(ROOT, fullPath);
		const raw = readFileSync(fullPath, 'utf8');
		const lines = raw.split(/\r?\n/);
		const testLines = findTestLineSet(lines);

		for (let i = 0; i < lines.length; i++) {
			const lineNum = i + 1;
			const line = lines[i];

			// 1. Provenance tags: PORT-REF: <binary>:<symbol> or PORT-REF: <binary>:<file>:<symbol>
			if (line.includes('PORT-REF:')) {
				for (const m of line.matchAll(portRefRe)) {
					const rawSym = m[2];
					const filePrefixMatch = rawSym.match(/^[^:]+\.(?:c|cpp|h|hpp|rc|dlg|mc|inl):(.+)$/i);
					refs.push({
						binary: m[1].toLowerCase(),
						symbol: filePrefixMatch ? filePrefixMatch[1] : rawSym,
						file: relFile,
						line: lineNum,
					});
				}
			}

			// Skip unit tests for static anti-fake-shortcut audit
			if (testLines.has(lineNum)) continue;

			const trimmed = line.trim();
			const isPureComment = trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*');

			// 2. Unimplemented menu items (PopupMenuItem::item/checked/radio wired to PopupMenuAction::NoOp)
			if (!isPureComment && /\bPopupMenuItem::(?:item|checked|radio|disabled)\b/.test(line) && /\bPopupMenuAction::NoOp\b/.test(line)) {
				const labelMatch = line.match(/"([^"]+)"/);
				const label = labelMatch ? labelMatch[1] : '<unknown>';
				addFinding(
					'noop_menu_item',
					'high',
					relFile,
					lineNum,
					`Menu item "${label}" is wired to PopupMenuAction::NoOp`,
					line,
				);
			}

			// 3. Help menu or Start menu Help entry redirecting to AboutWindows / WinVer
			if (!isPureComment && /\b(?:AboutWindows|WinVer)\b/.test(line)) {
				const windowStart = Math.max(0, i - 3);
				const ctx = lines.slice(windowStart, i + 1).join(' ');
				const hasHelpLabel = /"(?:Help|Help Topics|View Help|Help and Support[^"]*|Task Manager Help[^"]*)"/i.test(ctx);
				const hasAboutLabel = /"About\b/i.test(ctx);
				if (hasHelpLabel && !hasAboutLabel) {
					addFinding(
						'help_redirects_to_about',
						'high',
						relFile,
						lineNum,
						'Help entry redirects to AboutWindows/WinVer instead of Help viewer',
						line,
					);
				}
			}

			// 4. Search entry / taskbar search redirecting to RunDialog
			if (!isPureComment && /\bRunDialog\b/.test(line)) {
				const windowStart = Math.max(0, i - 3);
				const ctx = lines.slice(windowStart, i + 1).join(' ');
				const hasSearchCtx = /\b(?:SearchBox|SearchButton|SearchPill|StartSearch|TaskbarSearch|ClassicStartSubmenu::Search)\b|"(?:Search|Search\.\.\.|Find)"/i.test(ctx);
				const hasRunCtx = /"(?:Run|Run\.\.\.|New Task \(Run\.\.\.\))"/i.test(ctx);
				if (hasSearchCtx && !hasRunCtx) {
					addFinding(
						'search_redirects_to_run',
						'high',
						relFile,
						lineNum,
						'Search control redirects to RunDialog instead of real Search UI',
						line,
					);
				}
			}

			// 5. Empty UI match arms for Search/AllApps/Help hit targets
			if (
				!isPureComment &&
				/\b(?:SearchButton|SearchBox|AllAppsToggle|HelpButton|TaskViewButton)\b/.test(line) &&
				/=>\s*\{\s*\}\s*,?\s*$/.test(trimmed)
			) {
				addFinding(
					'empty_ui_match_arm',
					'medium',
					relFile,
					lineNum,
					'UI hit target handled by an empty no-op match arm',
					line,
				);
			}

			// 6. todo!() / unimplemented!() in non-test code
			if (!isPureComment && /\b(?:todo|unimplemented)!\s*\(/.test(line)) {
				addFinding(
					'unimplemented_macro',
					'high',
					relFile,
					lineNum,
					'Unimplemented todo!()/unimplemented!() macro in production code',
					line,
				);
			}
		}
	}

	return { refs, auditFindings };
}

function pct(done, total) {
	if (total === 0) return null;
	return Number(((done / total) * 100).toFixed(2));
}

function fmtPct(done, total) {
	if (total === 0) return '  n/a ';
	return `${((done / total) * 100).toFixed(1).padStart(5)}%`;
}

function evaluateLedger(ledger, allRefs) {
	const binLower = ledger.binary.toLowerCase();
	const binStem = binLower.replace(/\.(?:exe|dll|cpl)$/i, '');

	const matchingRefs = allRefs.filter((r) => r.binary === binLower || r.binary === binStem);

	// Deduplicate functions by name (a binary may have overloaded methods or multiple defs across subtools)
	const uniqueFuncs = new Map();
	for (const fn of ledger.functions || []) {
		if (!uniqueFuncs.has(fn.name)) {
			uniqueFuncs.set(fn.name, { ...fn, wmCount: 0, cmdCount: 0 });
		} else if (fn.isWndProc) {
			uniqueFuncs.get(fn.name).isWndProc = true;
		}
	}

	// Count WM_* and command handler weights per function for prioritization
	for (const wm of ledger.wmMessages || []) {
		for (const site of wm.sites || []) {
			if (site.handler && uniqueFuncs.has(site.handler)) {
				uniqueFuncs.get(site.handler).wmCount++;
			}
		}
	}
	for (const cmd of ledger.commandIds || []) {
		for (const site of cmd.sites || []) {
			if (site.handler && uniqueFuncs.has(site.handler)) {
				uniqueFuncs.get(site.handler).cmdCount++;
			}
		}
	}

	const wmSet = new Set((ledger.wmMessages || []).map((w) => w.message));
	const cmdSet = new Set((ledger.commandIds || []).map((c) => c.id));
	const dlgSet = new Set((ledger.resources?.dialogs || []).map((d) => d.id));
	const menuSet = new Set((ledger.resources?.menus || []).map((m) => m.id));

	// Build bare-name lookup for C++ `Class::Method` matching
	const bareToFull = new Map();
	for (const name of uniqueFuncs.keys()) {
		if (name.includes('::')) {
			const bare = name.split('::').pop();
			if (!bareToFull.has(bare)) bareToFull.set(bare, []);
			bareToFull.get(bare).push(name);
		}
	}

	const portedFuncs = new Set();
	const portedWms = new Set();
	const portedCmds = new Set();
	const portedResources = new Set();
	const danglingRefs = [];

	for (const ref of matchingRefs) {
		const sym = ref.symbol;
		let matched = false;
		if (uniqueFuncs.has(sym)) {
			portedFuncs.add(sym);
			matched = true;
		} else if (bareToFull.has(sym) && bareToFull.get(sym).length === 1) {
			portedFuncs.add(bareToFull.get(sym)[0]);
			matched = true;
		}
		if (wmSet.has(sym)) {
			portedWms.add(sym);
			matched = true;
		}
		if (cmdSet.has(sym)) {
			portedCmds.add(sym);
			matched = true;
		}
		if (dlgSet.has(sym) || menuSet.has(sym)) {
			portedResources.add(sym);
			matched = true;
		}
		if (!matched) {
			danglingRefs.push(ref);
		}
	}

	const allUniqueFuncs = [...uniqueFuncs.values()];
	const wndProcs = allUniqueFuncs.filter((f) => f.isWndProc);
	const portedWndProcs = wndProcs.filter((f) => portedFuncs.has(f.name));

	// Rank top unported WndProcs and functions to port next
	const unportedRanked = allUniqueFuncs
		.filter((f) => !portedFuncs.has(f.name))
		.sort((a, b) => {
			if (a.isWndProc !== b.isWndProc) return a.isWndProc ? -1 : 1;
			const scoreA = a.wmCount * 3 + a.cmdCount * 2 + (/^(?:w?WinMain|main|CmdMain|NPCommand)$/i.test(a.name) ? 50 : 0);
			const scoreB = b.wmCount * 3 + b.cmdCount * 2 + (/^(?:w?WinMain|main|CmdMain|NPCommand)$/i.test(b.name) ? 50 : 0);
			if (scoreB !== scoreA) return scoreB - scoreA;
			return a.name.localeCompare(b.name);
		});

	return {
		binary: ledger.binary,
		sourceKind: ledger.sourceKind,
		sourcePath: ledger.sourcePath,
		portRefsMatched: matchingRefs.length - danglingRefs.length,
		danglingRefs,
		functions: {
			ported: portedFuncs.size,
			total: allUniqueFuncs.length,
			coveragePct: pct(portedFuncs.size, allUniqueFuncs.length),
		},
		wndProcs: {
			ported: portedWndProcs.length,
			total: wndProcs.length,
			coveragePct: pct(portedWndProcs.length, wndProcs.length),
		},
		wmMessages: {
			ported: portedWms.size,
			total: wmSet.size,
			coveragePct: pct(portedWms.size, wmSet.size),
		},
		commandIds: {
			ported: portedCmds.size,
			total: cmdSet.size,
			coveragePct: pct(portedCmds.size, cmdSet.size),
		},
		resources: {
			dialogs: dlgSet.size,
			menus: menuSet.size,
			menuItems: ledger.summary?.menuItems ?? 0,
			portedResources: portedResources.size,
		},
		topNextTargets: unportedRanked.slice(0, 8).map((f) => ({
			name: f.name,
			file: f.file,
			line: f.line,
			isWndProc: f.isWndProc,
			wmCount: f.wmCount,
			cmdCount: f.cmdCount,
		})),
	};
}

function parseArgs(argv) {
	const opts = {
		ledgersDir: DEFAULT_LEDGERS_DIR,
		outPath: DEFAULT_OUT_PATH,
	};
	for (const arg of argv) {
		if (arg.startsWith('--ledgers-dir=')) opts.ledgersDir = resolve(arg.slice('--ledgers-dir='.length));
		else if (arg.startsWith('--out=')) opts.outPath = resolve(arg.slice('--out='.length));
	}
	return opts;
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (!existsSync(opts.ledgersDir)) {
		console.error(`Ledgers directory not found: ${opts.ledgersDir}`);
		console.error('Run `node tooling/port-pipeline/extract-ledger.mjs --nt51-core` first.');
		process.exit(1);
	}

	const ledgerFiles = readdirSync(opts.ledgersDir)
		.filter((f) => f.endsWith('.json'))
		.sort();

	if (ledgerFiles.length === 0) {
		console.error(`No ledger JSON files found in ${opts.ledgersDir}`);
		process.exit(1);
	}

	const rsFiles = SCAN_DIRS.flatMap((dir) => walkRsFiles(dir));
	const { refs, auditFindings } = scanRustSources(rsFiles);

	const binaries = [];
	const knownBinaries = new Set();

	for (const file of ledgerFiles) {
		const ledger = JSON.parse(readFileSync(join(opts.ledgersDir, file), 'utf8'));
		knownBinaries.add(ledger.binary.toLowerCase());
		knownBinaries.add(ledger.binary.toLowerCase().replace(/\.(?:exe|dll|cpl)$/i, ''));
		binaries.push(evaluateLedger(ledger, refs));
	}

	const unknownBinaryRefs = refs.filter((r) => !knownBinaries.has(r.binary));

	const auditByKind = {};
	for (const f of auditFindings) {
		auditByKind[f.kind] = (auditByKind[f.kind] || 0) + 1;
	}

	const totals = binaries.reduce(
		(acc, b) => {
			acc.functionsPorted += b.functions.ported;
			acc.functionsTotal += b.functions.total;
			acc.wndProcsPorted += b.wndProcs.ported;
			acc.wndProcsTotal += b.wndProcs.total;
			acc.wmPorted += b.wmMessages.ported;
			acc.wmTotal += b.wmMessages.total;
			acc.cmdPorted += b.commandIds.ported;
			acc.cmdTotal += b.commandIds.total;
			return acc;
		},
		{
			functionsPorted: 0,
			functionsTotal: 0,
			wndProcsPorted: 0,
			wndProcsTotal: 0,
			wmPorted: 0,
			wmTotal: 0,
			cmdPorted: 0,
			cmdTotal: 0,
		},
	);

	const report = {
		schemaVersion: 1,
		generatedAt: new Date().toISOString(),
		scannedRustFiles: rsFiles.length,
		totalPortRefsFound: refs.length,
		unknownBinaryRefs,
		totals: {
			functions: {
				ported: totals.functionsPorted,
				total: totals.functionsTotal,
				coveragePct: pct(totals.functionsPorted, totals.functionsTotal),
			},
			wndProcs: {
				ported: totals.wndProcsPorted,
				total: totals.wndProcsTotal,
				coveragePct: pct(totals.wndProcsPorted, totals.wndProcsTotal),
			},
			wmMessages: {
				ported: totals.wmPorted,
				total: totals.wmTotal,
				coveragePct: pct(totals.wmPorted, totals.wmTotal),
			},
			commandIds: {
				ported: totals.cmdPorted,
				total: totals.cmdTotal,
				coveragePct: pct(totals.cmdPorted, totals.cmdTotal),
			},
		},
		binaries,
		antiFakeShortcutAudit: {
			totalFindings: auditFindings.length,
			byKind: auditByKind,
			findings: auditFindings,
		},
	};

	writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

	// Print honest per-binary table
	console.log(`Scanned ${rsFiles.length} Rust files across vibe-win, vibe-box, vibe-wasm (${refs.length} PORT-REF tags found)`);
	console.log('');
	console.log('Binary         | Functions         | WndProcs        | WM_* Messages   | IDM/Cmd IDs     | Dlgs | Menus');
	console.log('---------------+-------------------+-----------------+-----------------+-----------------+------+------');
	for (const b of binaries) {
		const fnCol = `${String(b.functions.ported).padStart(4)}/${String(b.functions.total).padEnd(4)} (${fmtPct(b.functions.ported, b.functions.total)})`;
		const wpCol = `${String(b.wndProcs.ported).padStart(3)}/${String(b.wndProcs.total).padEnd(3)} (${fmtPct(b.wndProcs.ported, b.wndProcs.total)})`;
		const wmCol = `${String(b.wmMessages.ported).padStart(3)}/${String(b.wmMessages.total).padEnd(3)} (${fmtPct(b.wmMessages.ported, b.wmMessages.total)})`;
		const cmCol = `${String(b.commandIds.ported).padStart(3)}/${String(b.commandIds.total).padEnd(3)} (${fmtPct(b.commandIds.ported, b.commandIds.total)})`;
		console.log(
			`${b.binary.padEnd(14)} | ${fnCol} | ${wpCol} | ${wmCol} | ${cmCol} | ${String(b.resources.dialogs).padStart(4)} | ${String(b.resources.menus).padStart(5)}`,
		);
	}
	console.log('---------------+-------------------+-----------------+-----------------+-----------------+------+------');
	const totFn = `${String(totals.functionsPorted).padStart(4)}/${String(totals.functionsTotal).padEnd(4)} (${fmtPct(totals.functionsPorted, totals.functionsTotal)})`;
	const totWp = `${String(totals.wndProcsPorted).padStart(3)}/${String(totals.wndProcsTotal).padEnd(3)} (${fmtPct(totals.wndProcsPorted, totals.wndProcsTotal)})`;
	const totWm = `${String(totals.wmPorted).padStart(3)}/${String(totals.wmTotal).padEnd(3)} (${fmtPct(totals.wmPorted, totals.wmTotal)})`;
	const totCm = `${String(totals.cmdPorted).padStart(3)}/${String(totals.cmdTotal).padEnd(3)} (${fmtPct(totals.cmdPorted, totals.cmdTotal)})`;
	console.log(`${'TOTAL'.padEnd(14)} | ${totFn} | ${totWp} | ${totWm} | ${totCm} |      |`);

	console.log('');
	console.log('Top unported WndProcs / functions to port next:');
	for (const b of binaries) {
		const top = b.topNextTargets
			.slice(0, 5)
			.map((t) => `${t.name}${t.isWndProc ? '[WndProc]' : ''}(${t.file}:${t.line}, wm=${t.wmCount}, cmd=${t.cmdCount})`)
			.join(', ');
		console.log(`  ${b.binary.padEnd(13)} ${top}`);
	}

	console.log('');
	console.log(`Anti-Fake-Shortcut Audit: ${auditFindings.length} findings`);
	for (const [kind, count] of Object.entries(auditByKind).sort((a, b) => b[1] - a[1])) {
		console.log(`  - ${kind}: ${count}`);
	}
	for (const f of auditFindings.slice(0, 12)) {
		console.log(`    [${f.kind}] ${f.file}:${f.line} -> ${f.message}`);
	}
	if (auditFindings.length > 12) {
		console.log(`    ... and ${auditFindings.length - 12} more (full list in ${opts.outPath})`);
	}
	console.log('');
	console.log(`Report written to ${opts.outPath}`);
}

main();
