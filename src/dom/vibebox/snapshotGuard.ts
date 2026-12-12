// Snapshot compatibility inspection and mismatch detection for vibeBox VMs.
// Validates VDS1 headers before restore so incompatible or corrupt snapshots
// are blocked, and surfaces exact RAM/CPU diffs for one-click settings matching.

export interface VdsSnapshotMetadata {
	valid: boolean;
	error?: string;
	version: number;
	ramBytes: number;
	ramMb: number;
	cpuCount: number;
}

export interface SnapshotCompatibilityResult {
	compatible: boolean;
	supported: boolean;
	reason?: string;
	snapshotRamMb: number;
	snapshotCpuCount: number;
	vmRamMb: number;
	vmCpuCount: number;
}

export function inspectVdsSnapshotHeader(raw: ArrayBuffer | Uint8Array): VdsSnapshotMetadata {
	const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
	if (bytes.byteLength < 12) {
		return {
			valid: false,
			error: 'Snapshot file is truncated or empty (smaller than 12-byte VDS1 header).',
			version: 0,
			ramBytes: 0,
			ramMb: 0,
			cpuCount: 1,
		};
	}
	if (bytes[0] !== 0x56 || bytes[1] !== 0x44 || bytes[2] !== 0x53 || bytes[3] !== 0x31) {
		return {
			valid: false,
			error: 'Unsupported snapshot format (missing VDS1 magic header).',
			version: 0,
			ramBytes: 0,
			ramMb: 0,
			cpuCount: 1,
		};
	}
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const version = dv.getUint32(4, true);
	if (version !== 1) {
		return {
			valid: false,
			error: `Unsupported VDS snapshot version ${version} (expected version 1).`,
			version,
			ramBytes: 0,
			ramMb: 0,
			cpuCount: 1,
		};
	}
	const metaLen = dv.getUint32(8, true);
	if (metaLen <= 0 || 12 + metaLen > bytes.byteLength) {
		return {
			valid: false,
			error: 'Corrupt VDS1 snapshot metadata length.',
			version,
			ramBytes: 0,
			ramMb: 0,
			cpuCount: 1,
		};
	}
	try {
		const isResizable = Boolean((bytes.buffer as { resizable?: boolean }).resizable);
		const metaView = isResizable ? bytes.slice(12, 12 + metaLen) : bytes.subarray(12, 12 + metaLen);
		const metaText = new TextDecoder().decode(metaView);
		const meta = JSON.parse(metaText) as {
			memory?: { ramSize?: number };
			machine?: { cpuCount?: number };
			apCpus?: unknown[];
			cpuCount?: number;
			cpus?: unknown[];
		};
		const ramBytes = typeof meta.memory?.ramSize === 'number' ? meta.memory.ramSize : 0;
		const ramMb = ramBytes > 0 ? Math.round(ramBytes / (1024 * 1024)) : 0;
		const cpuCount =
			typeof meta.machine?.cpuCount === 'number' && meta.machine.cpuCount >= 1
				? Math.floor(meta.machine.cpuCount)
				: Array.isArray(meta.apCpus)
					? meta.apCpus.length + 1
					: typeof meta.cpuCount === 'number' && meta.cpuCount >= 1
						? Math.floor(meta.cpuCount)
						: Array.isArray(meta.cpus) && meta.cpus.length >= 1
							? meta.cpus.length
							: 1;
		return {
			valid: true,
			version,
			ramBytes,
			ramMb,
			cpuCount,
		};
	} catch {
		return {
			valid: false,
			error: 'Corrupt VDS1 snapshot metadata JSON.',
			version,
			ramBytes: 0,
			ramMb: 0,
			cpuCount: 1,
		};
	}
}

export function checkSnapshotCompatibility(
	meta: VdsSnapshotMetadata,
	vmRamMb: number,
	vmCpuCount: number,
): SnapshotCompatibilityResult {
	if (!meta.valid) {
		return {
			compatible: false,
			supported: false,
			reason: meta.error ?? 'Unsupported or corrupt snapshot.',
			snapshotRamMb: 0,
			snapshotCpuCount: 1,
			vmRamMb,
			vmCpuCount,
		};
	}
	const ramMismatch = meta.ramMb > 0 && Math.abs(meta.ramMb - vmRamMb) > 4;
	const normalizedVmCpus = Math.max(1, Math.floor(vmCpuCount || 1));
	const cpuMismatch = meta.cpuCount >= 1 && Math.floor(meta.cpuCount) !== normalizedVmCpus;
	if (ramMismatch || cpuMismatch) {
		const reason =
			ramMismatch && cpuMismatch
				? `Snapshot was saved with ${meta.ramMb} MB RAM and ${meta.cpuCount} CPU${meta.cpuCount === 1 ? '' : 's'}, while this VM is configured for ${vmRamMb} MB RAM and ${normalizedVmCpus} CPU${normalizedVmCpus === 1 ? '' : 's'}.`
				: ramMismatch
					? `Snapshot was saved with ${meta.ramMb} MB RAM, while this VM is configured for ${vmRamMb} MB RAM.`
					: `Snapshot was saved with ${meta.cpuCount} CPU${meta.cpuCount === 1 ? '' : 's'}, while this VM is configured for ${normalizedVmCpus} CPU${normalizedVmCpus === 1 ? '' : 's'}.`;
		return {
			compatible: false,
			supported: true,
			reason,
			snapshotRamMb: meta.ramMb,
			snapshotCpuCount: meta.cpuCount,
			vmRamMb,
			vmCpuCount: normalizedVmCpus,
		};
	}
	return {
		compatible: true,
		supported: true,
		snapshotRamMb: meta.ramMb,
		snapshotCpuCount: meta.cpuCount,
		vmRamMb,
		vmCpuCount,
	};
}
