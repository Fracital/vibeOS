// LiveEncryptedFs: wraps any GuestFsBackend with authentic gocryptfs v2 storage
// and an online parallel background migrator that encrypts or decrypts /home/user
// while the OS continues reading and writing at full speed.
import {
	fsError,
	normalizePath,
	type FSMutation,
	type GuestFsBackend,
	type GuestStat,
	type Inode,
} from '../../dom/guestFs';
import {
	GOCRYPTFS_CONF_NAME,
	GOCRYPTFS_DIRIV_LEN,
	GOCRYPTFS_DIRIV_NAME,
	ciphertextSizeToPlaintextSize,
	createGocryptfsConf,
	hashLongName,
	isLongCipherName,
	isLongNameHash,
	isLongNameSidecar,
	randomBytes,
	rewrapPassphraseSlot,
	rewrapRecoverySlot,
	unlockGocryptfsConf,
	type DerivedKeys,
	type GocryptfsConf,
	type InitConfOptions,
} from './format';
import { CryptoWorkerPool, type CryptoWorkerPoolOptions } from './workerPool';

export type FileMigrationState = 'plain' | 'migrating' | 'encrypted';
export type LiveMigrationState = 'idle' | 'encrypting' | 'decrypting' | 'paused';

export interface LiveEncryptionJournal {
	version: 1;
	targetMode: 'plain' | 'encrypted';
	migrationMode: LiveMigrationState;
	files: Record<string, FileMigrationState>;
}

export interface LiveEncryptionStatus {
	state: LiveMigrationState;
	targetMode: 'plain' | 'encrypted';
	locked: boolean;
	initialized: boolean;
	filesDone: number;
	filesTotal: number;
	bytesDone: number;
	bytesTotal: number;
	throughputMBs: number;
	currentPath: string;
	lastError: string | null;
}

export interface LiveEncryptedFsOptions {
	vaultRoot?: string;
	journalPath?: string;
	workerPool?: CryptoWorkerPoolOptions;
	maxConcurrentFiles?: number;
}

const DEFAULT_VAULT_ROOT = '/.vibeos-vault';
const DEFAULT_JOURNAL_PATH = '/.vibeos-gocryptfs-journal.json';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const joinPath = (dir: string, name: string): string => (dir === '/' ? '/' + name : dir + '/' + name);

const isEnoent = (error: unknown): boolean =>
	error instanceof Error && (error as { code?: string }).code === 'ENOENT';

// Per-path FIFO async mutex preventing races between live writes and background migration.
class PathLockManager {
	private chains = new Map<string, Promise<void>>();

	async run<T>(path: string, task: () => Promise<T>): Promise<T> {
		const prev = this.chains.get(path) ?? Promise.resolve();
		let release!: () => void;
		const next = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = prev.then(() => next);
		this.chains.set(path, tail);
		await prev;
		try {
			return await task();
		} finally {
			release();
			if (this.chains.get(path) === tail) this.chains.delete(path);
		}
	}
}

export class LiveEncryptedFs implements GuestFsBackend {
	readonly backing: GuestFsBackend;
	readonly vaultRoot: string;
	readonly journalPath: string;
	readonly pool: CryptoWorkerPool;

	private maxConcurrentFiles: number;
	private pathLocks = new PathLockManager();
	private journalLock = new PathLockManager();
	private dirIvCache = new Map<string, Uint8Array>();
	private keys: DerivedKeys | null = null;
	private confCache: GocryptfsConf | null = null;
	private journal: LiveEncryptionJournal = {
		version: 1,
		targetMode: 'plain',
		migrationMode: 'idle',
		files: {},
	};
	private journalLoaded = false;

	private status: LiveEncryptionStatus = {
		state: 'idle',
		targetMode: 'plain',
		locked: true,
		initialized: false,
		filesDone: 0,
		filesTotal: 0,
		bytesDone: 0,
		bytesTotal: 0,
		throughputMBs: 0,
		currentPath: '',
		lastError: null,
	};
	private progressListeners = new Set<(status: LiveEncryptionStatus) => void>();
	private fsListeners = new Set<(event: FSMutation) => void>();
	private paused = false;
	private activeMigration: Promise<void> | null = null;
	private openHandles = new Map<
		number,
		{ path: string; contents: Uint8Array; appendOnly: boolean; dirty: boolean; closed: boolean }
	>();
	private nextHandleId = 1;

	constructor(backing: GuestFsBackend, options: LiveEncryptedFsOptions = {}) {
		this.backing = backing;
		this.vaultRoot = normalizePath(options.vaultRoot ?? DEFAULT_VAULT_ROOT);
		this.journalPath = normalizePath(options.journalPath ?? DEFAULT_JOURNAL_PATH);
		this.pool = new CryptoWorkerPool(options.workerPool);
		this.maxConcurrentFiles = Math.max(1, Math.min(options.maxConcurrentFiles ?? this.pool.concurrency, 8));
	}

