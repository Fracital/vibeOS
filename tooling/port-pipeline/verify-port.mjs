#!/usr/bin/env node
// Verifies 1:1 porting progress against tooling/port-ledgers/*.json by scanning
// rust/crates/{vibe-win,vibe-box,vibe-wasm}/src/ for PORT-REF provenance tags
// and running a static Anti-Fake-Shortcut Audit.
//
// Usage:
//   node tooling/port-pipeline/verify-port.mjs
//   node tooling/port-pipeline/verify-port.mjs [--ledgers-dir=tooling/port-ledgers] [--out=/tmp/port-pipeline-report.json]
//   node tooling/port-pipeline/verify-port.mjs [--cfg-report=path/to/cfg-report.json] [--diff-oracle path/to/trace.json]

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
	// unverifiedCommentRefs: legacy comment-only PORT-REF hits (informational only, never standalone verified proof)
	const unverifiedCommentRefs = [];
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

			// 1. Legacy provenance tags: PORT-REF: <binary>:<symbol> or PORT-REF: <binary>:<file>:<symbol>
			// Comment-only tags are recorded as unverifiedCommentRefs and are NEVER standalone verified proof.
			if (line.includes('PORT-REF:')) {
				for (const m of line.matchAll(portRefRe)) {
					const rawSym = m[2];
					const filePrefixMatch = rawSym.match(/^[^:]+\.(?:c|cpp|h|hpp|rc|dlg|mc|inl):(.+)$/i);
					unverifiedCommentRefs.push({
						binary: m[1].toLowerCase(),
						symbol: filePrefixMatch ? filePrefixMatch[1] : rawSym,
						file: relFile,
						line: lineNum,
						verified: false,
						reason: 'comment_only_port_ref',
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

	return { unverifiedCommentRefs, auditFindings };
}

const SHA256_RE = /^[0-9a-f]{64}$/i;
const HEX_ADDR_RE = /^0x[0-9a-f]+$/i;
const HEX_HASH_RE = /^(?:0x)?[0-9a-f]+$/i;
const HEX_BYTES_RE = /^(?:0x)?[0-9a-f]+$/i;

function isValidAddrOrNum(val) {
	if (typeof val === 'number') return Number.isFinite(val) && val >= 0;
	if (typeof val === 'string') return HEX_ADDR_RE.test(val.trim());
	return false;
}

function getPeSha256(ledger) {
	const candidate = ledger?.sha256 ?? ledger?.pe?.sha256 ?? ledger?.provenance?.sha256 ?? null;
	if (typeof candidate === 'string' && SHA256_RE.test(candidate.trim())) {
		return candidate.trim().toLowerCase();
	}
	return null;
}

function hasFunctionIdaCfgReceipt(fn) {
	if (!fn || typeof fn !== 'object') return false;
	const hasVa = fn.va !== undefined && fn.va !== null;
	const hasSize = fn.size !== undefined && fn.size !== null;
	const cfgHash = fn.cfg_hash ?? fn.cfgHash;
	const hasCfgHash = typeof cfgHash === 'string' && HEX_HASH_RE.test(cfgHash.trim());
	return hasVa && hasSize && hasCfgHash;
}

function evaluateLedgerProvenance(ledger) {
	const peSha256 = getPeSha256(ledger);
	const hasPeSha256 = peSha256 !== null;
	const idaAttached = Boolean(ledger?.idaAttached);
	const funcs = Array.isArray(ledger?.functions) ? ledger.functions : [];
	let idaCfgReceiptCount = 0;
	for (const fn of funcs) {
		if (hasFunctionIdaCfgReceipt(fn)) idaCfgReceiptCount++;
	}

	const receiptObj = ledger?.idaReceipt ?? ledger?.idaCfg ?? null;
	const hasTopLevelReceipt =
		Boolean(receiptObj && typeof receiptObj === 'object') &&
		typeof (receiptObj.cfg_hash ?? receiptObj.cfgHash) === 'string' &&
		HEX_HASH_RE.test(String(receiptObj.cfg_hash ?? receiptObj.cfgHash).trim());

	const hasIdaCfgReceipt = idaAttached && (idaCfgReceiptCount > 0 || hasTopLevelReceipt);
	const reasons = [];
	if (!hasPeSha256) reasons.push('missing_pe_sha256');
	if (!idaAttached) reasons.push('missing_ida_attachment');
	if (!hasIdaCfgReceipt) reasons.push('missing_ida_cfg_receipt');

	return {
		peSha256,
		hasPeSha256,
		idaAttached,
		hasIdaCfgReceipt,
		idaCfgReceiptCount,
		provenanceVerified: hasPeSha256 && hasIdaCfgReceipt,
		reasons,
	};
}

function findTruncatedByLimit(node, sourceLabel, path = '$', out = []) {
	if (!node || typeof node !== 'object') return out;
	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++) {
			findTruncatedByLimit(node[i], sourceLabel, `${path}[${i}]`, out);
		}
		return out;
	}
	if (node.truncated_by_limit === true) {
		out.push({
			source: sourceLabel,
			path,
			name: node.name ?? node.binary ?? null,
			message: 'CFG lift report has truncated_by_limit === true',
		});
	}
	for (const [k, v] of Object.entries(node)) {
		if (v && typeof v === 'object') {
			findTruncatedByLimit(v, sourceLabel, `${path}.${k}`, out);
		}
	}
	return out;
}

function validateOracleTraceV1(tracePath) {
	if (!existsSync(tracePath)) {
		return {
			tracePath,
			schemaVersion: 1,
			valid: false,
			entryCount: 0,
			errorCount: 1,
			errors: [`Oracle trace file not found: ${tracePath}`],
		};
	}

	let parsed;
	try {
		parsed = JSON.parse(readFileSync(tracePath, 'utf8'));
	} catch (err) {
		return {
			tracePath,
			schemaVersion: 1,
			valid: false,
			entryCount: 0,
			errorCount: 1,
			errors: [`Invalid JSON in oracle trace ${tracePath}: ${err.message}`],
		};
	}

	let entries;
	if (Array.isArray(parsed)) {
		entries = parsed;
	} else if (parsed && typeof parsed === 'object') {
		if (Array.isArray(parsed.entries)) entries = parsed.entries;
		else if (Array.isArray(parsed.trace)) entries = parsed.trace;
		else if (Array.isArray(parsed.traces)) entries = parsed.traces;
		else if (Array.isArray(parsed.events)) entries = parsed.events;
		else entries = [parsed];
	} else {
		return {
			tracePath,
			schemaVersion: 1,
			valid: false,
			entryCount: 0,
			errorCount: 1,
			errors: ['Oracle trace root must be a JSON object or array of trace entries'],
		};
	}

	const errors = [];
	if (entries.length === 0) {
		errors.push('Oracle trace contains zero entries');
	}

	for (let i = 0; i < entries.length; i++) {
		const e = entries[i];
		const prefix = `entry[${i}]`;
		if (!e || typeof e !== 'object' || Array.isArray(e)) {
			errors.push(`${prefix}: must be an object`);
			continue;
		}
		if (!isValidAddrOrNum(e.pc)) {
			errors.push(`${prefix}: missing or invalid pc (expected non-negative number or 0x hex string)`);
		}
		if (typeof e.thunk !== 'string' || e.thunk.trim().length === 0) {
			errors.push(`${prefix}: missing or invalid thunk (expected non-empty string)`);
		}
		if (!Array.isArray(e.args) || e.args.length !== 6) {
			errors.push(`${prefix}: missing or invalid args (expected array of length 6)`);
		}
		if (e.ret === undefined || e.ret === null) {
			errors.push(`${prefix}: missing ret`);
		}
		if (!Array.isArray(e.out_mem_deltas)) {
			errors.push(`${prefix}: missing or invalid out_mem_deltas (expected array of { addr, hex })`);
		} else {
			for (let j = 0; j < e.out_mem_deltas.length; j++) {
				const d = e.out_mem_deltas[j];
				const dPrefix = `${prefix}.out_mem_deltas[${j}]`;
				if (!d || typeof d !== 'object' || Array.isArray(d)) {
					errors.push(`${dPrefix}: must be an object with { addr, hex }`);
					continue;
				}
				if (!isValidAddrOrNum(d.addr)) {
					errors.push(`${dPrefix}: missing or invalid addr (expected non-negative number or 0x hex string)`);
				}
				if (typeof d.hex !== 'string') {
					errors.push(`${dPrefix}: missing or invalid hex (expected even-length hex string)`);
				} else {
					const rawHex = d.hex.trim().replace(/^0x/i, '');
					if (!HEX_BYTES_RE.test(rawHex) || rawHex.length % 2 !== 0) {
						errors.push(`${dPrefix}: invalid hex bytes "${d.hex}" (expected even-length hex string)`);
					}
				}
			}
		}
		if (typeof e.cpu_post_hash !== 'string' || !HEX_HASH_RE.test(e.cpu_post_hash.trim())) {
			errors.push(`${prefix}: missing or invalid cpu_post_hash (expected non-empty hex string)`);
		}
	}

	return {
		tracePath,
		schemaVersion: 1,
		valid: errors.length === 0,
		entryCount: entries.length,
		errorCount: errors.length,
		errors,
	};
}

function pct(done, total) {
	if (total === 0) return null;
	return Number(((done / total) * 100).toFixed(2));
}

function fmtPct(done, total) {
	if (total === 0) return '  n/a ';
	return `${((done / total) * 100).toFixed(1).padStart(5)}%`;
}

function evaluateLedger(ledger, allCommentRefs) {
	const binLower = ledger.binary.toLowerCase();
	const binStem = binLower.replace(/\.(?:exe|dll|cpl)$/i, '');

	const provenance = evaluateLedgerProvenance(ledger);
	const matchingCommentRefs = allCommentRefs.filter((r) => r.binary === binLower || r.binary === binStem);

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

	const commentMatchedFuncs = new Set();
	const commentMatchedWms = new Set();
	const commentMatchedCmds = new Set();
	const commentMatchedResources = new Set();
	const danglingCommentRefs = [];

	for (const ref of matchingCommentRefs) {
		const sym = ref.symbol;
		let matched = false;
		if (uniqueFuncs.has(sym)) {
			commentMatchedFuncs.add(sym);
			matched = true;
		} else if (bareToFull.has(sym) && bareToFull.get(sym).length === 1) {
			commentMatchedFuncs.add(bareToFull.get(sym)[0]);
			matched = true;
		}
		if (wmSet.has(sym)) {
			commentMatchedWms.add(sym);
			matched = true;
		}
		if (cmdSet.has(sym)) {
			commentMatchedCmds.add(sym);
			matched = true;
		}
		if (dlgSet.has(sym) || menuSet.has(sym)) {
			commentMatchedResources.add(sym);
			matched = true;
		}
		if (!matched) {
			danglingCommentRefs.push(ref);
		}
	}

	// Comment-only PORT-REF tags are NEVER accepted as standalone verified proof.
	// Only credit verified counts when the ledger carries matching PE sha256 + IDA CFG receipt metadata.
	const verifiedFuncs = provenance.provenanceVerified ? commentMatchedFuncs : new Set();
	const verifiedWms = provenance.provenanceVerified ? commentMatchedWms : new Set();
	const verifiedCmds = provenance.provenanceVerified ? commentMatchedCmds : new Set();
	const verifiedResources = provenance.provenanceVerified ? commentMatchedResources : new Set();

	const allUniqueFuncs = [...uniqueFuncs.values()];
	const wndProcs = allUniqueFuncs.filter((f) => f.isWndProc);
	const verifiedWndProcs = wndProcs.filter((f) => verifiedFuncs.has(f.name));

	// Rank top unported WndProcs and functions to port next
	const unportedRanked = allUniqueFuncs
		.filter((f) => !verifiedFuncs.has(f.name))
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
		provenance,
		portRefsMatched: verifiedFuncs.size + verifiedWms.size + verifiedCmds.size + verifiedResources.size,
		unverifiedCommentRefsMatched: matchingCommentRefs.length - danglingCommentRefs.length,
		danglingRefs: danglingCommentRefs,
		functions: {
			ported: verifiedFuncs.size,
			unverifiedCommentRefCount: commentMatchedFuncs.size,
			total: allUniqueFuncs.length,
			coveragePct: pct(verifiedFuncs.size, allUniqueFuncs.length),
		},
		wndProcs: {
			ported: verifiedWndProcs.length,
			total: wndProcs.length,
			coveragePct: pct(verifiedWndProcs.length, wndProcs.length),
		},
		wmMessages: {
			ported: verifiedWms.size,
			unverifiedCommentRefCount: commentMatchedWms.size,
			total: wmSet.size,
			coveragePct: pct(verifiedWms.size, wmSet.size),
		},
		commandIds: {
			ported: verifiedCmds.size,
			unverifiedCommentRefCount: commentMatchedCmds.size,
			total: cmdSet.size,
			coveragePct: pct(verifiedCmds.size, cmdSet.size),
		},
		resources: {
			dialogs: dlgSet.size,
			menus: menuSet.size,
			menuItems: ledger.summary?.menuItems ?? 0,
			portedResources: verifiedResources.size,
			unverifiedCommentRefResources: commentMatchedResources.size,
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
		diffOraclePath: null,
		cfgReportPaths: [],
		recursive: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg.startsWith('--ledgers-dir=')) opts.ledgersDir = resolve(arg.slice('--ledgers-dir='.length));
		else if (arg === '--ledgers-dir' && argv[i + 1]) opts.ledgersDir = resolve(argv[++i]);
		else if (arg.startsWith('--ledgers=')) opts.ledgersDir = resolve(arg.slice('--ledgers='.length));
		else if (arg === '--ledgers' && argv[i + 1]) opts.ledgersDir = resolve(argv[++i]);
		else if (arg === '--recursive' || arg === '-r') opts.recursive = true;
		else if (arg.startsWith('--out=')) opts.outPath = resolve(arg.slice('--out='.length));
		else if (arg === '--out' && argv[i + 1]) opts.outPath = resolve(argv[++i]);
		else if (arg.startsWith('--diff-oracle=')) opts.diffOraclePath = resolve(arg.slice('--diff-oracle='.length));
		else if (arg === '--diff-oracle' && argv[i + 1]) opts.diffOraclePath = resolve(argv[++i]);
		else if (arg.startsWith('--cfg-report=')) opts.cfgReportPaths.push(resolve(arg.slice('--cfg-report='.length)));
		else if (arg === '--cfg-report' && argv[i + 1]) opts.cfgReportPaths.push(resolve(argv[++i]));
	}
	return opts;
}

