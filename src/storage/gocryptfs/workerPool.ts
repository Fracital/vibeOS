// Parallel Web Worker pool for gocryptfs v2 crypto with automatic main-thread fallback.
import {
	GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE,
	GOCRYPTFS_BLOCK_PLAINTEXT_SIZE,
	GOCRYPTFS_FILE_ID_LEN,
	GOCRYPTFS_HEADER_LEN,
	createFileHeader,
	decryptFileBytes,
	decryptFilename,
	encryptFileBytes,
	encryptFilename,
	importContentKey,
	importEmeKey,
	parseFileHeader,
	randomBytes,
} from './format';
import type { WorkerRequest, WorkerResponse } from './cryptoWorker';

interface PendingJob {
	resolve: (res: WorkerResponse) => void;
	reject: (err: Error) => void;
}

interface WorkerSlot {
	worker: Worker;
	pending: Map<number, PendingJob>;
	inFlight: number;
}

export interface CryptoWorkerPoolOptions {
	maxWorkers?: number;
	disableWorkers?: boolean;
}

const CHUNK_BLOCKS = 32; // 128 KiB plaintext per worker batch

export class CryptoWorkerPool {
	readonly concurrency: number;
	private slots: WorkerSlot[] = [];
	private nextId = 1;
	private useWorkers = false;
	private readonly workersEnabled: boolean;
	private localContentKey: CryptoKey | null = null;
	private localEmeKey: CryptoKey | null = null;

	constructor(options: CryptoWorkerPoolOptions = {}) {
		const hw =
			typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
				? navigator.hardwareConcurrency
				: 4;
		this.concurrency = Math.max(1, Math.min(options.maxWorkers ?? hw, 8));
		this.workersEnabled = !options.disableWorkers && typeof Worker !== 'undefined';
	}