	private isInternalPath(path: string): boolean {
		const norm = normalizePath(path);
		return (
			norm === this.journalPath ||
			norm === this.vaultRoot ||
			norm.startsWith(this.vaultRoot + '/')
		);
	}

	private guardPublic(path: string, syscall: string): string {
		const norm = normalizePath(path);
		if (this.isInternalPath(norm)) throw fsError('EACCES', syscall, norm);
		return norm;
	}

	private confPath(): string {
		return joinPath(this.vaultRoot, GOCRYPTFS_CONF_NAME);
	}

	private emitProgress(): void {
		const snap = this.getStatus();
		for (const cb of this.progressListeners) {
			try {
				cb(snap);
			} catch {
				// listener errors do not halt migration
			}
		}
	}

	private emitFs(event: FSMutation): void {
		for (const cb of this.fsListeners) {
			try {
				cb(event);
			} catch {
				// ignore listener errors
			}
		}
	}

	private async ensureJournalLoaded(): Promise<void> {
		if (this.journalLoaded) return;
		this.journalLoaded = true;
		try {
			const raw = await this.backing.readFile(this.journalPath);
			const parsed = JSON.parse(raw) as Partial<LiveEncryptionJournal>;
			if (parsed && parsed.version === 1 && parsed.files && typeof parsed.files === 'object') {
				this.journal = {
					version: 1,
					targetMode: parsed.targetMode === 'encrypted' ? 'encrypted' : 'plain',
					migrationMode: parsed.migrationMode ?? 'idle',
					files: { ...parsed.files },
				};
			}
		} catch (error) {
			if (!isEnoent(error)) {
				this.status.lastError = error instanceof Error ? error.message : String(error);
			}
		}
		const conf = await this.getConf();
		this.status.initialized = conf !== null;
		this.status.targetMode = this.journal.targetMode;
		this.status.locked = this.keys === null;
	}

	private async persistJournal(): Promise<void> {
		await this.journalLock.run('__journal__', async () => {
			await this.backing.writeFile(this.journalPath, JSON.stringify(this.journal));
		});
	}

	async getConf(): Promise<GocryptfsConf | null> {
		if (this.confCache) return this.confCache;
		try {
			const raw = await this.backing.readFile(this.confPath());
			this.confCache = JSON.parse(raw) as GocryptfsConf;
			return this.confCache;
		} catch (error) {
			if (isEnoent(error)) return null;
			throw error;
		}
	}

	async isInitialized(): Promise<boolean> {
		return (await this.getConf()) !== null;
	}

	isUnlocked(): boolean {
		return this.keys !== null;
	}

	async isEncryptedAndLocked(): Promise<boolean> {
		await this.ensureJournalLoaded();
		if (this.keys !== null) return false;
		const conf = await this.getConf();
		if (!conf) return false;
		if (this.journal.targetMode === 'encrypted') return true;
		return Object.values(this.journal.files).some((s) => s === 'encrypted' || s === 'migrating');
	}

	async initVault(
		passphrase: string,
		options: InitConfOptions = {}
	): Promise<{ conf: GocryptfsConf; recoveryKey: string; recoveryKeyId: string }> {
		await this.ensureJournalLoaded();
		if (!passphrase) throw new Error('passphrase must not be empty');
		const { conf, keys, recoveryKey, recoveryKeyId } = await createGocryptfsConf(passphrase, options);
		await this.backing.mkdir(this.vaultRoot, { recursive: true });
		await this.backing.writeFile(this.confPath(), JSON.stringify(conf, null, 2));
		// Create root diriv for the vault root directory.
		const rootDirIv = randomBytes(GOCRYPTFS_DIRIV_LEN);
		await this.backing.writeFileBytes(joinPath(this.vaultRoot, GOCRYPTFS_DIRIV_NAME), rootDirIv);
		this.dirIvCache.clear();
		this.dirIvCache.set(this.vaultRoot, rootDirIv);
		this.confCache = conf;
		this.keys = keys;
		await this.pool.setKeys(keys.contentKey, keys.emeKey);
		this.status.initialized = true;
		this.status.locked = false;
		this.status.lastError = null;
		await this.persistJournal();
		this.emitProgress();
		return { conf, recoveryKey, recoveryKeyId };
	}

	async unlock(secret: string): Promise<{ method: 'passphrase' | 'recovery' }> {
		await this.ensureJournalLoaded();
		const conf = await this.getConf();
		if (!conf) throw new Error('vault is not initialized');
		const { keys, method } = await unlockGocryptfsConf(conf, secret);
		this.keys = keys;
		this.dirIvCache.clear();
		await this.pool.setKeys(keys.contentKey, keys.emeKey);
		this.status.locked = false;
		this.status.initialized = true;
		this.status.lastError = null;
		this.emitProgress();
		return { method };
	}

	lock(): void {
		this.paused = true;
		this.keys = null;
		this.dirIvCache.clear();
		this.pool.clearKeys();
		this.status.locked = true;
		if (this.status.state === 'encrypting' || this.status.state === 'decrypting') {
			this.status.state = 'paused';
		}
		this.emitProgress();
	}

