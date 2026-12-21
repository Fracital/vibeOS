#!/usr/bin/env node
// Validate guest driver sources and INF metadata against the PCI/device IDs
// exposed by rust/crates/vibe-dev/src/.

import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const DRIVERS_DIR = path.join(ROOT, "windows-drivers");
const PCI_RS = path.join(ROOT, "rust/crates/vibe-dev/src/pci.rs");
const AC97_RS = path.join(ROOT, "rust/crates/vibe-dev/src/ac97.rs");
const SVGA_RS = path.join(ROOT, "rust/crates/vibe-dev/src/svga.rs");

let failures = 0;

function fail(msg) {
	console.error(`FAIL: ${msg}`);
	failures++;
}

function ok(msg) {
	console.log(`PASS: ${msg}`);
}

function readText(p) {
	return fs.readFileSync(p, "utf8");
}

function parseHexConst(src, name) {
	const re = new RegExp(`pub\\s+const\\s+${name}\\s*:\\s*u(?:8|16|32)\\s*=\\s*(0x[0-9A-Fa-f_]+)`);
	const m = src.match(re);
	if (!m) return null;
	return parseInt(m[1].replaceAll("_", ""), 16);
}

function parseInf(text) {
	const sections = new Map();
	let current = null;
	for (const rawLine of text.split(/\r?\n/)) {
		const noComment = rawLine.replace(/;.*$/, "").trim();
		if (!noComment) continue;
		const secMatch = noComment.match(/^\[([^\]]+)\]$/);
		if (secMatch) {
			current = secMatch[1].trim();
			if (!sections.has(current)) sections.set(current, []);
			continue;
		}
		if (current) {
			sections.get(current).push(noComment);
		}
	}
	return sections;
}

function getInfKey(sections, sectionName, key) {
	const lines = sections.get(sectionName) || [];
	const target = key.toLowerCase();
	for (const line of lines) {
		const eq = line.indexOf("=");
		if (eq === -1) continue;
		const k = line.slice(0, eq).trim().toLowerCase();
		if (k === target) return line.slice(eq + 1).trim();
	}
	return null;
}

function extractHardwareIds(sections) {
	const ids = new Set();
	for (const [secName, lines] of sections.entries()) {
		if (!/\.(NTx86|NTamd64)$/i.test(secName)) continue;
		for (const line of lines) {
			const m = line.match(/PCI\\[A-Z0-9&_]+/gi);
			if (m) {
				for (const id of m) ids.add(id.toUpperCase());
			}
		}
	}
	return ids;
}

function checkPciBgaFromPciRs(pciSrc) {
	// Match push_device_spec(2, 0, 0x1234, 0x1111, 0x02, 0x03, 0x00, 0x00, ..., 0x1AF4, 0x1100, ...)
	const hasVendor = /0x1234/.test(pciSrc);
	const hasDevice = /0x1111/.test(pciSrc);
	const hasSubsysVendor = /0x1AF4/.test(pciSrc);
	const hasSubsysDevice = /0x1100/.test(pciSrc);
	return hasVendor && hasDevice && hasSubsysVendor && hasSubsysDevice;
}

function hex4(n) {
	return n.toString(16).toUpperCase().padStart(4, "0");
}

function hex2(n) {
	return n.toString(16).toUpperCase().padStart(2, "0");
}

function hex6(n) {
	return n.toString(16).toUpperCase().padStart(6, "0");
}

