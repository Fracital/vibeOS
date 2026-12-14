#!/usr/bin/env node
/**
 * Bandwidth Hog Auditor & Per-Windows-App Benchmark Suite
 *
 * Part 1: Static + quantitative bandwidth audit across src/dom/vibebox/,
 *         rust/crates/vibe-wasm/src/native_win.rs,
 *         rust/crates/vibe-box/src/native_win_engine.rs, and public/.
 * Part 2: Live per-Windows-app benchmarks via /home/dev/.local/bin/vibebox
 *         using --engine=native --frames 10 --perf.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const VIBEBOX_BIN = '/home/dev/.local/bin/vibebox';
const OUTPUT_DIR = '/tmp/vibeos-tree-audit';
const OUTPUT_JSON = path.join(OUTPUT_DIR, 'bandwidth-and-app-benchmarks.json');

const DEFAULT_WIDTH = 1024;
const DEFAULT_HEIGHT = 768;
const FRAME_BYTES = DEFAULT_WIDTH * DEFAULT_HEIGHT * 4; // 3,145,728 bytes (3.146 MB)
const DEFAULT_FPS = 60;
const CF_PAGES_LIMIT_BYTES = 25 * 1024 * 1024;

function relPath(absPath) {
	return path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
}

function listFilesRecursive(dir, filterFn = null) {
	const out = [];
	if (!fs.existsSync(dir)) return out;
	const stack = [dir];
	while (stack.length > 0) {
		const cur = stack.pop();
		let entries;
		try {
			entries = fs.readdirSync(cur, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const ent of entries) {
			const full = path.join(cur, ent.name);
			if (ent.isDirectory()) {
				stack.push(full);
			} else if (ent.isFile()) {
				if (!filterFn || filterFn(full, ent.name)) {
					out.push(full);
				}
			}
		}
	}
	out.sort();
	return out;
}

function countTopLevelArgs(argStr) {
	let depth = 0;
	let inStr = null;
	let escaped = false;
	let count = 0;
	let hasToken = false;
	for (let i = 0; i < argStr.length; i++) {
		const ch = argStr[i];
		if (inStr) {
			if (escaped) {
				escaped = false;
			} else if (ch === '\\') {
				escaped = true;
			} else if (ch === inStr) {
				inStr = null;
			}
			continue;
		}
		if (ch === "'" || ch === '"' || ch === '`') {
			inStr = ch;
			hasToken = true;
			continue;
		}
		if (ch === '(' || ch === '[' || ch === '{') {
			depth++;
			hasToken = true;
		} else if (ch === ')' || ch === ']' || ch === '}') {
			depth = Math.max(0, depth - 1);
		} else if (ch === ',' && depth === 0) {
			count++;
			hasToken = false;
		} else if (!/\s/.test(ch)) {
			hasToken = true;
		}
	}
	if (hasToken || count > 0) count++;
	return count;
}

function extractCallArgs(line, callIdx) {
	const openIdx = line.indexOf('(', callIdx);
	if (openIdx === -1) return '';
	let depth = 0;
	let inStr = null;
	let escaped = false;
	for (let i = openIdx; i < line.length; i++) {
		const ch = line[i];
		if (inStr) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === inStr) inStr = null;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === '`') {
			inStr = ch;
			continue;
		}
		if (ch === '(') depth++;
		else if (ch === ')') {
			depth--;
			if (depth === 0) return line.slice(openIdx + 1, i);
		}
	}
	return line.slice(openIdx + 1);
}

function findEnclosingTsMethod(lines, lineIdx) {
	for (let i = lineIdx; i >= Math.max(0, lineIdx - 120); i--) {
		const m = lines[i].match(
			/^\s*(?:(?:private|public|protected|static|async|export)\s+)*(?:function\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^=>{]+)?\{/
		);
		if (m && !['if', 'for', 'while', 'switch', 'catch'].includes(m[1])) {
			return m[1];
		}
	}
	return '<top-level>';
}

// ============================================================================
// PART 1.1: Canvas / WASM Pixel Upload Bandwidth Audit
// ============================================================================
function auditCanvasPixelBandwidth() {
	const dir = path.join(REPO_ROOT, 'src/dom/vibebox');
	const tsFiles = listFilesRecursive(dir, (full, name) => name.endsWith('.ts') && !name.includes('.test.'));
	const findings = [];

	for (const file of tsFiles) {
		const src = fs.readFileSync(file, 'utf8');
		const lines = src.split(/\r?\n/);
		const rel = relPath(file);

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const trimmed = line.trim();
			if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

			const fnName = findEnclosingTsMethod(lines, i);
			const isHotPaintFn = /paint|render|composite|frame|flush|draw|tick|loop|blit|present|seamless/i.test(fnName);

			// 1. putImageData without dirty-rect args (3 args instead of 7)
			const putIdx = line.indexOf('putImageData(');
			if (putIdx !== -1) {
				const argsStr = extractCallArgs(line, putIdx);
				const argCount = countTopLevelArgs(argsStr);
				if (argCount <= 3) {
					const isCursor = /cursor/i.test(rel) || /cursor|halo/i.test(fnName);
					const isSplash = /splash/i.test(rel);
					const frameBytes = isCursor ? 64 * 64 * 4 : isSplash ? 640 * 480 * 4 : FRAME_BYTES;
					const hz = isCursor ? 5 : isSplash ? 30 : isHotPaintFn ? DEFAULT_FPS : 15;
					const mbPerSec = (frameBytes * hz) / 1e6;
					findings.push({
						category: 'canvas-upload',
						kind: 'full-frame-putImageData',
						file: rel,
						line: i + 1,
						functionName: fnName,
						code: trimmed.slice(0, 140),
						estimatedBytesPerCall: frameBytes,
						estimatedHz: hz,
						wastedMBps: Number(mbPerSec.toFixed(2)),
						note: `putImageData called with ${argCount} args (no dirty rect); uploads full surface`,
					});
				}
			}

			// 2. Per-frame ImageData / Uint8ClampedArray allocation inside paint paths
			if (/new\s+ImageData\s*\(|createImageData\s*\(/.test(line)) {
				const isCursor = /cursor/i.test(rel) || /cursor|halo/i.test(fnName);
				const isResizeGuarded =
					/sizeChanged|!==\s*(width|height|this\.width|this\.height)|if\s*\(\s*!.*imageData/i.test(
						lines.slice(Math.max(0, i - 4), i + 1).join(' ')
					);
				if (!isResizeGuarded && isHotPaintFn) {
					const frameBytes = isCursor ? 64 * 64 * 4 : FRAME_BYTES;
					const hz = isCursor ? 5 : DEFAULT_FPS;
					const mbPerSec = (frameBytes * hz) / 1e6;
					findings.push({
						category: 'canvas-upload',
						kind: 'per-frame-imageData-alloc',
						file: rel,
						line: i + 1,
						functionName: fnName,
						code: trimmed.slice(0, 140),
						estimatedBytesPerCall: frameBytes,
						estimatedHz: hz,
						wastedMBps: Number(mbPerSec.toFixed(2)),
						note: 'Allocates new ImageData inside hot paint path without reuse guard',
					});
				}
			}

			// 3. Per-frame full-framebuffer Uint8ClampedArray copy from WASM memory
			if (/new\s+Uint8ClampedArray\s*\(\s*bytes\s*\)/.test(line) && isHotPaintFn) {
				const mbPerSec = (FRAME_BYTES * DEFAULT_FPS) / 1e6;
				findings.push({
					category: 'canvas-upload',
					kind: 'per-frame-wasm-fb-copy',
					file: rel,
					line: i + 1,
					functionName: fnName,
					code: trimmed.slice(0, 140),
					estimatedBytesPerCall: FRAME_BYTES,
					estimatedHz: DEFAULT_FPS,
					wastedMBps: Number(mbPerSec.toFixed(2)),
					note: 'Allocates and copies entire WASM RGBA framebuffer into fresh Uint8ClampedArray every paint',
				});
			}

			// 4. Unthrottled self-rescheduling requestAnimationFrame loops
			if (/requestAnimationFrame\s*\(/.test(line)) {
				const bodySlice = lines.slice(i, Math.min(lines.length, i + 30)).join('\n');
				const selfReschedules =
					fnName !== '<top-level>' &&
					new RegExp(`\\b${fnName}\\s*\\(`).test(bodySlice) &&
					!/setTimeout/.test(bodySlice);
				if (selfReschedules) {
					const hasDirtyCheck = /!==\s*0|dirty|pending/i.test(bodySlice);
					const overheadBytes = hasDirtyCheck ? 4096 : FRAME_BYTES;
					const mbPerSec = (overheadBytes * DEFAULT_FPS) / 1e6;
					findings.push({
						category: 'canvas-upload',
						kind: 'unthrottled-raf-loop',
						file: rel,
						line: i + 1,
						functionName: fnName,
						code: trimmed.slice(0, 140),
						estimatedBytesPerCall: overheadBytes,
						estimatedHz: DEFAULT_FPS,
						wastedMBps: Number(mbPerSec.toFixed(2)),
						note: hasDirtyCheck
							? 'Continuous 60Hz requestAnimationFrame loop ticks WASM even when idle'
							: 'Unthrottled 60Hz requestAnimationFrame loop without dirty-frame gate',
					});
				}
			}
		}
	}

	findings.sort((a, b) => b.wastedMBps - a.wastedMBps);
	return findings;
}

// ============================================================================
// PART 1.2: Worker postMessage / JSON Serialization Hogs
// ============================================================================
function auditWorkerAndJsonHogs() {
	const dir = path.join(REPO_ROOT, 'src/dom/vibebox');
	const tsFiles = listFilesRecursive(dir, (full, name) => name.endsWith('.ts') && !name.includes('.test.'));
	const findings = [];

	for (const file of tsFiles) {
		const src = fs.readFileSync(file, 'utf8');
		const lines = src.split(/\r?\n/);
		const rel = relPath(file);

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const trimmed = line.trim();
			if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

			const fnName = findEnclosingTsMethod(lines, i);
			const context = lines.slice(Math.max(0, i - 15), Math.min(lines.length, i + 10)).join('\n');

			// JSON.parse / JSON.stringify / status_json / cursor_json
			if (/JSON\.parse\s*\(|JSON\.stringify\s*\(|status_json|vibe_cursor_json/.test(line)) {
				// Skip TypeScript interface / type declarations
				if (/^\s*[a-zA-Z_$][\w$]*\s*\([^)]*\)\s*:\s*[^=]+;\s*$/.test(line)) continue;
				const isStatusPoll = /status_json|readStatus|syncStatus|pollStatus/i.test(fnName + ' ' + line);
				const isCursorPoll = /cursor_json|pollCursor|syncCursor/i.test(fnName + ' ' + line);
				const isGuestWinPoll = /guestWindow|syncWindows|listWindows|window.*json/i.test(fnName + ' ' + context);
				const isPersist = /persist|save|localStorage|writeFile|prefs/i.test(fnName + ' ' + line);
				const isOneShot = /load|init|import|export|restore|bootstrap|prefetch/i.test(fnName);

				if (isOneShot && !isStatusPoll && !isCursorPoll && !isGuestWinPoll) continue;

				let payloadBytes = 512;
				let hz = 2;
				let kind = 'json-serialization';
				let note = 'JSON serialization/parsing in runtime path';

				if (isStatusPoll) {
					payloadBytes = 2048;
					hz = 20;
					kind = 'status-json-polling';
					note = 'Polls WASM status_json via TextDecoder + JSON.parse on high-frequency loop/timer';
				} else if (isCursorPoll) {
					payloadBytes = 256;
					hz = 60;
					kind = 'cursor-json-polling';
					note = 'Parses cursor JSON from WASM on every worker tick';
				} else if (isGuestWinPoll) {
					payloadBytes = 4096;
					hz = 30;
					kind = 'guest-window-json-polling';
					note = 'Parses full guest window tree JSON on worker frame sync';
				} else if (isPersist) {
					payloadBytes = 8192;
					hz = 1;
					kind = 'prefs-json-deep-clone-or-save';
					note = 'JSON.stringify/parse serialization for guest prefs/persistence';
				}

				const kbPerSec = (payloadBytes * hz) / 1000;
				findings.push({
					category: 'worker-json',
					kind,
					file: rel,
					line: i + 1,
					functionName: fnName,
					code: trimmed.slice(0, 140),
					estimatedPayloadBytes: payloadBytes,
					estimatedHz: hz,
					wastedKBps: Number(kbPerSec.toFixed(2)),
					wastedMBps: Number((kbPerSec / 1000).toFixed(4)),
					note,
				});
			}

			// postMessage without transfer list in hot worker/mouse/frame paths
			if (/\.postMessage\s*\(/.test(line)) {
				const pmIdx = line.indexOf('postMessage(');
				const argsStr = extractCallArgs(line, pmIdx);
				const argCount = countTopLevelArgs(argsStr);
				const isHotWorker = /worker|host|bridge|engine/i.test(rel);
				const isTickOrFrame = /tick|frame|mouse|move|audio|flush|sync|post/i.test(fnName + ' ' + line);
				if (isHotWorker && isTickOrFrame && argCount === 1 && !/stop|ready|error|instantiated/.test(line)) {
					const payloadBytes = /frame|pixel|rgba|buffer/i.test(context) ? 65536 : 512;
					const hz = /tickChannel|mouse|move/i.test(line + ' ' + fnName) ? 120 : 60;
					const kbPerSec = (payloadBytes * hz) / 1000;
					findings.push({
						category: 'worker-json',
						kind: 'postMessage-structured-clone',
						file: rel,
						line: i + 1,
						functionName: fnName,
						code: trimmed.slice(0, 140),
						estimatedPayloadBytes: payloadBytes,
						estimatedHz: hz,
						wastedKBps: Number(kbPerSec.toFixed(2)),
						wastedMBps: Number((kbPerSec / 1000).toFixed(4)),
						note: 'postMessage called without Transferable list on hot path (triggers structured clone)',
					});
				}
			}
		}
	}

	findings.sort((a, b) => b.wastedKBps - a.wastedKBps);
	return findings;
}

// ============================================================================
// PART 1.3: Per-Frame Rust Heap Allocations
// ============================================================================
function estimateRustAllocBytes(line) {
	// Full-screen allocations
	if (/surf\.width\s*\*\s*surf\.height|self\.width.*self\.height|width\s*\*\s*height/.test(line)) {
		const isU32 = /Vec<u32>|0u32/.test(line);
		const hasTimes4 = /\*\s*4/.test(line);
		return isU32 || hasTimes4 ? FRAME_BYTES : DEFAULT_WIDTH * DEFAULT_HEIGHT;
	}
	// Window / client / frame buffer allocations: (cw * ch * 4) or (fw * fh * 4)
	if (/\b(?:cw|fw|dw|w)\b.*\b(?:ch|fh|dh|h)\b.*\*\s*4|\b(?:cw|fw|dw)\s*\*\s*(?:ch|fh|dh)/.test(line)) {
		// Typical window client area ~ 720x520 * 4 = 1,497,600 bytes
		const hasTimes4 = /\*\s*4/.test(line);
		const isU32 = /Vec<u32>|argb/i.test(line);
		return hasTimes4 || isU32 ? 720 * 520 * 4 : 720 * 520;
	}
	// Blur / region / rect allocations: rw * rh * 4, pr.w * pr.h * 4, vol_rect, expected_len
	if (/\b(?:rw|pr\.w|vol_rect\.w|src_w|bw)\b|\bexpected_len\b/.test(line)) {
		if (/expected_len/.test(line)) return 720 * 520 * 4;
		if (/vol_rect/.test(line)) return 320 * 120 * 4;
		if (/bw\s*\*\s*bh/.test(line)) return 256 * 32;
		return 360 * 240 * 4;
	}
	// Fixed small Vec::with_capacity(N)
	const capMatch = line.match(/Vec::with_capacity\(\s*(\d+)\s*\)/);
	if (capMatch) {
		return Number(capMatch[1]) * 32;
	}
	// Dynamic Vec::with_capacity(...)
	if (/Vec::with_capacity/.test(line)) {
		if (/px_count/.test(line)) return 64 * 64 * 4;
		return 4096;
	}
	return 16384;
}

function auditRustHotAllocations() {
	const targets = [
		path.join(REPO_ROOT, 'rust/crates/vibe-wasm/src/native_win.rs'),
		path.join(REPO_ROOT, 'rust/crates/vibe-box/src/native_win_engine.rs'),
	];
	const hotFnRegex = /^(?:render_|draw_|blur_|composite_|paint_|blit_|capture_|shadow_|fill_|stroke_|blend_)/;
	const findings = [];

	for (const file of targets) {
		if (!fs.existsSync(file)) continue;
		const src = fs.readFileSync(file, 'utf8');
		const lines = src.split(/\r?\n/);
		const rel = relPath(file);

		let currentFn = null;
		let inTestMod = false;
		let testModBraceDepth = 0;

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const trimmed = line.trim();

			// Detect #[cfg(test)] mod tests { ... }
			if (/^\s*#\[cfg\(test\)\]/.test(line)) {
				inTestMod = true;
				testModBraceDepth = 0;
				continue;
			}
			if (inTestMod) {
				for (const ch of line) {
					if (ch === '{') testModBraceDepth++;
					else if (ch === '}') testModBraceDepth--;
				}
				if (testModBraceDepth <= 0 && line.includes('}')) {
					inTestMod = false;
				}
				continue;
			}

			const fnMatch = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z_]\w*)\s*[<(]/);
			if (fnMatch) {
				currentFn = fnMatch[1];
			}

			if (!currentFn || !hotFnRegex.test(currentFn)) continue;
			if (trimmed.startsWith('//')) continue;

			const isVecZero = /vec!\[0(?:u8|u32|i32|f32)?\s*;/.test(line);
			const isWithCap = /Vec::with_capacity\s*\(/.test(line);
			if (!isVecZero && !isWithCap) continue;

			const estBytes = estimateRustAllocBytes(line);
			const mbPerSec = (estBytes * DEFAULT_FPS) / 1e6;
			findings.push({
				category: 'rust-per-frame-alloc',
				kind: isVecZero ? 'vec-zero-alloc' : 'vec-with-capacity',
				file: rel,
				line: i + 1,
				functionName: currentFn,
				code: trimmed.slice(0, 140),
				estimatedBytesPerFrame: estBytes,
				estimatedHz: DEFAULT_FPS,
				wastedMBps: Number(mbPerSec.toFixed(2)),
				note: `Heap allocation inside hot render function ${currentFn}()`,
			});
		}
	}

	findings.sort((a, b) => b.wastedMBps - a.wastedMBps);
	return findings;
}

// ============================================================================
// PART 1.4: Network / Asset Payload Hogs
// ============================================================================
function parseHeadersFile() {
	const headersPath = path.join(REPO_ROOT, 'public/_headers');
	if (!fs.existsSync(headersPath)) return [];
	const lines = fs.readFileSync(headersPath, 'utf8').split(/\r?\n/);
	const rules = [];
	let currentPrefix = null;
	let currentHeaders = [];

	for (const raw of lines) {
		const trimmed = raw.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		if (!raw.startsWith(' ') && !raw.startsWith('\t')) {
			if (currentPrefix) {
				rules.push({ prefix: currentPrefix, headers: currentHeaders });
			}
			currentPrefix = trimmed;
			currentHeaders = [];
		} else if (currentPrefix) {
			currentHeaders.push(trimmed);
		}
	}
	if (currentPrefix) {
		rules.push({ prefix: currentPrefix, headers: currentHeaders });
	}
	return rules;
}

function hasCacheHeaderForPrefix(rules, urlPrefix) {
	return rules.some((r) => {
		const hasCache = r.headers.some((h) => /^Cache-Control:/i.test(h));
		if (!hasCache) return false;
		const cleanRule = r.prefix.replace(/\*.*$/, '');
		return urlPrefix.startsWith(cleanRule) && cleanRule !== '/';
	});
}

function auditAssetPayloads() {
	const headerRules = parseHeadersFile();
	const groups = [
		{ name: 'vibedos-wasm', dir: 'public/vibedos-wasm', urlPrefix: '/vibedos-wasm/' },
		{ name: 'wallpapers', dir: 'public/icons/windows-real/wallpapers', urlPrefix: '/icons/windows-real/wallpapers/' },
		{ name: 'sounds', dir: 'public/sounds/windows-real', urlPrefix: '/sounds/windows-real/' },
		{ name: 'replays', dir: 'public/replays', urlPrefix: '/replays/' },
		{ name: 'app-bundles', dir: 'public/app-bundles', urlPrefix: '/app-bundles/' },
	];

	const summary = [];
	const hogs = [];

	for (const g of groups) {
		const absDir = path.join(REPO_ROOT, g.dir);
		const files = listFilesRecursive(absDir);
		let totalBytes = 0;
		let uncompressedBytes = 0;
		let oversizedFiles = [];
		const fileList = [];

		for (const f of files) {
			const stat = fs.statSync(f);
			const ext = path.extname(f).toLowerCase();
			totalBytes += stat.size;
			const isUncompressed = ['.wav', '.bmp', '.wasm', '.json'].includes(ext);
			if (isUncompressed) uncompressedBytes += stat.size;
			if (stat.size >= 20 * 1024 * 1024) {
				oversizedFiles.push({
					file: relPath(f),
					sizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
					overCfLimit: stat.size > CF_PAGES_LIMIT_BYTES,
				});
			}
			fileList.push({ file: relPath(f), sizeBytes: stat.size, ext });
		}

		fileList.sort((a, b) => b.sizeBytes - a.sizeBytes);
		const hasCacheControl = hasCacheHeaderForPrefix(headerRules, g.urlPrefix);

		summary.push({
			group: g.name,
			dir: g.dir,
			urlPrefix: g.urlPrefix,
			fileCount: files.length,
			totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
			uncompressedMB: Number((uncompressedBytes / (1024 * 1024)).toFixed(2)),
			hasCacheControl,
			oversizedCount: oversizedFiles.length,
			largestFiles: fileList.slice(0, 5).map((x) => ({
				file: x.file,
				sizeMB: Number((x.sizeBytes / (1024 * 1024)).toFixed(2)),
			})),
		});

		// Flag specific payload hogs
		if (!hasCacheControl && totalBytes > 50 * 1024) {
			hogs.push({
				category: 'network-asset',
				kind: 'missing-cache-control',
				file: 'public/_headers',
				line: 1,
				functionName: g.urlPrefix,
				code: `${g.dir} (${(totalBytes / (1024 * 1024)).toFixed(2)} MB across ${files.length} files)`,
				payloadMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
				wastedMBps: Number((totalBytes / 1e6).toFixed(2)),
				note: `No Cache-Control rule for ${g.urlPrefix} in public/_headers; repeat loads revalidate or re-fetch`,
			});
		}
		if (g.name === 'vibedos-wasm') {
			for (const f of fileList.filter((x) => x.ext === '.wasm' && x.sizeBytes > 1024 * 1024)) {
				const hasBr = fs.existsSync(path.join(REPO_ROOT, f.file + '.br'));
				if (!hasBr) {
					hogs.push({
						category: 'network-asset',
						kind: 'uncompressed-wasm-binary',
						file: f.file,
						line: 1,
						functionName: path.basename(f.file),
						code: `${(f.sizeBytes / (1024 * 1024)).toFixed(2)} MB raw WASM (no .br precompressed asset)`,
						payloadMB: Number((f.sizeBytes / (1024 * 1024)).toFixed(2)),
						wastedMBps: Number(((f.sizeBytes * 0.65) / 1e6).toFixed(2)),
						note: 'Multi-MB WASM module served without immutable hash or precompressed Brotli artifact',
					});
				}
			}
		}
		if (g.name === 'sounds' && uncompressedBytes > 1024 * 1024) {
			hogs.push({
				category: 'network-asset',
				kind: 'uncompressed-wav-audio',
				file: g.dir,
				line: 1,
				functionName: 'windows-real-sounds',
				code: `${(uncompressedBytes / (1024 * 1024)).toFixed(2)} MB uncompressed WAV files`,
				payloadMB: Number((uncompressedBytes / (1024 * 1024)).toFixed(2)),
				wastedMBps: Number(((uncompressedBytes * 0.8) / 1e6).toFixed(2)),
				note: 'Uncompressed PCM WAV files could be Opus/OGG (~80% smaller)',
			});
		}
		for (const ov of oversizedFiles) {
			hogs.push({
				category: 'network-asset',
				kind: 'near-cf-pages-25mib-limit',
				file: ov.file,
				line: 1,
				functionName: path.basename(ov.file),
				code: `${ov.sizeMB} MiB (${ov.overCfLimit ? 'EXCEEDS' : 'near'} 25 MiB Cloudflare Pages limit)`,
				payloadMB: ov.sizeMB,
				wastedMBps: Number((ov.sizeMB * 0.25).toFixed(2)),
				note: 'Single bundle near 25 MiB Cloudflare Pages asset cap',
			});
		}
	}

	hogs.sort((a, b) => b.wastedMBps - a.wastedMBps);
	return { summary, hogs };
}

// ============================================================================
// PART 2: Live Per-Windows-App Benchmarks via vibebox --engine=native
// ============================================================================
const APP_BENCHMARKS = [
	{ id: 'explorer', name: 'File Explorer', preset: 'tiny10', searchQuery: 'explorer' },
	{ id: 'settings', name: 'Settings', preset: 'tiny10', searchQuery: 'settings' },
	{ id: 'control', name: 'Control Panel', preset: 'tiny10', searchQuery: 'control panel' },
	{ id: 'notepad', name: 'Notepad', preset: 'tiny10', searchQuery: 'notepad' },
	{ id: 'calc', name: 'Calculator', preset: 'tiny10', searchQuery: 'calc' },
	{ id: 'mspaint', name: 'Paint (mspaint)', preset: 'tiny10', searchQuery: 'mspaint' },
	{ id: 'wordpad', name: 'WordPad', preset: 'tiny10', searchQuery: 'wordpad' },
	{ id: 'cmd', name: 'Command Prompt', preset: 'tiny10', searchQuery: 'cmd' },
	{ id: 'powershell', name: 'PowerShell', preset: 'tiny10', searchQuery: 'powershell' },
	{ id: 'taskmgr', name: 'Task Manager', preset: 'tiny10', searchQuery: 'taskmgr' },
	{ id: 'regedit', name: 'Registry Editor', preset: 'tiny10', searchQuery: 'regedit' },
	{ id: 'edge', name: 'Edge / Browser', preset: 'tiny10', searchQuery: 'edge' },
	{ id: 'eventvwr', name: 'Event Viewer', preset: 'tiny10', searchQuery: 'eventvwr' },
	{ id: 'charmap', name: 'Character Map', preset: 'tiny10', searchQuery: 'charmap' },
	{ id: 'win31-progman', name: 'Win 3.1 ProgMan', preset: 'win31', searchQuery: null },
];

function runSingleAppBenchmark(spec) {
	const args = ['run', '--engine=native', spec.preset];
	if (spec.searchQuery) {
		// Click Windows 10 taskbar "Type here to search" box (x=150, y=748 on 1024x768) and type search query + Enter
		args.push('--abs', '150,748,1', '--abs', '150,748,0', '--type', `${spec.searchQuery}\\r`);
	}
	args.push('--frames', '10', '--perf');

	const t0 = performance.now();
	const res = spawnSync(VIBEBOX_BIN, args, {
		cwd: REPO_ROOT,
		encoding: 'utf8',
		timeout: 15000,
	});
	const wallMs = performance.now() - t0;
	const combined = `${res.stdout || ''}\n${res.stderr || ''}`;

	const bootMatch = combined.match(/\[native\] booted .+ in ([\d.]+) ms .*?(\d+) native procs/);
	const framesMatch = combined.match(
		/10 frames in ([\d.]+) s:\s*([\d.]+) fps,\s*render avg ([\d.]+) ms p95 ([\d.]+) ms.*?RSS (\d+) MB/
	);
	const endProcsMatch = combined.match(/native_procs=(\d+)/);
	const peakRssMatch = combined.match(/peak RSS (\d+) MB/);

	const bootMs = bootMatch ? Number(bootMatch[1]) : null;
	const bootProcs = bootMatch ? Number(bootMatch[2]) : null;
	const endProcs = endProcsMatch ? Number(endProcsMatch[1]) : null;
	const pacedFps = framesMatch ? Number(framesMatch[2]) : null;
	const meanRenderMs = framesMatch ? Number(framesMatch[3]) : null;
	const p95RenderMs = framesMatch ? Number(framesMatch[4]) : null;
	const frameRssMB = framesMatch ? Number(framesMatch[5]) : null;
	const peakRssMB = peakRssMatch ? Number(peakRssMatch[1]) : frameRssMB;

	const startupToFirstFrameMs =
		bootMs !== null && meanRenderMs !== null ? Number((bootMs + meanRenderMs).toFixed(2)) : null;
	const achievableFps =
		meanRenderMs !== null && meanRenderMs > 0 ? Number((1000 / meanRenderMs).toFixed(1)) : null;
	const effectiveBandwidthPacedMBps =
		pacedFps !== null ? Number(((FRAME_BYTES * pacedFps) / 1e6).toFixed(2)) : null;
	const effectiveBandwidthMaxMBps =
		achievableFps !== null ? Number(((FRAME_BYTES * achievableFps) / 1e6).toFixed(2)) : null;

	const launched = spec.searchQuery
		? bootProcs !== null && endProcs !== null && endProcs > bootProcs
		: res.status === 0;

	return {
		id: spec.id,
		name: spec.name,
		preset: spec.preset,
		resolution: `${DEFAULT_WIDTH}x${DEFAULT_HEIGHT}`,
		exitCode: res.status,
		launched,
		bootProcs,
		endProcs,
		bootMs,
		startupToFirstFrameMs,
		meanRenderMs,
		p95RenderMs,
		pacedFps,
		achievableFps,
		peakRssMB,
		effectiveBandwidthPacedMBps,
		effectiveBandwidthMaxMBps,
		wallMs: Number(wallMs.toFixed(1)),
	};
}

function runAllAppBenchmarks() {
	if (!fs.existsSync(VIBEBOX_BIN)) {
		throw new Error(`vibebox binary not found at ${VIBEBOX_BIN}`);
	}
	const results = [];
	const tStart = performance.now();
	for (const spec of APP_BENCHMARKS) {
		results.push(runSingleAppBenchmark(spec));
	}
	const totalWallMs = Number((performance.now() - tStart).toFixed(1));
	return { totalWallMs, results };
}

function padRight(str, len) {
	const s = String(str);
	return s.length >= len ? s.slice(0, len) : s + ' '.repeat(len - s.length);
}

function padLeft(str, len) {
	const s = String(str);
	return s.length >= len ? s : ' '.repeat(len - s.length) + s;
}

function main() {
	const canvasHogs = auditCanvasPixelBandwidth();
	const workerJsonHogs = auditWorkerAndJsonHogs();
	const rustAllocHogs = auditRustHotAllocations();
	const assetAudit = auditAssetPayloads();
	const appBench = runAllAppBenchmarks();

	// Combine all streaming/per-frame bandwidth hogs into a single ranked list
	const rankedRuntimeHogs = [
		...canvasHogs,
		...rustAllocHogs,
		...workerJsonHogs,
	].sort((a, b) => (b.wastedMBps || 0) - (a.wastedMBps || 0));

	const totalCanvasMBps = Number(canvasHogs.reduce((s, h) => s + h.wastedMBps, 0).toFixed(2));
	const totalRustAllocMBps = Number(rustAllocHogs.reduce((s, h) => s + h.wastedMBps, 0).toFixed(2));
	const totalWorkerJsonKBps = Number(workerJsonHogs.reduce((s, h) => s + h.wastedKBps, 0).toFixed(2));
	const totalAssetMB = Number(assetAudit.summary.reduce((s, g) => s + g.totalMB, 0).toFixed(2));

	const report = {
		generatedAt: new Date().toISOString(),
		assumptions: {
			resolution: `${DEFAULT_WIDTH}x${DEFAULT_HEIGHT}`,
			frameBytes: FRAME_BYTES,
			referenceFps: DEFAULT_FPS,
		},
		summary: {
			canvasHogCount: canvasHogs.length,
			canvasWastedMBps: totalCanvasMBps,
			rustHotAllocCount: rustAllocHogs.length,
			rustHotAllocWastedMBps: totalRustAllocMBps,
			workerJsonHogCount: workerJsonHogs.length,
			workerJsonWastedKBps: totalWorkerJsonKBps,
			assetGroupCount: assetAudit.summary.length,
			totalAuditedAssetMB: totalAssetMB,
			assetHogCount: assetAudit.hogs.length,
			benchmarkedAppCount: appBench.results.length,
			benchmarkTotalWallMs: appBench.totalWallMs,
		},
		topBandwidthHogs: rankedRuntimeHogs.slice(0, 25),
		part1: {
			canvasPixelUploadHogs: canvasHogs,
			workerAndJsonHogs: workerJsonHogs,
			rustPerFrameAllocHogs: rustAllocHogs,
			assetPayloadSummary: assetAudit.summary,
			assetPayloadHogs: assetAudit.hogs,
		},
		part2: {
			totalWallMs: appBench.totalWallMs,
			apps: appBench.results,
		},
	};

	fs.mkdirSync(OUTPUT_DIR, { recursive: true });
	fs.writeFileSync(OUTPUT_JSON, JSON.stringify(report, null, 2) + '\n', 'utf8');

	// Print ranked Top Bandwidth Hogs table
	console.log('=== TOP RUNTIME BANDWIDTH HOGS (MB/s WASTED AT 1024x768 @ 60 FPS) ===');
	console.log(
		`${padRight('#', 3)} ${padRight('Category', 20)} ${padLeft('Wasted MB/s', 11)}  ${padRight('Location', 54)} ${padRight('Function', 26)} Kind`
	);
	console.log('-'.repeat(138));
	rankedRuntimeHogs.slice(0, 20).forEach((h, idx) => {
		console.log(
			`${padRight(idx + 1, 3)} ${padRight(h.category, 20)} ${padLeft(h.wastedMBps.toFixed(2), 11)}  ${padRight(`${h.file}:${h.line}`, 54)} ${padRight(h.functionName, 26)} ${h.kind}`
		);
	});

	console.log('\n=== WORKER / JSON SERIALIZATION HOGS (TOP 10 BY KB/s) ===');
	console.log(
		`${padRight('#', 3)} ${padLeft('KB/s', 9)}  ${padRight('Location', 48)} ${padRight('Function', 26)} Kind`
	);
	console.log('-'.repeat(112));
	workerJsonHogs.slice(0, 10).forEach((h, idx) => {
		console.log(
			`${padRight(idx + 1, 3)} ${padLeft(h.wastedKBps.toFixed(1), 9)}  ${padRight(`${h.file}:${h.line}`, 48)} ${padRight(h.functionName, 26)} ${h.kind}`
		);
	});

	console.log('\n=== NETWORK / ASSET PAYLOAD AUDIT ===');
	console.log(
		`${padRight('Group', 16)} ${padLeft('Files', 6)} ${padLeft('Total MB', 10)} ${padLeft('Uncomp MB', 10)} ${padRight('Cache-Control', 15)} ${padLeft('Near 25MiB', 10)}`
	);
	console.log('-'.repeat(76));
	for (const g of assetAudit.summary) {
		console.log(
			`${padRight(g.group, 16)} ${padLeft(g.fileCount, 6)} ${padLeft(g.totalMB.toFixed(2), 10)} ${padLeft(g.uncompressedMB.toFixed(2), 10)} ${padRight(g.hasCacheControl ? 'present' : 'MISSING', 15)} ${padLeft(g.oversizedCount, 10)}`
		);
	}

	console.log('\n=== PER-WINDOWS-APP LIVE BENCHMARKS (vibebox --engine=native --frames 10 --perf) ===');
	console.log(
		`${padRight('App', 18)} ${padRight('Preset', 7)} ${padRight('OK', 4)} ${padLeft('1stFrm ms', 9)} ${padLeft('Avg ms', 8)} ${padLeft('p95 ms', 8)} ${padLeft('Max FPS', 8)} ${padLeft('RSS MB', 7)} ${padLeft('BW MB/s', 9)}`
	);
	console.log('-'.repeat(88));
	for (const a of appBench.results) {
		console.log(
			`${padRight(a.name, 18)} ${padRight(a.preset, 7)} ${padRight(a.launched ? 'yes' : 'no', 4)} ${padLeft(a.startupToFirstFrameMs?.toFixed(2) ?? 'n/a', 9)} ${padLeft(a.meanRenderMs?.toFixed(2) ?? 'n/a', 8)} ${padLeft(a.p95RenderMs?.toFixed(2) ?? 'n/a', 8)} ${padLeft(a.achievableFps?.toFixed(1) ?? 'n/a', 8)} ${padLeft(a.peakRssMB ?? 'n/a', 7)} ${padLeft(a.effectiveBandwidthMaxMBps?.toFixed(1) ?? 'n/a', 9)}`
		);
	}
	console.log(`\nTotal live benchmark wall time: ${appBench.totalWallMs} ms`);
	console.log(`JSON report written to: ${OUTPUT_JSON}`);
}

main();