	async changePassphrase(currentSecret: string, newPassphrase: string): Promise<void> {
		if (!newPassphrase) throw new Error('new passphrase must not be empty');
		const conf = await this.getConf();
		if (!conf) throw new Error('vault is not initialized');
		const { keys } = await unlockGocryptfsConf(conf, currentSecret);
		const updated = await rewrapPassphraseSlot(conf, keys.masterKey, newPassphrase);
		await this.backing.writeFile(this.confPath(), JSON.stringify(updated, null, 2));
		this.confCache = updated;
	}

	async regenerateRecoveryKey(
		currentPassphrase: string
	): Promise<{ recoveryKey: string; recoveryKeyId: string }> {
		const conf = await this.getConf();
		if (!conf) throw new Error('vault is not initialized');
		const { keys } = await unlockGocryptfsConf(conf, currentPassphrase);
		const result = await rewrapRecoverySlot(conf, keys.masterKey);
		await this.backing.writeFile(this.confPath(), JSON.stringify(result.conf, null, 2));
		this.confCache = result.conf;
		return { recoveryKey: result.recoveryKey, recoveryKeyId: result.recoveryKeyId };
	}

	getStatus(): LiveEncryptionStatus {
		return { ...this.status };
	}

	onProgress(listener: (status: LiveEncryptionStatus) => void): () => void {
		this.progressListeners.add(listener);
		return () => {
			this.progressListeners.delete(listener);
		};
	}

	pause(): void {
		this.paused = true;
		if (this.status.state === 'encrypting' || this.status.state === 'decrypting') {
			this.status.state = 'paused';
			this.journal.migrationMode = 'paused';
			void this.persistJournal();
			this.emitProgress();
		}
	}

	async resume(): Promise<void> {
		await this.ensureJournalLoaded();
		if (!this.keys) throw fsError('EACCES', 'resume', this.vaultRoot, 'vault is locked');
		this.paused = false;
		if (this.journal.targetMode === 'encrypted') {
			await this.startEncryptAll();
		} else {
			await this.startDecryptAll();
		}
	}

	async waitForMigration(): Promise<void> {
		if (this.activeMigration) await this.activeMigration;
	}

	dispose(): void {
		this.paused = true;
		this.pool.terminate();
	}

	// Vault directory IV & encrypted path resolution.
	private async getOrCreateDirIv(vaultDir: string, create: boolean): Promise<Uint8Array | null> {
		const cached = this.dirIvCache.get(vaultDir);
		if (cached) return cached;
		const ivPath = joinPath(vaultDir, GOCRYPTFS_DIRIV_NAME);
		try {
			const bytes = await this.backing.readFileBytes(ivPath);
			if (bytes.length === GOCRYPTFS_DIRIV_LEN) {
				this.dirIvCache.set(vaultDir, bytes);
				return bytes;
			}
		} catch (error) {
			if (!isEnoent(error)) throw error;
		}
		if (!create) return null;
		await this.backing.mkdir(vaultDir, { recursive: true });
		const fresh = randomBytes(GOCRYPTFS_DIRIV_LEN);
		await this.backing.writeFileBytes(ivPath, fresh);
		this.dirIvCache.set(vaultDir, fresh);
		return fresh;
	}

	private async resolveVaultPath(
		virtualPath: string,
		createDirs: boolean
	): Promise<{ vaultPath: string; sidecarPath?: string; cipherName?: string } | null> {
		const norm = normalizePath(virtualPath);
		if (norm === '/') return { vaultPath: this.vaultRoot };
		const parts = norm.split('/').filter(Boolean);
		let currentVaultDir = this.vaultRoot;
		for (let i = 0; i < parts.length; i++) {
			const dirIv = await this.getOrCreateDirIv(currentVaultDir, createDirs);
			if (!dirIv) return null;
			const cipherName = await this.pool.encryptName(parts[i], dirIv);
			let diskName = cipherName;
			let sidecarPath: string | undefined;
			if (isLongCipherName(cipherName)) {
				const hashed = await hashLongName(cipherName);
				diskName = hashed.hashName;
				sidecarPath = joinPath(currentVaultDir, hashed.sidecarName);
			}
			const nextPath = joinPath(currentVaultDir, diskName);
			if (i < parts.length - 1) {
				if (createDirs) {
					await this.backing.mkdir(nextPath, { recursive: true });
					if (sidecarPath) {
						await this.backing.writeFile(sidecarPath, cipherName);
					}
					await this.getOrCreateDirIv(nextPath, true);
				} else if (!(await this.backing.exists(nextPath))) {
					return null;
				}
				currentVaultDir = nextPath;
			} else {
				return { vaultPath: nextPath, sidecarPath, cipherName };
			}
		}
		return { vaultPath: currentVaultDir };
	}

	private requireUnlocked(syscall: string, path: string): void {
		if (!this.keys) throw fsError('EACCES', syscall, path, 'encrypted vault is locked');
	}