	private trySpawnWorkers(): void {
		const created: WorkerSlot[] = [];
		try {
			for (let i = 0; i < this.concurrency; i++) {
				// Keep new URL(...) inline inside new Worker(...) so Vite bundles cryptoWorker.ts as JS instead of emitting a raw .ts asset.
				const worker = new Worker(new URL('./cryptoWorker.ts', import.meta.url), { type: 'module' });
				const slot: WorkerSlot = { worker, pending: new Map(), inFlight: 0 };
				worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
					const res = event.data;
					const job = slot.pending.get(res.id);
					if (!job) return;
					slot.pending.delete(res.id);
					slot.inFlight = Math.max(0, slot.inFlight - 1);
					if (res.ok) job.resolve(res);
					else job.reject(new Error(res.error));
				});
				worker.addEventListener('error', (event) => {
					const err = new Error(event.message || 'crypto worker failed');
					for (const job of slot.pending.values()) job.reject(err);
					slot.pending.clear();
					slot.inFlight = 0;
				});
				created.push(slot);
			}
			this.slots = created;
			this.useWorkers = created.length > 0;
		} catch {
			for (const slot of created) slot.worker.terminate();
			this.slots = [];
			this.useWorkers = false;
		}
	}

	get workerCount(): number {
		return this.useWorkers ? this.slots.length : 0;
	}

	private pickSlot(): WorkerSlot {
		let best = this.slots[0];
		for (let i = 1; i < this.slots.length; i++) {
			if (this.slots[i].inFlight < best.inFlight) best = this.slots[i];
		}
		return best;
	}

	private sendToSlot(slot: WorkerSlot, req: WorkerRequest, transfer: Transferable[] = []): Promise<WorkerResponse> {
		return new Promise((resolve, reject) => {
			slot.pending.set(req.id, { resolve, reject });
			slot.inFlight++;
			slot.worker.postMessage(req, transfer);
		});
	}

	async setKeys(contentKeyBytes: Uint8Array, emeKeyBytes: Uint8Array): Promise<void> {
		this.localContentKey = await importContentKey(contentKeyBytes);
		this.localEmeKey = await importEmeKey(emeKeyBytes);
		if (this.workersEnabled && !this.useWorkers && this.slots.length === 0) {
			this.trySpawnWorkers();
		}
		if (!this.useWorkers) return;
		await Promise.all(
			this.slots.map((slot) => {
				const cBuf = contentKeyBytes.slice().buffer;
				const eBuf = emeKeyBytes.slice().buffer;
				return this.sendToSlot(
					slot,
					{ id: this.nextId++, op: 'init', contentKey: cBuf, emeKey: eBuf },
					[cBuf, eBuf]
				);
			})
		);
	}

	clearKeys(): void {
		this.localContentKey = null;
		this.localEmeKey = null;
		if (!this.useWorkers) return;
		for (const slot of this.slots) {
			slot.worker.postMessage({ id: this.nextId++, op: 'clear' } satisfies WorkerRequest);
		}
	}

	async encryptFile(plaintext: Uint8Array): Promise<Uint8Array> {
		if (!this.localContentKey) throw new Error('crypto pool is locked');
		if (plaintext.length === 0) return new Uint8Array(0);
		if (!this.useWorkers) {
			return encryptFileBytes(this.localContentKey, plaintext);
		}
		const fileId = randomBytes(GOCRYPTFS_FILE_ID_LEN);
		const header = createFileHeader(fileId);
		const totalBlocks = Math.ceil(plaintext.length / GOCRYPTFS_BLOCK_PLAINTEXT_SIZE);
		const jobs: Promise<Uint8Array>[] = [];
		for (let startBlock = 0; startBlock < totalBlocks; startBlock += CHUNK_BLOCKS) {
			const startByte = startBlock * GOCRYPTFS_BLOCK_PLAINTEXT_SIZE;
			const endByte = Math.min(plaintext.length, (startBlock + CHUNK_BLOCKS) * GOCRYPTFS_BLOCK_PLAINTEXT_SIZE);
			const slice = plaintext.slice(startByte, endByte);
			const fileIdCopy = fileId.slice();
			const slot = this.pickSlot();
			jobs.push(
				this.sendToSlot(
					slot,
					{
						id: this.nextId++,
						op: 'encryptBlocks',
						fileId: fileIdCopy.buffer,
						startBlockNo: startBlock,
						data: slice.buffer,
					},
					[fileIdCopy.buffer, slice.buffer]
				).then((res) => new Uint8Array(res.ok && res.data ? res.data : new ArrayBuffer(0)))
			);
		}
		const chunks = await Promise.all(jobs);
		const totalLen = GOCRYPTFS_HEADER_LEN + chunks.reduce((acc, c) => acc + c.length, 0);
		const out = new Uint8Array(totalLen);
		out.set(header, 0);
		let offset = GOCRYPTFS_HEADER_LEN;
		for (const c of chunks) {
			out.set(c, offset);
			offset += c.length;
		}
		return out;
	}

	async decryptFile(ciphertext: Uint8Array): Promise<Uint8Array> {
		if (!this.localContentKey) throw new Error('crypto pool is locked');
		if (ciphertext.length === 0) return new Uint8Array(0);
		if (!this.useWorkers) {
			return decryptFileBytes(this.localContentKey, ciphertext);
		}
		const { fileId } = parseFileHeader(ciphertext);
		const body = ciphertext.subarray(GOCRYPTFS_HEADER_LEN);
		if (body.length === 0) return new Uint8Array(0);
		const totalBlocks = Math.ceil(body.length / GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE);
		const jobs: Promise<Uint8Array>[] = [];
		for (let startBlock = 0; startBlock < totalBlocks; startBlock += CHUNK_BLOCKS) {
			const startByte = startBlock * GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE;
			const endByte = Math.min(body.length, (startBlock + CHUNK_BLOCKS) * GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE);
			const slice = body.slice(startByte, endByte);
			const fileIdCopy = fileId.slice();
			const slot = this.pickSlot();
			jobs.push(
				this.sendToSlot(
					slot,
					{
						id: this.nextId++,
						op: 'decryptBlocks',
						fileId: fileIdCopy.buffer,
						startBlockNo: startBlock,
						data: slice.buffer,
					},
					[fileIdCopy.buffer, slice.buffer]
				).then((res) => new Uint8Array(res.ok && res.data ? res.data : new ArrayBuffer(0)))
			);
		}
		const chunks = await Promise.all(jobs);
		const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
		const out = new Uint8Array(totalLen);
		let offset = 0;
		for (const c of chunks) {
			out.set(c, offset);
			offset += c.length;
		}
		return out;
	}

	async encryptName(plainName: string, dirIv: Uint8Array): Promise<string> {
		if (!this.localEmeKey) throw new Error('crypto pool is locked');
		if (!this.useWorkers) {
			return encryptFilename(this.localEmeKey, dirIv, plainName);
		}
		const ivCopy = dirIv.slice();
		const res = await this.sendToSlot(
			this.pickSlot(),
			{ id: this.nextId++, op: 'encryptName', dirIv: ivCopy.buffer, name: plainName },
			[ivCopy.buffer]
		);
		if (!res.ok || typeof res.name !== 'string') throw new Error('worker encryptName failed');
		return res.name;
	}

	async decryptName(cipherName: string, dirIv: Uint8Array): Promise<string> {
		if (!this.localEmeKey) throw new Error('crypto pool is locked');
		if (!this.useWorkers) {
			return decryptFilename(this.localEmeKey, dirIv, cipherName);
		}
		const ivCopy = dirIv.slice();
		const res = await this.sendToSlot(
			this.pickSlot(),
			{ id: this.nextId++, op: 'decryptName', dirIv: ivCopy.buffer, name: cipherName },
			[ivCopy.buffer]
		);
		if (!res.ok || typeof res.name !== 'string') throw new Error('worker decryptName failed');
		return res.name;
	}

	terminate(): void {
		this.clearKeys();
		for (const slot of this.slots) {
			slot.worker.terminate();
			slot.pending.clear();
		}
		this.slots = [];
		this.useWorkers = false;
	}
}
