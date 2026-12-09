// Web Worker for parallel gocryptfs v2 AES-256-GCM block and AES-256-EME filename crypto.
// Uses native crypto.subtle and Transferable ArrayBuffers for zero-copy batch processing.
import {
	GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE,
	GOCRYPTFS_BLOCK_PLAINTEXT_SIZE,
	decryptBlock,
	decryptFilename,
	encryptBlock,
	encryptFilename,
	importContentKey,
	importEmeKey,
} from './format';

export type WorkerRequest =
	| { id: number; op: 'init'; contentKey: ArrayBuffer; emeKey: ArrayBuffer }
	| { id: number; op: 'clear' }
	| { id: number; op: 'encryptBlocks'; fileId: ArrayBuffer; startBlockNo: number; data: ArrayBuffer }
	| { id: number; op: 'decryptBlocks'; fileId: ArrayBuffer; startBlockNo: number; data: ArrayBuffer }
	| { id: number; op: 'encryptName'; dirIv: ArrayBuffer; name: string }
	| { id: number; op: 'decryptName'; dirIv: ArrayBuffer; name: string };

export type WorkerResponse =
	| { id: number; ok: true; data?: ArrayBuffer; name?: string }
	| { id: number; ok: false; error: string };

let contentKey: CryptoKey | null = null;
let emeKey: CryptoKey | null = null;

const postResult = (msg: WorkerResponse, transfer: Transferable[] = []): void => {
	(self as unknown as { postMessage(message: unknown, transfer?: Transferable[]): void }).postMessage(msg, transfer);
};

const handleMessage = async (req: WorkerRequest): Promise<void> => {
	try {
		if (req.op === 'init') {
			contentKey = await importContentKey(new Uint8Array(req.contentKey));
			emeKey = await importEmeKey(new Uint8Array(req.emeKey));
			postResult({ id: req.id, ok: true });
			return;
		}
		if (req.op === 'clear') {
			contentKey = null;
			emeKey = null;
			postResult({ id: req.id, ok: true });
			return;
		}
		if (req.op === 'encryptBlocks') {
			if (!contentKey) throw new Error('worker crypto keys not initialized');
			const fileId = new Uint8Array(req.fileId);
			const plain = new Uint8Array(req.data);
			const blockCount = Math.ceil(plain.length / GOCRYPTFS_BLOCK_PLAINTEXT_SIZE);
			const jobs: Promise<Uint8Array>[] = [];
			for (let i = 0; i < blockCount; i++) {
				const start = i * GOCRYPTFS_BLOCK_PLAINTEXT_SIZE;
				const end = Math.min(plain.length, start + GOCRYPTFS_BLOCK_PLAINTEXT_SIZE);
				jobs.push(encryptBlock(contentKey, fileId, req.startBlockNo + i, plain.subarray(start, end)));
			}
			const blocks = await Promise.all(jobs);
			const total = blocks.reduce((acc, b) => acc + b.length, 0);
			const out = new Uint8Array(total);
			let offset = 0;
			for (const b of blocks) {
				out.set(b, offset);
				offset += b.length;
			}
			postResult({ id: req.id, ok: true, data: out.buffer }, [out.buffer]);
			return;
		}
		if (req.op === 'decryptBlocks') {
			if (!contentKey) throw new Error('worker crypto keys not initialized');
			const fileId = new Uint8Array(req.fileId);
			const cipher = new Uint8Array(req.data);
			const blockCount = Math.ceil(cipher.length / GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE);
			const jobs: Promise<Uint8Array>[] = [];
			for (let i = 0; i < blockCount; i++) {
				const start = i * GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE;
				const end = Math.min(cipher.length, start + GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE);
				jobs.push(decryptBlock(contentKey, fileId, req.startBlockNo + i, cipher.subarray(start, end)));
			}
			const blocks = await Promise.all(jobs);
			const total = blocks.reduce((acc, b) => acc + b.length, 0);
			const out = new Uint8Array(total);
			let offset = 0;
			for (const b of blocks) {
				out.set(b, offset);
				offset += b.length;
			}
			postResult({ id: req.id, ok: true, data: out.buffer }, [out.buffer]);
			return;
		}
		if (req.op === 'encryptName') {
			if (!emeKey) throw new Error('worker EME key not initialized');
			const name = await encryptFilename(emeKey, new Uint8Array(req.dirIv), req.name);
			postResult({ id: req.id, ok: true, name });
			return;
		}
		if (req.op === 'decryptName') {
			if (!emeKey) throw new Error('worker EME key not initialized');
			const name = await decryptFilename(emeKey, new Uint8Array(req.dirIv), req.name);
			postResult({ id: req.id, ok: true, name });
			return;
		}
	} catch (error) {
		postResult({
			id: req.id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		});
	}
};

if (typeof self !== 'undefined' && typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function') {
	self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
		void handleMessage(event.data);
	});
}
