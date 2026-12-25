import type {
	DependencyClause,
	DependencyRef,
	InstalledPackage,
	PackageEntry,
	PackageFormat,
	VersionConstraint,
} from './types.ts';

export interface MissingDependency {
	requester: string;
	clause: DependencyClause;
}

export interface ConflictError {
	packageA: string;
	packageB: string;
	reason: string;
}

export interface ResolutionResult {
	installOrder: PackageEntry[];
	alreadyInstalled: string[];
	missing: MissingDependency[];
	conflicts: ConflictError[];
	cycles: string[][];
}

function isDigit(code: number): boolean {
	return code >= 48 && code <= 57;
}

function isAlpha(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function splitEvr(version: string): {epoch: number; upstream: string; revision: string} {
	let rest = version.trim();
	let epoch = 0;
	const colon = rest.indexOf(':');
	if (colon !== -1) {
		const epochStr = rest.slice(0, colon);
		if (/^\d+$/.test(epochStr)) {
			epoch = Number.parseInt(epochStr, 10);
			rest = rest.slice(colon + 1);
		}
	}
	const dash = rest.lastIndexOf('-');
	if (dash === -1) {
		return {epoch, upstream: rest, revision: ''};
	}
	return {
		epoch,
		upstream: rest.slice(0, dash),
		revision: rest.slice(dash + 1),
	};
}

function debianCharOrder(code: number | undefined): number {
	if (code === 126) {
		// '~' sorts before everything, including end of string
		return -1;
	}
	if (code === undefined) {
		return 0;
	}
	if (isAlpha(code)) {
		return code;
	}
	return code + 256;
}

function compareDebianPart(a: string, b: string): number {
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		// Non-digit segment
		while (
			(i < a.length && !isDigit(a.charCodeAt(i))) ||
			(j < b.length && !isDigit(b.charCodeAt(j)))
		) {
			const ca = i < a.length && !isDigit(a.charCodeAt(i)) ? a.charCodeAt(i) : undefined;
			const cb = j < b.length && !isDigit(b.charCodeAt(j)) ? b.charCodeAt(j) : undefined;
			const oa = debianCharOrder(ca);
			const ob = debianCharOrder(cb);
			if (oa !== ob) {
				return oa < ob ? -1 : 1;
			}
			i++;
			j++;
		}
		// Digit segment
		while (i < a.length && a.charCodeAt(i) === 48) {
			i++;
		}
		while (j < b.length && b.charCodeAt(j) === 48) {
			j++;
		}
		const startI = i;
		const startJ = j;
		while (i < a.length && isDigit(a.charCodeAt(i))) {
			i++;
		}
		while (j < b.length && isDigit(b.charCodeAt(j))) {
			j++;
		}
		const lenI = i - startI;
		const lenJ = j - startJ;
		if (lenI !== lenJ) {
			return lenI < lenJ ? -1 : 1;
		}
		for (let k = 0; k < lenI; k++) {
			const ca = a.charCodeAt(startI + k);
			const cb = b.charCodeAt(startJ + k);
			if (ca !== cb) {
				return ca < cb ? -1 : 1;
			}
		}
	}
	return 0;
}

export function compareDebianVersions(a: string, b: string): number {
	const ea = splitEvr(a);
	const eb = splitEvr(b);
	if (ea.epoch !== eb.epoch) {
		return ea.epoch < eb.epoch ? -1 : 1;
	}
	const up = compareDebianPart(ea.upstream, eb.upstream);
	if (up !== 0) {
		return up;
	}
	return compareDebianPart(ea.revision, eb.revision);
}

function isAlnum(code: number): boolean {
	return isDigit(code) || isAlpha(code);
}