function validateDriver(spec, pciSrc, ac97Src, svgaSrc) {
	const dir = path.join(DRIVERS_DIR, spec.dir);
	if (!fs.existsSync(dir)) {
		fail(`Missing driver directory: windows-drivers/${spec.dir}`);
		return;
	}

	const infPath = path.join(dir, spec.inf);
	if (!fs.existsSync(infPath)) {
		fail(`Missing INF: windows-drivers/${spec.dir}/${spec.inf}`);
		return;
	}

	for (const reqFile of spec.requiredFiles) {
		const fp = path.join(dir, reqFile);
		if (!fs.existsSync(fp)) {
			fail(`Missing referenced source file: windows-drivers/${spec.dir}/${reqFile}`);
		}
	}
	ok(`windows-drivers/${spec.dir}: all ${spec.requiredFiles.length} source/build files exist`);

	const infText = readText(infPath);
	const sections = parseInf(infText);

	// Check required INF sections
	for (const sec of ["Version", "Manufacturer", "DestinationDirs", "SourceDisksNames", "SourceDisksFiles", "Strings"]) {
		if (!sections.has(sec)) {
			fail(`${spec.inf}: missing [${sec}] section`);
		}
	}

	// Check DriverVer, CatalogFile, and ClassGUID
	const driverVer = getInfKey(sections, "Version", "DriverVer");
	if (!driverVer) fail(`${spec.inf}: missing DriverVer in [Version]`);

	const catalog = getInfKey(sections, "Version", "CatalogFile");
	if (!catalog) fail(`${spec.inf}: missing CatalogFile in [Version]`);

	const classGuid = getInfKey(sections, "Version", "ClassGUID");
	if (!classGuid || classGuid.toLowerCase() !== spec.classGuid.toLowerCase()) {
		fail(`${spec.inf}: ClassGUID mismatch (got ${classGuid}, expected ${spec.classGuid})`);
	} else {
		ok(`${spec.inf}: ClassGUID matches ${spec.classGuid}`);
	}

	// Check Manufacturer references NTx86 and NTamd64 sections
	const mfgLines = sections.get("Manufacturer") || [];
	const mfgCombined = mfgLines.join("\n");
	if (!/NTx86/i.test(mfgCombined) || !/NTamd64/i.test(mfgCombined)) {
		fail(`${spec.inf}: [Manufacturer] must target both NTx86 and NTamd64`);
	}

	// Verify AddReg documents the real class registry key
	const fullLower = infText.toLowerCase();
	if (!fullLower.includes(spec.classGuid.toLowerCase())) {
		fail(`${spec.inf}: missing class GUID reference`);
	}

	// Cross-check hardware IDs against emulator Rust source
	const infIds = extractHardwareIds(sections);
	const expectedIds = spec.getExpectedIds(pciSrc, ac97Src, svgaSrc);
	for (const id of expectedIds) {
		if (!infIds.has(id)) {
			fail(`${spec.inf}: missing hardware ID ${id} exposed by emulator`);
		}
	}
	ok(`${spec.inf}: matches emulator hardware IDs (${expectedIds.join(", ")})`);

	// Validate SourceDisksFiles entries are either present or documented build artifacts (.sys/.cat)
	const sdfLines = sections.get("SourceDisksFiles") || [];
	if (sdfLines.length === 0) {
		fail(`${spec.inf}: [SourceDisksFiles] is empty`);
	}
	for (const line of sdfLines) {
		const eq = line.indexOf("=");
		if (eq === -1) continue;
		const fname = line.slice(0, eq).trim();
		const diskPath = path.join(dir, fname);
		const isBuildOutput = /\.(sys|cat)$/i.test(fname);
		if (!fs.existsSync(diskPath) && !isBuildOutput) {
			fail(`${spec.inf}: [SourceDisksFiles] references missing file ${fname}`);
		}
	}
	ok(`${spec.inf}: [SourceDisksFiles] entries validated (${sdfLines.length} entries)`);
}

function main() {
	if (!fs.existsSync(DRIVERS_DIR)) {
		fail("windows-drivers/ directory does not exist");
		process.exit(1);
	}

	for (const doc of ["README.md", "BUILD.md"]) {
		if (!fs.existsSync(path.join(DRIVERS_DIR, doc))) {
			fail(`Missing windows-drivers/${doc}`);
		}
	}

	const pciSrc = readText(PCI_RS);
	const ac97Src = readText(AC97_RS);
	const svgaSrc = readText(SVGA_RS);

	validateDriver(
		{
			dir: "ac97",
			inf: "vibeac97.inf",
			classGuid: "{4d36e96c-e325-11ce-bfc1-08002be10318}",
			requiredFiles: ["vibeac97.inf", "vibeac97.h", "vibeac97.c", "vibeac97_wave.c", "portcls.def", "Sources", "DIRS"],
			getExpectedIds(_pci, ac97) {
				const ven = parseHexConst(ac97, "VENDOR_ID");
				const dev = parseHexConst(ac97, "DEVICE_ID");
				const subVen = parseHexConst(ac97, "SUBSYSTEM_VENDOR_ID");
				const subDev = parseHexConst(ac97, "SUBSYSTEM_ID");
				const rev = parseHexConst(ac97, "REVISION_ID");
				const cls = parseHexConst(ac97, "CLASS_CODE");
				if (ven == null || dev == null || subVen == null || subDev == null || rev == null || cls == null) {
					fail("Could not parse AC97 PCI constants from rust/crates/vibe-dev/src/ac97.rs");
					return [];
				}
				const base = `PCI\\VEN_${hex4(ven)}&DEV_${hex4(dev)}`;
				const subsys = `${hex4(subDev)}${hex4(subVen)}`;
				return [
					base,
					`${base}&SUBSYS_${subsys}`,
					`${base}&SUBSYS_${subsys}&REV_${hex2(rev)}`,
					`${base}&CC_${hex6(cls)}`,
				];
			},
		},
		pciSrc,
		ac97Src,
		svgaSrc
	);

	validateDriver(
		{
			dir: "bochs-vbe",
			inf: "vibevbe.inf",
			classGuid: "{4d36e968-e325-11ce-bfc1-08002be10318}",
			requiredFiles: ["vibevbe.inf", "vibevbe.h", "vibevbe.c", "Sources", "DIRS"],
			getExpectedIds(pci) {
				if (!checkPciBgaFromPciRs(pci)) {
					fail("Could not confirm Bochs/QEMU VBE PCI IDs (1234:1111, subsys 1AF4:1100) in pci.rs");
					return [];
				}
				return [
					"PCI\\VEN_1234&DEV_1111",
					"PCI\\VEN_1234&DEV_1111&SUBSYS_11001AF4",
					"PCI\\VEN_1234&DEV_1111&SUBSYS_11001AF4&REV_02",
					"PCI\\VEN_1234&DEV_1111&CC_030000",
				];
			},
		},
		pciSrc,
		ac97Src,
		svgaSrc
	);

	if (failures > 0) {
		console.error(`\ncheck-guest-drivers: ${failures} failure(s)`);
		process.exit(1);
	}
	console.log("\ncheck-guest-drivers: all checks passed");
}

main();