const METADATA_JSON_NAMES = new Set(['index.json', 'summary.json']);

function collectLedgerFiles(dir, recursive) {
	const out = [];
	const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
	for (const ent of entries) {
		const full = join(dir, ent.name);
		if (ent.isDirectory() && recursive) {
			out.push(...collectLedgerFiles(full, true));
		} else if (ent.isFile() && ent.name.endsWith('.json')) {
			out.push(full);
		}
	}
	return out;
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (!existsSync(opts.ledgersDir)) {
		console.error(`Ledgers directory not found: ${opts.ledgersDir}`);
		console.error('Run `node tooling/port-pipeline/extract-ledger.mjs --nt51-core` first.');
		process.exit(1);
	}

	const ledgerFiles = collectLedgerFiles(opts.ledgersDir, opts.recursive);

	if (ledgerFiles.length === 0) {
		console.error(`No ledger JSON files found in ${opts.ledgersDir}`);
		process.exit(1);
	}

	const rsFiles = SCAN_DIRS.flatMap((dir) => walkRsFiles(dir));
	const { unverifiedCommentRefs, auditFindings } = scanRustSources(rsFiles);

	const binaries = [];
	const knownBinaries = new Set();
	const truncationViolations = [];
	const skippedFiles = [];

	for (const ledgerPath of ledgerFiles) {
		const baseName = relative(opts.ledgersDir, ledgerPath).split(/[\\/]/).pop().toLowerCase();
		if (METADATA_JSON_NAMES.has(baseName)) {
			skippedFiles.push(relative(ROOT, ledgerPath));
			continue;
		}
		const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
		if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger) || typeof ledger.binary !== 'string' || !ledger.binary.trim()) {
			skippedFiles.push(relative(ROOT, ledgerPath));
			continue;
		}
		knownBinaries.add(ledger.binary.toLowerCase());
		knownBinaries.add(ledger.binary.toLowerCase().replace(/\.(?:exe|dll|cpl)$/i, ''));
		findTruncatedByLimit(ledger, relative(ROOT, ledgerPath), '$', truncationViolations);
		binaries.push(evaluateLedger(ledger, unverifiedCommentRefs));
	}

	for (const cfgPath of opts.cfgReportPaths) {
		if (!existsSync(cfgPath)) {
			truncationViolations.push({
				source: cfgPath,
				path: '$',
				name: null,
				message: `CFG report file not found: ${cfgPath}`,
			});
			continue;
		}
		const cfgReport = JSON.parse(readFileSync(cfgPath, 'utf8'));
		findTruncatedByLimit(cfgReport, cfgPath, '$', truncationViolations);
	}

	const diffOracle = opts.diffOraclePath ? validateOracleTraceV1(opts.diffOraclePath) : null;

	const unknownBinaryRefs = unverifiedCommentRefs.filter((r) => !knownBinaries.has(r.binary));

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
			acc.provenanceVerifiedBinaries += b.provenance.provenanceVerified ? 1 : 0;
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
			provenanceVerifiedBinaries: 0,
		},
	);

	const report = {
		schemaVersion: 2,
		generatedAt: new Date().toISOString(),
		scannedRustFiles: rsFiles.length,
		totalUnverifiedCommentRefs: unverifiedCommentRefs.length,
		unverifiedCommentRefs,
		unknownBinaryRefs,
		truncatedByLimit: {
			count: truncationViolations.length,
			violations: truncationViolations,
		},
		diffOracle,
		totals: {
			provenanceVerifiedBinaries: totals.provenanceVerifiedBinaries,
			totalBinaries: binaries.length,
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
	console.log(
		`Scanned ${rsFiles.length} Rust files across vibe-win, vibe-box, vibe-wasm ` +
		`(${unverifiedCommentRefs.length} unverified comment-only PORT-REF tags; ` +
		`${totals.provenanceVerifiedBinaries}/${binaries.length} ledgers provenance-verified)`,
	);
	console.log('');
	console.log('Binary         | Prov | Functions         | WndProcs        | WM_* Messages   | IDM/Cmd IDs     | Dlgs | Menus | CommentRefs');
	console.log('---------------+------+-------------------+-----------------+-----------------+-----------------+------+-------+------------');
	for (const b of binaries) {
		const provCol = b.provenance.provenanceVerified ? ' OK ' : ' NO ';
		const fnCol = `${String(b.functions.ported).padStart(4)}/${String(b.functions.total).padEnd(4)} (${fmtPct(b.functions.ported, b.functions.total)})`;
		const wpCol = `${String(b.wndProcs.ported).padStart(3)}/${String(b.wndProcs.total).padEnd(3)} (${fmtPct(b.wndProcs.ported, b.wndProcs.total)})`;
		const wmCol = `${String(b.wmMessages.ported).padStart(3)}/${String(b.wmMessages.total).padEnd(3)} (${fmtPct(b.wmMessages.ported, b.wmMessages.total)})`;
		const cmCol = `${String(b.commandIds.ported).padStart(3)}/${String(b.commandIds.total).padEnd(3)} (${fmtPct(b.commandIds.ported, b.commandIds.total)})`;
		const refCol = String(b.unverifiedCommentRefsMatched).padStart(11);
		console.log(
			`${b.binary.padEnd(14)} | ${provCol} | ${fnCol} | ${wpCol} | ${wmCol} | ${cmCol} | ${String(b.resources.dialogs).padStart(4)} | ${String(b.resources.menus).padStart(5)} | ${refCol}`,
		);
	}
	console.log('---------------+------+-------------------+-----------------+-----------------+-----------------+------+-------+------------');
	const totProv = `${totals.provenanceVerifiedBinaries}/${binaries.length}`.padStart(4);
	const totFn = `${String(totals.functionsPorted).padStart(4)}/${String(totals.functionsTotal).padEnd(4)} (${fmtPct(totals.functionsPorted, totals.functionsTotal)})`;
	const totWp = `${String(totals.wndProcsPorted).padStart(3)}/${String(totals.wndProcsTotal).padEnd(3)} (${fmtPct(totals.wndProcsPorted, totals.wndProcsTotal)})`;
	const totWm = `${String(totals.wmPorted).padStart(3)}/${String(totals.wmTotal).padEnd(3)} (${fmtPct(totals.wmPorted, totals.wmTotal)})`;
	const totCm = `${String(totals.cmdPorted).padStart(3)}/${String(totals.cmdTotal).padEnd(3)} (${fmtPct(totals.cmdPorted, totals.cmdTotal)})`;
	console.log(`${'TOTAL'.padEnd(14)} | ${totProv} | ${totFn} | ${totWp} | ${totWm} | ${totCm} |      |       | ${String(unverifiedCommentRefs.length).padStart(11)}`);

	console.log('');
	console.log('Top unported WndProcs / functions to port next:');
	for (const b of binaries) {
		const top = b.topNextTargets
			.slice(0, 5)
			.map((t) => `${t.name}${t.isWndProc ? '[WndProc]' : ''}(${t.file}:${t.line}, wm=${t.wmCount}, cmd=${t.cmdCount})`)
			.join(', ');
		console.log(`  ${b.binary.padEnd(13)} ${top}`);
	}

	let hardFailed = false;
	if (truncationViolations.length > 0) {
		hardFailed = true;
		console.error('');
		console.error(`[FAIL] CFG truncation detected (${truncationViolations.length} truncated_by_limit === true violations):`);
		for (const v of truncationViolations.slice(0, 12)) {
			console.error(`  - ${v.source} ${v.path}${v.name ? ` (${v.name})` : ''}: ${v.message}`);
		}
	}

	if (diffOracle) {
		console.log('');
		if (diffOracle.valid) {
			console.log(`[PASS] Oracle Trace Schema v1 valid (${diffOracle.entryCount} entries) -> ${diffOracle.tracePath}`);
		} else {
			hardFailed = true;
			console.error(`[FAIL] Oracle Trace Schema v1 invalid (${diffOracle.errorCount} errors) -> ${diffOracle.tracePath}`);
			for (const err of diffOracle.errors.slice(0, 12)) {
				console.error(`  - ${err}`);
			}
		}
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

	if (hardFailed) {
		process.exit(1);
	}
}

main();