	// Recursively walk plaintext files in backing store (excluding internal vault/journal).
	private async collectPlainFiles(dir = '/', out: string[] = []): Promise<string[]> {
		let names: string[];
		try {
			names = await this.backing.readdir(dir);
		} catch (error) {
			if (isEnoent(error)) return out;
			throw error;
		}
		for (const name of names) {
			const full = joinPath(dir, name);
			if (this.isInternalPath(full)) continue;
			const st = await this.backing.lstat(full);
			if (st.isDirectory) {
				await this.collectPlainFiles(full, out);
			} else if (st.isFile) {
				out.push(full);
			}
		}
		return out;
	}

	// Recursively walk encrypted files inside vaultRoot and map back to virtual plaintext paths.
	private async collectEncryptedFiles(
		vaultDir = this.vaultRoot,
		virtualDir = '/',
		out: string[] = []
	): Promise<string[]> {
		const dirIv = await this.getOrCreateDirIv(vaultDir, false);
		if (!dirIv) return out;
		let names: string[];
		try {
			names = await this.backing.readdir(vaultDir);
		} catch (error) {
			if (isEnoent(error)) return out;
			throw error;
		}
		for (const name of names) {
			if (name === GOCRYPTFS_CONF_NAME || name === GOCRYPTFS_DIRIV_NAME || isLongNameSidecar(name)) continue;
			const fullVault = joinPath(vaultDir, name);
			let cipherName = name;
			if (isLongNameHash(name)) {
				try {
					cipherName = await this.backing.readFile(fullVault + '.name');
				} catch {
					continue;
				}
			}
			let plainName: string;
			try {
				plainName = await this.pool.decryptName(cipherName, dirIv);
			} catch {
				continue;
			}
			const fullVirtual = joinPath(virtualDir, plainName);
			const st = await this.backing.lstat(fullVault);
			if (st.isDirectory) {
				await this.collectEncryptedFiles(fullVault, fullVirtual, out);
			} else if (st.isFile) {
				out.push(fullVirtual);
			}
		}
		return out;
	}

	private async removePlainAndEmptyParents(path: string): Promise<void> {
		try {
			await this.backing.rm(path);
		} catch (error) {
			if (!isEnoent(error)) throw error;
		}
	}

	private async removeVaultEntry(virtualPath: string): Promise<void> {
		const resolved = await this.resolveVaultPath(virtualPath, false);
		if (!resolved) return;
		try {
			await this.backing.rm(resolved.vaultPath, { recursive: true });
		} catch (error) {
			if (!isEnoent(error)) throw error;
		}
		if (resolved.sidecarPath) {
			try {
				await this.backing.rm(resolved.sidecarPath);
			} catch {
				// ignore missing sidecar
			}
		}
	}

	// Online background migration: encrypt all plaintext files into vault in parallel.
	async startEncryptAll(): Promise<void> {
		await this.ensureJournalLoaded();
		this.requireUnlocked('encrypt', '/');
		if (this.activeMigration) await this.activeMigration;
		this.paused = false;
		this.journal.targetMode = 'encrypted';
		this.journal.migrationMode = 'encrypting';
		await this.persistJournal();

		const plainFiles = await this.collectPlainFiles('/');
		let totalBytes = 0;
		for (const file of plainFiles) {
			try {
				totalBytes += (await this.backing.stat(file)).size;
			} catch {
				// file may have been removed concurrently
			}
		}

		this.status = {
			...this.status,
			state: 'encrypting',
			targetMode: 'encrypted',
			filesDone: 0,
			filesTotal: plainFiles.length,
			bytesDone: 0,
			bytesTotal: totalBytes,
			throughputMBs: 0,
			currentPath: '',
			lastError: null,
		};
		this.emitProgress();

		const startedAt = performance.now();
		this.activeMigration = this.runMigrationQueue(plainFiles, 'encrypt', startedAt).finally(() => {
			this.activeMigration = null;
		});
		return this.activeMigration;
	}

	// Online background migration: decrypt all vault files back to plaintext in parallel.
	async startDecryptAll(): Promise<void> {
		await this.ensureJournalLoaded();
		this.requireUnlocked('decrypt', '/');
		if (this.activeMigration) await this.activeMigration;
		this.paused = false;
		this.journal.targetMode = 'plain';
		this.journal.migrationMode = 'decrypting';
		await this.persistJournal();

		const encryptedFiles = await this.collectEncryptedFiles();
		let totalBytes = 0;
		for (const file of encryptedFiles) {
			const resolved = await this.resolveVaultPath(file, false);
			if (!resolved) continue;
			try {
				totalBytes += ciphertextSizeToPlaintextSize((await this.backing.stat(resolved.vaultPath)).size);
			} catch {
				// file may have been removed concurrently
			}
		}

		this.status = {
			...this.status,
			state: 'decrypting',
			targetMode: 'plain',
			filesDone: 0,
			filesTotal: encryptedFiles.length,
			bytesDone: 0,
			bytesTotal: totalBytes,
			throughputMBs: 0,
			currentPath: '',
			lastError: null,
		};
		this.emitProgress();

		const startedAt = performance.now();
		this.activeMigration = this.runMigrationQueue(encryptedFiles, 'decrypt', startedAt).finally(() => {
			this.activeMigration = null;
		});
		return this.activeMigration;
	}

