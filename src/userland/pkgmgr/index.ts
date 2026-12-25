import {findReleaseChecksum, parsePackagesGz, parsePackagesText, parseReleaseText} from './aptRepo.ts';
import {extractArchiveToFs, unpackDeb, unpackRpm} from './archive.ts';
import {parsePrimaryXmlGz, parseRepomdXml} from './dnfRepo.ts';
import {resolveDependencies, type ResolutionResult} from './resolver.ts';
import {
	decodeUtf8,
	encodeUtf8,
	joinRepoUrl,
	parentDir,
	sha256Hex,
	type FetchLike,
	type InstalledPackage,
	type PackageEntry,
	type SessionFs,
} from './types.ts';

export * from './types.ts';
export * from './aptRepo.ts';
export * from './dnfRepo.ts';
export * from './resolver.ts';
export * from './archive.ts';

export interface AptRepoConfig {
	name: string;
	format: 'deb';
	baseUrl: string;
	suite: string;
	component: string;
	arch: string;
	releasePath?: string;
	packagesPath?: string;
	requireRelease?: boolean;
}

export interface DnfRepoConfig {
	name: string;
	format: 'rpm';
	baseUrl: string;
	repomdPath?: string;
}

export type RepoConfig = AptRepoConfig | DnfRepoConfig;

export interface PackageManagerOptions {
	fs: SessionFs;
	fetch?: FetchLike;
	dbPath?: string;
	root?: string;
	repos?: RepoConfig[];
}

export interface UpdateSummary {
	reposUpdated: string[];
	packageCount: number;
}

export interface InstallResult {
	installed: InstalledPackage[];
	alreadyInstalled: string[];
	cycles: string[][];
}

export interface RemoveResult {
	removed: string[];
	filesRemoved: number;
}

const DEFAULT_DB_PATH = '/var/lib/vibeos-pkgmgr/installed.json';

export class PackageManager {
	private readonly fs: SessionFs;
	private readonly fetchFn: FetchLike;
	private readonly dbPath: string;
	private readonly root: string;
	private readonly repos: RepoConfig[] = [];
	private readonly repoBaseUrls = new Map<string, string>();
	private readonly catalog: PackageEntry[] = [];
	private readonly installed = new Map<string, InstalledPackage>();
	private dbLoaded = false;

	constructor(options: PackageManagerOptions) {
		this.fs = options.fs;
		this.fetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
		this.dbPath = options.dbPath ?? DEFAULT_DB_PATH;
		this.root = options.root ?? '';
		if (options.repos) {
			for (const repo of options.repos) {
				this.addRepo(repo);
			}
		}
	}

	addRepo(repo: RepoConfig): void {
		this.repos.push(repo);
		this.repoBaseUrls.set(repo.name, repo.baseUrl);
	}

	private async ensureDbLoaded(): Promise<void> {
		if (this.dbLoaded) {
			return;
		}
		this.dbLoaded = true;
		if (!this.fs.readFile) {
			return;
		}
		const bytes = await this.fs.readFile(this.dbPath);
		if (!bytes || bytes.length === 0) {
			return;
		}
		const parsed = JSON.parse(decodeUtf8(bytes)) as InstalledPackage[];
		for (const pkg of parsed) {
			this.installed.set(pkg.name, pkg);
		}
	}

	private async saveDb(): Promise<void> {
		const list = [...this.installed.values()].sort((a, b) => a.name.localeCompare(b.name));
		await this.fs.mkdir(parentDir(this.dbPath), {recursive: true});
		await this.fs.writeFile(this.dbPath, encodeUtf8(JSON.stringify(list, null, 2)));
	}

	private async fetchBytes(url: string): Promise<Uint8Array> {
		const res = await this.fetchFn(url);
		if (!res.ok) {
			throw new Error(`HTTP ${res.status} fetching ${url}`);
		}
		return new Uint8Array(await res.arrayBuffer());
	}

	private async verifySha256(bytes: Uint8Array, expected: string | undefined, label: string): Promise<void> {
		if (!expected) {
			return;
		}
		const actual = await sha256Hex(bytes);
		if (actual.toLowerCase() !== expected.toLowerCase()) {
			throw new Error(`SHA-256 mismatch for ${label}: expected ${expected}, got ${actual}`);
		}
	}

	async update(): Promise<UpdateSummary> {
		await this.ensureDbLoaded();
		this.catalog.length = 0;
		const reposUpdated: string[] = [];

		for (const repo of this.repos) {
			if (repo.format === 'deb') {
				const pkgs = await this.updateAptRepo(repo);
				this.catalog.push(...pkgs);
			} else {
				const pkgs = await this.updateDnfRepo(repo);
				this.catalog.push(...pkgs);
			}
			reposUpdated.push(repo.name);
		}

		return {
			reposUpdated,
			packageCount: this.catalog.length,
		};
	}

