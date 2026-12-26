#!/usr/bin/env node
/**
 * Zero-unpack .vext.br extent manifest probe for Windows 7 / 8.1 / 10 / 11.
 *
 * Downloads only the small brotli-compressed VEXT extent maps (never full OS
 * images), parses the VEXT v1 binary layout (matching rust/crates/vibe-box/src/vext.rs),
 * reports chunk/pack counts, virtual disk sizes, allocated vs sparse footprint,
 * and evaluates selective .vpack.br probing feasibility for PE32 vs PE32+ inventory.
 *
 * Usage:
 *   node tooling/port-pipeline/probe-vext-pes.mjs
 *   node tooling/port-pipeline/probe-vext-pes.mjs --json
 *   node tooling/port-pipeline/probe-vext-pes.mjs --keep --dir /tmp/vext-probe
 *   node tooling/port-pipeline/probe-vext-pes.mjs --head
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const DEFAULT_BASE_URL = "https://pages.eli.gift/vibedos/catalogs/extents";
const DEFAULT_TARGETS = ["win7", "win81", "win10", "win11"];
const MAX_TOTAL_DOWNLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB safety cap

function parseArgs(argv) {
	const opts = {
		targets: DEFAULT_TARGETS,
		baseUrl: DEFAULT_BASE_URL,
		dir: process.env.VEXT_PROBE_DIR || path.join(os.tmpdir(), "vext-probe"),
		keep: false,
		json: false,
		head: false,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const a = argv[i];
		if (a === "--keep") {
			opts.keep = true;
		} else if (a === "--json") {
			opts.json = true;
		} else if (a === "--head") {
			opts.head = true;
		} else if (a === "--dir" && i + 1 < argv.length) {
			opts.dir = argv[++i];
		} else if (a === "--base-url" && i + 1 < argv.length) {
			opts.baseUrl = argv[++i].replace(/\/+$/, "");
		} else if (a === "--targets" && i + 1 < argv.length) {
			opts.targets = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
		} else if (a === "-h" || a === "--help") {
			console.log(
				"Usage: node tooling/port-pipeline/probe-vext-pes.mjs [--json] [--keep] [--head] [--dir PATH] [--targets win7,win81,win10,win11] [--base-url URL]",
			);
			process.exit(0);
		} else {
			throw new Error(`Unknown argument: ${a}`);
		}
	}
	return opts;
}

function readVarintBigInt(buf, state) {
	let value = 0n;
	let shift = 0n;
	while (true) {
		if (state.pos >= buf.length) {
			throw new Error("Truncated VEXT extent stream");
		}
		const byte = buf[state.pos++];
		value |= BigInt(byte & 0x7f) << shift;
		if ((byte & 0x80) === 0) {
			return value;
		}
		shift += 7n;
		if (shift > 70n) {
			throw new Error("VEXT varint overflow");
		}
	}
}

function commonUrlPrefix(urls) {
	if (urls.length === 0) return "";
	let prefix = urls[0];
	for (let i = 1; i < urls.length; i += 1) {
		const u = urls[i];
		let j = 0;
		const limit = Math.min(prefix.length, u.length);
		while (j < limit && prefix.charCodeAt(j) === u.charCodeAt(j)) {
			j += 1;
		}
		prefix = prefix.slice(0, j);
		if (!prefix) break;
	}
	const lastSlash = prefix.lastIndexOf("/");
	return lastSlash >= 0 ? prefix.slice(0, lastSlash + 1) : prefix;
}

function findPackForLba(extents, targetLba) {
	let lo = 0;
	let hi = extents.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const e = extents[mid];
		if (targetLba < e.lba) {
			hi = mid - 1;
		} else if (targetLba >= e.lba + e.count) {
			lo = mid + 1;
		} else {
			return e.pack;
		}
	}
	return null;
}

function parseVext(bytes) {
	const isRaw =
		bytes.length >= 4 &&
		bytes[0] === 0x56 && // 'V'
		bytes[1] === 0x45 && // 'E'
		bytes[2] === 0x58 && // 'X'
		bytes[3] === 0x54;   // 'T'
	const raw = isRaw ? bytes : zlib.brotliDecompressSync(bytes);
	if (
		raw.length < 28 ||
		raw[0] !== 0x56 ||
		raw[1] !== 0x45 ||
		raw[2] !== 0x58 ||
		raw[3] !== 0x54
	) {
		throw new Error("Not a valid VEXT extent map");
	}
	const version = raw.readUInt16LE(4);
	if (version !== 1) {
		throw new Error(`Unsupported VEXT version: ${version}`);
	}
	const totalSectors = raw.readBigUInt64LE(8);
	const sectorSize = raw.readUInt32LE(16);
	const packCount = raw.readUInt32LE(20);
	const extentCount = raw.readUInt32LE(24);

	let pos = 28;
	const urls = new Array(packCount);
	for (let i = 0; i < packCount; i += 1) {
		if (pos + 2 > raw.length) {
			throw new Error("Truncated VEXT pack URL length");
		}
		const len = raw.readUInt16LE(pos);
		pos += 2;
		if (pos + len > raw.length) {
			throw new Error("Truncated VEXT pack URL payload");
		}
		urls[i] = raw.subarray(pos, pos + len).toString("utf8");
		pos += len;
	}

	const sectorBig = BigInt(sectorSize);
	const state = { pos };
	const extents = new Array(extentCount);
	let prevEnd = 0n;
	let prevPack = 0;
	let prevPackEnd = 0n;
	let allocatedSectors = 0n;

	for (let i = 0; i < extentCount; i += 1) {
		const gap = readVarintBigInt(raw, state);
		const count = readVarintBigInt(raw, state);
		const pack = Number(readVarintBigInt(raw, state));
		const zz = readVarintBigInt(raw, state);
		const delta = (zz & 1n) === 0n ? zz >> 1n : -((zz + 1n) >> 1n);

		const lba = prevEnd + gap;
		const expected = pack === prevPack ? prevPackEnd : 0n;
		const off = expected + delta;

		extents[i] = { lba, count, pack, off };
		allocatedSectors += count;
		prevEnd = lba + count;
		prevPack = pack;
		prevPackEnd = off + count * sectorBig;
	}

	const totalDiskBytes = totalSectors * sectorBig;
	const allocatedBytes = allocatedSectors * sectorBig;
	const sparsePct =
		totalSectors > 0n
			? Number(((totalSectors - allocatedSectors) * 10000n) / totalSectors) / 100
			: 0;

	const uniquePacksReferenced = new Set(extents.map((e) => e.pack)).size;
	const lba0Pack = findPackForLba(extents, 0n);
	const lba2048Pack = findPackForLba(extents, 2048n);

	return {
		compressedBytes: isRaw ? null : bytes.length,
		decompressedBytes: raw.length,
		version,
		sectorSize,
		totalSectors: totalSectors.toString(),
		totalDiskBytes: totalDiskBytes.toString(),
		totalDiskGiB: Number((totalDiskBytes * 100n) / (1024n ** 3n)) / 100,
		packCount,
		uniquePacksReferenced,
		extentCount,
		allocatedSectors: allocatedSectors.toString(),
		allocatedBytes: allocatedBytes.toString(),
		allocatedGiB: Number((allocatedBytes * 100n) / (1024n ** 3n)) / 100,
		sparsePct,
		urlBase: commonUrlPrefix(urls),
		sampleFirstUrl: urls[0] ?? null,
		sampleLastUrl: urls[urls.length - 1] ?? null,
		lba0PackIndex: lba0Pack,
		lba2048PackIndex: lba2048Pack,
		lba0PackUrl: lba0Pack !== null ? (urls[lba0Pack] ?? null) : null,
		lba2048PackUrl: lba2048Pack !== null ? (urls[lba2048Pack] ?? null) : null,
		selectivePeProbePossible:
			packCount > 0 && extentCount > 0 && lba0Pack !== null && urls.every((u) => /^https?:\/\//.test(u)),
	};
}

async function headSize(url) {
	if (!url) return null;
	try {
		const res = await fetch(url, { method: "HEAD" });
		if (!res.ok) return { status: res.status, contentLength: null };
		const cl = res.headers.get("content-length");
		return { status: res.status, contentLength: cl ? Number(cl) : null };
	} catch (err) {
		return { status: 0, error: String(err) };
	}
}

function formatTable(rows) {
	const header = [
		"OS",
		"VEXT(KB)",
		"Raw(KB)",
		"Disk(GiB)",
		"Alloc(GiB)",
		"Sparse%",
		"Packs",
		"Extents",
		"LBA0/2048",
		"SelectivePE",
	];
	const body = rows.map((r) => [
		r.os,
		r.compressedBytes !== null ? (r.compressedBytes / 1024).toFixed(1) : "-",
		(r.decompressedBytes / 1024).toFixed(1),
		r.totalDiskGiB.toFixed(2),
		r.allocatedGiB.toFixed(2),
		r.sparsePct.toFixed(1),
		String(r.packCount),
		String(r.extentCount),
		`${r.lba0PackIndex ?? "-"}/${r.lba2048PackIndex ?? "-"}`,
		r.selectivePeProbePossible ? "yes" : "no",
	]);
	const all = [header, ...body];
	const widths = header.map((_, col) => Math.max(...all.map((line) => line[col].length)));
	const pad = (line) => line.map((cell, col) => (col === 0 ? cell.padEnd(widths[col]) : cell.padStart(widths[col]))).join("  ");
	return [pad(header), widths.map((w) => "-".repeat(w)).join("  "), ...body.map(pad)].join("\n");
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	fs.mkdirSync(opts.dir, { recursive: true });

	const results = [];
	let totalDownloaded = 0;

	try {
		for (const target of opts.targets) {
			const url = `${opts.baseUrl}/${target}.vext.br`;
			const res = await fetch(url);
			if (!res.ok) {
				throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
			}
			const arr = new Uint8Array(await res.arrayBuffer());
			totalDownloaded += arr.byteLength;
			if (totalDownloaded > MAX_TOTAL_DOWNLOAD_BYTES) {
				throw new Error(
					`Safety cap exceeded: downloaded ${totalDownloaded} bytes (> ${MAX_TOTAL_DOWNLOAD_BYTES} bytes)`,
				);
			}
			const localPath = path.join(opts.dir, `${target}.vext.br`);
			fs.writeFileSync(localPath, arr);

			const parsed = parseVext(Buffer.from(arr));
			const entry = {
				os: target,
				manifestUrl: url,
				...parsed,
			};
			if (opts.head && entry.lba0PackUrl) {
				entry.lba0PackHead = await headSize(entry.lba0PackUrl);
			}
			results.push(entry);
		}

		const summary = {
			totalDownloadedBytes: totalDownloaded,
			totalDownloadedKiB: Number((totalDownloaded / 1024).toFixed(2)),
			probeDir: opts.dir,
			cleanedUp: !opts.keep,
			selectivePeProbeNote:
				"All valid VEXT v1 manifests map virtual LBAs directly to indexed .vpack.br URLs. PE32 vs PE32+ headers can be probed selectively by fetching only the packs holding MBR/GPT + NTFS boot sector + $MFT + directory index + target PE header pages, without downloading full OS disk images.",
			targets: results,
		};

		if (opts.json) {
			console.log(JSON.stringify(summary, null, 2));
		} else {
			console.log(formatTable(results));
			console.log("");
			console.log(`Total .vext.br downloaded: ${summary.totalDownloadedKiB} KiB (${summary.totalDownloadedBytes} bytes)`);
			for (const r of results) {
				console.log(`- ${r.os}: base=${r.urlBase} first=${path.basename(r.sampleFirstUrl || "")} last=${path.basename(r.sampleLastUrl || "")}`);
				if (r.lba0PackHead) {
					console.log(`  LBA 0 pack HEAD: status=${r.lba0PackHead.status} content-length=${r.lba0PackHead.contentLength}`);
				}
			}
			console.log("");
			console.log("JSON:");
			console.log(JSON.stringify(summary, null, 2));
		}
	} finally {
		if (!opts.keep && fs.existsSync(opts.dir)) {
			fs.rmSync(opts.dir, { recursive: true, force: true });
		}
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