	private async runMigrationQueue(
		files: string[],
		direction: 'encrypt' | 'decrypt',
		startedAt: number
	): Promise<void> {
		let cursor = 0;
		const worker = async (): Promise<void> => {
			while (!this.paused && this.keys !== null) {
				const idx = cursor++;
				if (idx >= files.length) return;
				const path = files[idx];
				try {
					const migratedBytes = await this.migrateOneFile(path, direction);
					this.status.filesDone++;
					this.status.bytesDone += migratedBytes;
					this.status.currentPath = path;
					const elapsedSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
					this.status.throughputMBs = Number(((this.status.bytesDone / (1024 * 1024)) / elapsedSec).toFixed(2));
					this.emitProgress();
				} catch (error) {
					this.status.lastError = error instanceof Error ? error.message : String(error);
					this.emitProgress();
				}
			}
		};

		const workers: Promise<void>[] = [];
		const count = Math.min(this.maxConcurrentFiles, Math.max(1, files.length));
		for (let i = 0; i < count; i++) workers.push(worker());
		await Promise.all(workers);

		if (this.paused || this.keys === null) {
			this.status.state = 'paused';
			this.journal.migrationMode = 'paused';
		} else {
			this.status.state = 'idle';
			this.journal.migrationMode = 'idle';
			this.status.currentPath = '';
		}
		await this.persistJournal();
		this.emitProgress();
	}

	private async migrateOneFile(path: string, direction: 'encrypt' | 'decrypt'): Promise<number> {
		return this.pathLocks.run(path, async () => {
			if (!this.keys) return 0;
			if (direction === 'encrypt') {
				if (this.journal.files[path] === 'encrypted') return 0;
				let plain: Uint8Array;
				try {
					plain = await this.backing.readFileBytes(path);
				} catch (error) {
					if (isEnoent(error)) return 0;
					throw error;
				}
				this.journal.files[path] = 'migrating';
				await this.persistJournal();
				const encrypted = await this.pool.encryptFile(plain);
				const resolved = await this.resolveVaultPath(path, true);
				if (!resolved) throw fsError('EIO', 'encrypt', path);
				await this.backing.writeFileBytes(resolved.vaultPath, encrypted);
				if (resolved.sidecarPath && resolved.cipherName) {
					await this.backing.writeFile(resolved.sidecarPath, resolved.cipherName);
				}
				this.journal.files[path] = 'encrypted';
				await this.persistJournal();
				await this.removePlainAndEmptyParents(path);
				return plain.length;
			}
			// direction === 'decrypt'
			if (this.journal.files[path] === 'plain') return 0;
			const resolved = await this.resolveVaultPath(path, false);
			if (!resolved) {
				delete this.journal.files[path];
				await this.persistJournal();
				return 0;
			}
			let cipher: Uint8Array;
			try {
				cipher = await this.backing.readFileBytes(resolved.vaultPath);
			} catch (error) {
				if (isEnoent(error)) return 0;
				throw error;
			}
			this.journal.files[path] = 'migrating';
			await this.persistJournal();
			const plain = await this.pool.decryptFile(cipher);
			const parent = parentOf(path);
			if (parent !== '/') await this.backing.mkdir(parent, { recursive: true });
			await this.backing.writeFileBytes(path, plain);
			this.journal.files[path] = 'plain';
			await this.persistJournal();
			await this.removeVaultEntry(path);
			return plain.length;
		});
	}

	private async readBytesInternal(path: string): Promise<Uint8Array> {
		await this.ensureJournalLoaded();
		const state = this.journal.files[path];
		if (state === 'encrypted') {
			this.requireUnlocked('read', path);
			const resolved = await this.resolveVaultPath(path, false);
			if (!resolved) throw fsError('ENOENT', 'read', path);
			const cipher = await this.backing.readFileBytes(resolved.vaultPath);
			return this.pool.decryptFile(cipher);
		}
		if (state === 'migrating') {
			// During migration, prefer whichever copy is complete.
			try {
				return await this.backing.readFileBytes(path);
			} catch (error) {
				if (!isEnoent(error)) throw error;
				this.requireUnlocked('read', path);
				const resolved = await this.resolveVaultPath(path, false);
				if (!resolved) throw fsError('ENOENT', 'read', path);
				return this.pool.decryptFile(await this.backing.readFileBytes(resolved.vaultPath));
			}
		}
		try {
			return await this.backing.readFileBytes(path);
		} catch (error) {
			if (!isEnoent(error)) throw error;
			if (this.keys) {
				const resolved = await this.resolveVaultPath(path, false);
				if (resolved && (await this.backing.exists(resolved.vaultPath))) {
					const cipher = await this.backing.readFileBytes(resolved.vaultPath);
					return this.pool.decryptFile(cipher);
				}
			}
			throw error;
		}
	}