function compareRpmPart(a: string, b: string): number {
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		while (i < a.length && !isAlnum(a.charCodeAt(i)) && a[i] !== '~' && a[i] !== '^') {
			i++;
		}
		while (j < b.length && !isAlnum(b.charCodeAt(j)) && b[j] !== '~' && b[j] !== '^') {
			j++;
		}
		if ((i < a.length && a[i] === '~') || (j < b.length && b[j] === '~')) {
			if (i >= a.length || a[i] !== '~') return 1;
			if (j >= b.length || b[j] !== '~') return -1;
			i++;
			j++;
			continue;
		}
		if ((i < a.length && a[i] === '^') || (j < b.length && b[j] === '^')) {
			if (i >= a.length) return -1;
			if (j >= b.length) return 1;
			if (a[i] !== '^') return -1;
			if (b[j] !== '^') return 1;
			i++;
			j++;
			continue;
		}
		if (i >= a.length || j >= b.length) {
			break;
		}
		const aIsNum = isDigit(a.charCodeAt(i));
		const bIsNum = isDigit(b.charCodeAt(j));
		if (aIsNum !== bIsNum) {
			return aIsNum ? 1 : -1;
		}
		if (aIsNum) {
			while (i < a.length && a.charCodeAt(i) === 48) i++;
			while (j < b.length && b.charCodeAt(j) === 48) j++;
			const startI = i;
			const startJ = j;
			while (i < a.length && isDigit(a.charCodeAt(i))) i++;
			while (j < b.length && isDigit(b.charCodeAt(j))) j++;
			const lenI = i - startI;
			const lenJ = j - startJ;
			if (lenI !== lenJ) {
				return lenI < lenJ ? -1 : 1;
			}
			for (let k = 0; k < lenI; k++) {
				const ca = a.charCodeAt(startI + k);
				const cb = b.charCodeAt(startJ + k);
				if (ca !== cb) return ca < cb ? -1 : 1;
			}
		} else {
			const startI = i;
			const startJ = j;
			while (i < a.length && isAlpha(a.charCodeAt(i))) i++;
			while (j < b.length && isAlpha(b.charCodeAt(j))) j++;
			const segA = a.slice(startI, i);
			const segB = b.slice(startJ, j);
			if (segA !== segB) {
				return segA < segB ? -1 : 1;
			}
		}
	}
	if (i >= a.length && j >= b.length) return 0;
	return i >= a.length ? -1 : 1;
}

export function compareRpmVersions(a: string, b: string): number {
	const ea = splitEvr(a);
	const eb = splitEvr(b);
	if (ea.epoch !== eb.epoch) {
		return ea.epoch < eb.epoch ? -1 : 1;
	}
	const up = compareRpmPart(ea.upstream, eb.upstream);
	if (up !== 0) {
		return up;
	}
	return compareRpmPart(ea.revision, eb.revision);
}

export function compareVersions(a: string, b: string, format: PackageFormat = 'deb'): number {
	return format === 'rpm' ? compareRpmVersions(a, b) : compareDebianVersions(a, b);
}

export function satisfiesConstraint(
	version: string,
	constraint: VersionConstraint | undefined,
	format: PackageFormat = 'deb',
): boolean {
	if (!constraint) {
		return true;
	}
	const cmp = compareVersions(version, constraint.version, format);
	switch (constraint.op) {
		case '<<':
		case '<':
			return cmp < 0;
		case '<=':
			return cmp <= 0;
		case '=':
			return cmp === 0;
		case '>=':
			return cmp >= 0;
		case '>>':
		case '>':
			return cmp > 0;
	}
}

function refMatchesPackage(
	ref: DependencyRef,
	pkg: {name: string; version: string; format: PackageFormat; provides: DependencyRef[]},
): boolean {
	if (pkg.name === ref.name && satisfiesConstraint(pkg.version, ref.constraint, pkg.format)) {
		return true;
	}
	for (const prov of pkg.provides) {
		if (prov.name !== ref.name) {
			continue;
		}
		if (!ref.constraint) {
			return true;
		}
		if (prov.constraint?.version && satisfiesConstraint(prov.constraint.version, ref.constraint, pkg.format)) {
			return true;
		}
	}
	return false;
}