	private async updateAptRepo(repo: AptRepoConfig): Promise<PackageEntry[]> {
		const releaseRel = repo.releasePath ?? `dists/${repo.suite}/Release`;
		let releaseInfo = null;
		try {
			const releaseBytes = await this.fetchBytes(joinRepoUrl(repo.baseUrl, releaseRel));
			releaseInfo = parseReleaseText(decodeUtf8(releaseBytes));
		} catch (err) {
			if (repo.requireRelease) {
				throw err;
			}
		}

		const relPackagesPath = repo.packagesPath ?? `${repo.component}/binary-${repo.arch}/Packages.gz`;
		const distPackagesPath = repo.packagesPath ?? `dists/${repo.suite}/${relPackagesPath}`;
		const bytes = await this.fetchBytes(joinRepoUrl(repo.baseUrl, distPackagesPath));

		if (releaseInfo) {
			const expected = findReleaseChecksum(releaseInfo, relPackagesPath)
				?? findReleaseChecksum(releaseInfo, distPackagesPath);
			if (expected) {
				await this.verifySha256(bytes, expected.hash, distPackagesPath);
			}
		}

		if (distPackagesPath.endsWith('.gz')) {
			return parsePackagesGz(bytes, repo.name);
		}
		return parsePackagesText(decodeUtf8(bytes), repo.name);
	}

	private async updateDnfRepo(repo: DnfRepoConfig): Promise<PackageEntry[]> {
		const repomdPath = repo.repomdPath ?? 'repodata/repomd.xml';
		const repomdBytes = await this.fetchBytes(joinRepoUrl(repo.baseUrl, repomdPath));
		const repomd = parseRepomdXml(decodeUtf8(repomdBytes));
		const primary = repomd.data.primary;
		if (!primary) {
			throw new Error(`repomd.xml for ${repo.name} is missing a primary metadata entry`);
		}
		const primaryBytes = await this.fetchBytes(joinRepoUrl(repo.baseUrl, primary.location));
		if (primary.checksumType === 'sha256') {
			await this.verifySha256(primaryBytes, primary.checksum, primary.location);
		}
		return parsePrimaryXmlGz(primaryBytes, repo.name);
	}

	search(query: string): PackageEntry[] {
		const needle = query.trim().toLowerCase();
		if (!needle) {
			return [...this.catalog];
		}
		return this.catalog.filter(pkg =>
			pkg.name.toLowerCase().includes(needle)
			|| (pkg.summary?.toLowerCase().includes(needle) ?? false)
			|| (pkg.description?.toLowerCase().includes(needle) ?? false),
		);
	}

	resolve(names: string[]): ResolutionResult {
		return resolveDependencies(names, this.catalog, this.installed);
	}

	async install(names: string[]): Promise<InstallResult> {
		await this.ensureDbLoaded();
		const plan = this.resolve(names);
		if (plan.missing.length > 0) {
			const detail = plan.missing
				.map(m => `${m.requester}: ${m.clause.map(r => r.name).join(' | ')}`)
				.join(', ');
			throw new Error(`Unresolved dependencies: ${detail}`);
		}
		if (plan.conflicts.length > 0) {
			const detail = plan.conflicts.map(c => c.reason).join('; ');
			throw new Error(`Package conflicts: ${detail}`);
		}

		const newlyInstalled: InstalledPackage[] = [];
		for (const pkg of plan.installOrder) {
			const baseUrl = pkg.repo ? this.repoBaseUrls.get(pkg.repo) : undefined;
			if (!baseUrl) {
				throw new Error(`Unknown repository ${pkg.repo ?? '<none>'} for package ${pkg.name}`);
			}
			const url = joinRepoUrl(baseUrl, pkg.filename);
			const archiveBytes = await this.fetchBytes(url);
			await this.verifySha256(archiveBytes, pkg.sha256, pkg.filename);

			const unpacked = pkg.format === 'deb'
				? await unpackDeb(archiveBytes)
				: await unpackRpm(archiveBytes);
			const files = await extractArchiveToFs(unpacked.entries, this.fs, this.root);

			const record: InstalledPackage = {
				name: pkg.name,
				version: pkg.version,
				arch: pkg.arch,
				format: pkg.format,
				repo: pkg.repo,
				files,
				provides: pkg.provides,
				depends: pkg.depends,
				preDepends: pkg.preDepends,
				conflicts: pkg.conflicts,
				installedAt: new Date().toISOString(),
			};
			this.installed.set(pkg.name, record);
			newlyInstalled.push(record);
		}

		await this.saveDb();
		return {
			installed: newlyInstalled,
			alreadyInstalled: plan.alreadyInstalled,
			cycles: plan.cycles,
		};
	}

	async listInstalled(): Promise<InstalledPackage[]> {
		await this.ensureDbLoaded();
		return [...this.installed.values()].sort((a, b) => a.name.localeCompare(b.name));
	}

	async remove(names: string[], options?: {force?: boolean}): Promise<RemoveResult> {
		await this.ensureDbLoaded();
		const targetSet = new Set(names);
		const removed: string[] = [];
		let filesRemoved = 0;

		if (!options?.force) {
			for (const inst of this.installed.values()) {
				if (targetSet.has(inst.name)) {
					continue;
				}
				for (const clause of [...inst.preDepends, ...inst.depends]) {
					if (clause.every(ref => targetSet.has(ref.name))) {
						throw new Error(`Cannot remove ${clause.map(r => r.name).join('|')}: required by ${inst.name}`);
					}
				}
			}
		}

		for (const name of names) {
			const record = this.installed.get(name);
			if (!record) {
				continue;
			}
			if (this.fs.unlink) {
				for (const file of [...record.files].reverse()) {
					await this.fs.unlink(file);
					filesRemoved++;
				}
			}
			this.installed.delete(name);
			removed.push(name);
		}

		await this.saveDb();
		return {removed, filesRemoved};
	}
}