	private async writeBytesInternal(path: string, data: Uint8Array): Promise<void> {
		await this.ensureJournalLoaded();
		if (this.journal.targetMode === 'encrypted') {
			this.requireUnlocked('write', path);
			const encrypted = await this.pool.encryptFile(data);
			const resolved = await this.resolveVaultPath(path, true);
			if (!resolved) throw fsError('EIO', 'write', path);
			await this.backing.writeFileBytes(resolved.vaultPath, encrypted);
			if (resolved.sidecarPath && resolved.cipherName) {
				await this.backing.writeFile(resolved.sidecarPath, resolved.cipherName);
			}
			const prevState = this.journal.files[path];
			this.journal.files[path] = 'encrypted';
			await this.persistJournal();
			if (prevState !== 'encrypted') {
				await this.removePlainAndEmptyParents(path);
			}
			return;
		}
		const parent = parentOf(path);
		if (parent !== '/') await this.backing.mkdir(parent, { recursive: true });
		await this.backing.writeFileBytes(path, data);
		const prevState = this.journal.files[path];
		this.journal.files[path] = 'plain';
		await this.persistJournal();
		if (prevState === 'encrypted' || prevState === 'migrating') {
			await this.removeVaultEntry(path);
		}
	}

	// GuestFsBackend implementation.
	async readFile(path: string): Promise<string> {
		const norm = this.guardPublic(path, 'open');
		const bytes = await this.pathLocks.run(norm, () => this.readBytesInternal(norm));
		return decoder.decode(bytes);
	}

	async readFileBytes(path: string): Promise<Uint8Array> {
		const norm = this.guardPublic(path, 'open');
		return this.pathLocks.run(norm, () => this.readBytesInternal(norm));
	}

	async writeFile(path: string, data: string): Promise<void> {
		const norm = this.guardPublic(path, 'write');
		await this.pathLocks.run(norm, () => this.writeBytesInternal(norm, encoder.encode(data)));
		this.emitFs({ type: 'write', path: norm });
	}

	async writeFileBytes(path: string, data: Uint8Array): Promise<void> {
		const norm = this.guardPublic(path, 'write');
		await this.pathLocks.run(norm, () => this.writeBytesInternal(norm, data));
		this.emitFs({ type: 'write', path: norm });
	}

	async writeTextBatch(entries: ReadonlyArray<readonly [path: string, text: string]>): Promise<void> {
		for (const [path, text] of entries) {
			await this.writeFile(path, text);
		}
	}

	async appendFileBytes(path: string, data: Uint8Array): Promise<void> {
		const norm = this.guardPublic(path, 'write');
		await this.pathLocks.run(norm, async () => {
			let prev: Uint8Array = new Uint8Array(0);
			try {
				prev = await this.readBytesInternal(norm);
			} catch (error) {
				if (!isEnoent(error)) throw error;
			}
			const joined = new Uint8Array(prev.length + data.length);
			joined.set(prev, 0);
			joined.set(data, prev.length);
			await this.writeBytesInternal(norm, joined);
		});
		this.emitFs({ type: 'write', path: norm });
	}

	async readdir(path: string): Promise<string[]> {
		const norm = this.guardPublic(path, 'scandir');
		await this.ensureJournalLoaded();
		const names = new Set<string>();
		let foundDir = norm === '/';

		try {
			const plainEntries = await this.backing.readdir(norm);
			foundDir = true;
			for (const entry of plainEntries) {
				if (this.isInternalPath(joinPath(norm, entry))) continue;
				names.add(entry);
			}
		} catch (error) {
			if (!isEnoent(error)) throw error;
		}

		if (this.keys) {
			const resolved = await this.resolveVaultPath(norm, false);
			if (resolved) {
				const dirIv = await this.getOrCreateDirIv(resolved.vaultPath, false);
				if (dirIv) {
					try {
						const vaultEntries = await this.backing.readdir(resolved.vaultPath);
						foundDir = true;
						for (const entry of vaultEntries) {
							if (
								entry === GOCRYPTFS_CONF_NAME ||
								entry === GOCRYPTFS_DIRIV_NAME ||
								isLongNameSidecar(entry)
							) {
								continue;
							}
							let cipherName = entry;
							if (isLongNameHash(entry)) {
								try {
									cipherName = await this.backing.readFile(joinPath(resolved.vaultPath, entry + '.name'));
								} catch {
									continue;
								}
							}
							try {
								names.add(await this.pool.decryptName(cipherName, dirIv));
							} catch {
								// ignore unreadable vault entry
							}
						}
					} catch (error) {
						if (!isEnoent(error)) throw error;
					}
				}
			}
		}

		if (!foundDir) throw fsError('ENOENT', 'scandir', norm);
		return [...names].sort();
	}