export function resolveDependencies(
	targets: string[],
	available: PackageEntry[],
	installed: Map<string, InstalledPackage> = new Map(),
): ResolutionResult {
	const byName = new Map<string, PackageEntry[]>();
	const byProvide = new Map<string, PackageEntry[]>();

	for (const pkg of available) {
		let list = byName.get(pkg.name);
		if (!list) {
			list = [];
			byName.set(pkg.name, list);
		}
		list.push(pkg);

		for (const prov of pkg.provides) {
			let plist = byProvide.get(prov.name);
			if (!plist) {
				plist = [];
				byProvide.set(prov.name, plist);
			}
			plist.push(pkg);
		}
	}

	const selected = new Map<string, PackageEntry>();
	const visiting = new Set<string>();
	const visited = new Set<string>();
	const activeStack: string[] = [];
	const installOrder: PackageEntry[] = [];
	const alreadyInstalled: string[] = [];
	const missing: MissingDependency[] = [];
	const conflicts: ConflictError[] = [];
	const cycles: string[][] = [];

	function findMatchingInstalled(ref: DependencyRef): InstalledPackage | undefined {
		const direct = installed.get(ref.name);
		if (direct && refMatchesPackage(ref, direct)) {
			return direct;
		}
		for (const pkg of installed.values()) {
			if (refMatchesPackage(ref, pkg)) {
				return pkg;
			}
		}
		return undefined;
	}

	function findMatchingSelected(ref: DependencyRef): PackageEntry | undefined {
		const direct = selected.get(ref.name);
		if (direct && refMatchesPackage(ref, direct)) {
			return direct;
		}
		for (const pkg of selected.values()) {
			if (refMatchesPackage(ref, pkg)) {
				return pkg;
			}
		}
		return undefined;
	}

	function findBestCandidate(ref: DependencyRef): PackageEntry | undefined {
		const direct = byName.get(ref.name) ?? [];
		const virtual = byProvide.get(ref.name) ?? [];
		const candidates = [...direct, ...virtual].filter(pkg => refMatchesPackage(ref, pkg));
		if (candidates.length === 0) {
			return undefined;
		}
		// Prefer direct name match over virtual provider, then highest version
		candidates.sort((a, b) => {
			const aDirect = a.name === ref.name ? 1 : 0;
			const bDirect = b.name === ref.name ? 1 : 0;
			if (aDirect !== bDirect) {
				return bDirect - aDirect;
			}
			return compareVersions(b.version, a.version, a.format);
		});
		return candidates[0];
	}

	function resolveClause(requester: string, clause: DependencyClause): PackageEntry | 'installed' | null {
		for (const ref of clause) {
			if (findMatchingInstalled(ref)) {
				return 'installed';
			}
		}
		for (const ref of clause) {
			const existing = findMatchingSelected(ref);
			if (existing) {
				return existing;
			}
		}
		for (const ref of clause) {
			const candidate = findBestCandidate(ref);
			if (candidate) {
				return candidate;
			}
		}
		missing.push({requester, clause});
		return null;
	}

	function visit(pkg: PackageEntry): void {
		if (visited.has(pkg.name)) {
			return;
		}
		if (visiting.has(pkg.name)) {
			const start = activeStack.indexOf(pkg.name);
			cycles.push([...activeStack.slice(start), pkg.name]);
			return;
		}
		selected.set(pkg.name, pkg);
		visiting.add(pkg.name);
		activeStack.push(pkg.name);

		// Pre-Depends must be resolved and ordered before regular Depends
		for (const clause of [...pkg.preDepends, ...pkg.depends]) {
			const dep = resolveClause(pkg.name, clause);
			if (dep && dep !== 'installed') {
				visit(dep);
			}
		}

		activeStack.pop();
		visiting.delete(pkg.name);
		visited.add(pkg.name);
		installOrder.push(pkg);
	}

	for (const target of targets) {
		const ref: DependencyRef = {name: target};
		if (installed.has(target)) {
			alreadyInstalled.push(target);
			continue;
		}
		const candidate = findBestCandidate(ref);
		if (!candidate) {
			missing.push({requester: '<root>', clause: [ref]});
			continue;
		}
		visit(candidate);
	}

	// Check conflicts for every selected package against both installed and selected packages
	const seenConflicts = new Set<string>();
	function recordConflict(a: string, b: string, reason: string): void {
		const key = a < b ? `${a}|${b}|${reason}` : `${b}|${a}|${reason}`;
		if (seenConflicts.has(key)) {
			return;
		}
		seenConflicts.add(key);
		conflicts.push({packageA: a, packageB: b, reason});
	}

	for (const pkg of installOrder) {
		for (const conf of pkg.conflicts) {
			for (const other of installOrder) {
				if (other.name === pkg.name) continue;
				if (refMatchesPackage(conf, other)) {
					recordConflict(pkg.name, other.name, `${pkg.name} conflicts with ${conf.name}`);
				}
			}
			for (const other of installed.values()) {
				if (other.name === pkg.name) continue;
				if (refMatchesPackage(conf, other)) {
					recordConflict(pkg.name, other.name, `${pkg.name} conflicts with installed ${other.name}`);
				}
			}
		}
	}
	for (const inst of installed.values()) {
		for (const conf of inst.conflicts) {
			for (const pkg of installOrder) {
				if (pkg.name === inst.name) continue;
				if (refMatchesPackage(conf, pkg)) {
					recordConflict(inst.name, pkg.name, `installed ${inst.name} conflicts with ${pkg.name}`);
				}
			}
		}
	}

	return {
		installOrder,
		alreadyInstalled,
		missing,
		conflicts,
		cycles,
	};
}