	async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
		const norm = this.guardPublic(path, 'mkdir');
		await this.ensureJournalLoaded();
		if (this.journal.targetMode === 'encrypted' && this.keys) {
			const resolved = await this.resolveVaultPath(norm, true);
			if (resolved) {
				await this.backing.mkdir(resolved.vaultPath, { recursive: true });
				if (resolved.sidecarPath && resolved.cipherName) {
					await this.backing.writeFile(resolved.sidecarPath, resolved.cipherName);
				}
				await this.getOrCreateDirIv(resolved.vaultPath, true);
			}
		} else {
			await this.backing.mkdir(norm, options);
		}
		this.emitFs({ type: 'mkdir', path: norm });
	}

	async rm(path: string, options?: { recursive?: boolean }): Promise<void> {
		const norm = this.guardPublic(path, 'rm');
		await this.ensureJournalLoaded();
		await this.pathLocks.run(norm, async () => {
			let removed = false;
			try {
				await this.backing.rm(norm, options);
				removed = true;
			} catch (error) {
				if (!isEnoent(error)) throw error;
			}
			if (this.keys) {
				const resolved = await this.resolveVaultPath(norm, false);
				if (resolved && (await this.backing.exists(resolved.vaultPath))) {
					await this.backing.rm(resolved.vaultPath, options);
					if (resolved.sidecarPath) {
						await this.backing.rm(resolved.sidecarPath).catch(() => {});
					}
					removed = true;
				}
			}
			for (const key of Object.keys(this.journal.files)) {
				if (key === norm || key.startsWith(norm + '/')) delete this.journal.files[key];
			}
			await this.persistJournal();
			if (!removed) throw fsError('ENOENT', 'rm', norm);
		});
		this.emitFs({ type: 'rm', path: norm });
	}

	async exists(path: string): Promise<boolean> {
		const norm = normalizePath(path);
		if (this.isInternalPath(norm)) return false;
		await this.ensureJournalLoaded();
		if (await this.backing.exists(norm)) return true;
		if (this.keys) {
			const resolved = await this.resolveVaultPath(norm, false);
			if (resolved && (await this.backing.exists(resolved.vaultPath))) return true;
		}
		return false;
	}

	private async statInternal(path: string, useLstat: boolean): Promise<GuestStat> {
		const norm = this.guardPublic(path, useLstat ? 'lstat' : 'stat');
		await this.ensureJournalLoaded();
		const state = this.journal.files[norm];
		if (state === 'encrypted') {
			this.requireUnlocked('stat', norm);
			const resolved = await this.resolveVaultPath(norm, false);
			if (!resolved) throw fsError('ENOENT', 'stat', norm);
			const st = useLstat
				? await this.backing.lstat(resolved.vaultPath)
				: await this.backing.stat(resolved.vaultPath);
			return st.isFile
				? { ...st, size: ciphertextSizeToPlaintextSize(st.size) }
				: st;
		}
		try {
			return useLstat ? await this.backing.lstat(norm) : await this.backing.stat(norm);
		} catch (error) {
			if (!isEnoent(error)) throw error;
			if (this.keys) {
				const resolved = await this.resolveVaultPath(norm, false);
				if (resolved && (await this.backing.exists(resolved.vaultPath))) {
					const st = useLstat
						? await this.backing.lstat(resolved.vaultPath)
						: await this.backing.stat(resolved.vaultPath);
					return st.isFile
						? { ...st, size: ciphertextSizeToPlaintextSize(st.size) }
						: st;
				}
			}
			throw error;
		}
	}

	stat(path: string): Promise<GuestStat> {
		return this.statInternal(path, false);
	}

	lstat(path: string): Promise<GuestStat> {
		return this.statInternal(path, true);
	}

	private async renameImpl(from: string, to: string, noReplace: boolean): Promise<void> {
		const src = this.guardPublic(from, 'rename');
		const dst = this.guardPublic(to, 'rename');
		await this.ensureJournalLoaded();
		if (noReplace && (await this.exists(dst))) throw fsError('EEXIST', 'rename', dst);
		const st = await this.stat(src);
		if (st.isFile) {
			const data = await this.readFileBytes(src);
			await this.writeFileBytes(dst, data);
			await this.rm(src);
		} else {
			await this.mkdir(dst, { recursive: true });
			for (const entry of await this.readdir(src)) {
				await this.renameImpl(joinPath(src, entry), joinPath(dst, entry), false);
			}
			await this.rm(src, { recursive: true });
		}
		this.emitFs({ type: 'rename', path: dst, previousPath: src });
	}

	rename(from: string, to: string): Promise<void> {
		return this.renameImpl(from, to, false);
	}

	renameNoReplace(from: string, to: string): Promise<void> {
		return this.renameImpl(from, to, true);
	}

	subscribe(listener: (event: FSMutation) => void): () => void {
		this.fsListeners.add(listener);
		return () => {
			this.fsListeners.delete(listener);
		};
	}

	symlink(target: string, path: string): Promise<void> {
		return this.backing.symlink(target, this.guardPublic(path, 'symlink'));
	}

	readlink(path: string): Promise<string> {
		return this.backing.readlink(this.guardPublic(path, 'readlink'));
	}

	async chmod(path: string, mode: number): Promise<void> {
		const norm = this.guardPublic(path, 'chmod');
		if (this.journal.files[norm] === 'encrypted' && this.keys) {
			const resolved = await this.resolveVaultPath(norm, false);
			if (resolved) {
				await this.backing.chmod(resolved.vaultPath, mode);
				return;
			}
		}
		await this.backing.chmod(norm, mode);
	}

	async chown(path: string, uid: number, gid: number): Promise<void> {
		const norm = this.guardPublic(path, 'chown');
		if (this.journal.files[norm] === 'encrypted' && this.keys) {
			const resolved = await this.resolveVaultPath(norm, false);
			if (resolved) {
				await this.backing.chown(resolved.vaultPath, uid, gid);
				return;
			}
		}
		await this.backing.chown(norm, uid, gid);
	}

	async utimes(path: string, atimeMs: number, mtimeMs: number): Promise<void> {
		const norm = this.guardPublic(path, 'utime');
		if (this.journal.files[norm] === 'encrypted' && this.keys) {
			const resolved = await this.resolveVaultPath(norm, false);
			if (resolved) {
				await this.backing.utimes(resolved.vaultPath, atimeMs, mtimeMs);
				return;
			}
		}
		await this.backing.utimes(norm, atimeMs, mtimeMs);
	}

	inodes(): Promise<ReadonlyMap<string, Inode>> {
		return this.backing.inodes();
	}

	cachedInodes(): ReadonlyMap<string, Inode> {
		return this.backing.cachedInodes();
	}

	usage(): Promise<{ used: number; quota: number | null }> {
		return this.backing.usage();
	}

	async openHandle(
		path: string,
		flags: number
	): Promise<{ handle: number; size: number; appendOnly: boolean }> {
		const norm = this.guardPublic(path, 'open');
		const O_CREAT = 64;
		const O_TRUNC = 512;
		const O_APPEND = 1024;
		let contents: Uint8Array = new Uint8Array(0);
		const exists = await this.exists(norm);
		if (!exists && !(flags & O_CREAT)) throw fsError('ENOENT', 'open', norm);
		if (exists && !(flags & O_TRUNC)) {
			contents = await this.readFileBytes(norm);
		} else if (!exists || flags & O_TRUNC) {
			await this.writeFileBytes(norm, contents);
		}
		const handle = this.nextHandleId++;
		const appendOnly = (flags & O_APPEND) !== 0;
		this.openHandles.set(handle, { path: norm, contents, appendOnly, dirty: false, closed: false });
		return { handle, size: contents.length, appendOnly };
	}

	async readHandle(
		handle: number,
		length: number,
		position: number
	): Promise<{ bytes: Uint8Array; bytesRead: number }> {
		const rec = this.openHandles.get(handle);
		if (!rec || rec.closed) throw fsError('EBADF', 'read');
		const start = Math.max(0, Math.min(position, rec.contents.length));
		const bytes = rec.contents.slice(start, Math.min(rec.contents.length, start + length));
		return { bytes, bytesRead: bytes.length };
	}

	async writeHandle(handle: number, data: Uint8Array, position: number): Promise<{ bytesWritten: number }> {
		const rec = this.openHandles.get(handle);
		if (!rec || rec.closed) throw fsError('EBADF', 'write');
		const at = rec.appendOnly ? rec.contents.length : Math.max(0, position);
		const next = new Uint8Array(Math.max(rec.contents.length, at + data.length));
		next.set(rec.contents);
		next.set(data, at);
		rec.contents = next;
		rec.dirty = true;
		return { bytesWritten: data.length };
	}

	async closeHandle(handle: number): Promise<void> {
		const rec = this.openHandles.get(handle);
		if (!rec || rec.closed) throw fsError('EBADF', 'close');
		rec.closed = true;
		try {
			if (rec.dirty) await this.writeFileBytes(rec.path, rec.contents);
		} finally {
			this.openHandles.delete(handle);
		}
	}

	async fstatHandle(handle: number): Promise<GuestStat> {
		const rec = this.openHandles.get(handle);
		if (!rec || rec.closed) throw fsError('EBADF', 'fstat');
		const st = await this.stat(rec.path);
		return { ...st, size: rec.contents.length };
	}

	async ftruncateHandle(handle: number, length: number): Promise<void> {
		const rec = this.openHandles.get(handle);
		if (!rec || rec.closed) throw fsError('EBADF', 'ftruncate');
		const next = new Uint8Array(Math.max(0, length));
		next.set(rec.contents.subarray(0, Math.min(rec.contents.length, next.length)));
		rec.contents = next;
		rec.dirty = true;
	}

	async fsyncHandle(handle: number): Promise<void> {
		const rec = this.openHandles.get(handle);
		if (!rec || rec.closed) throw fsError('EBADF', 'fsync');
		if (!rec.dirty) return;
		await this.writeFileBytes(rec.path, rec.contents);
		rec.dirty = false;
	}
}

export { baseOf };
