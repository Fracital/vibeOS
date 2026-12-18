// Decodes .vpack.br extent packs for the parent page's vibeDOS bridge, so a
// multi-megabyte Brotli decode never stalls the desktop's main thread.
import { brotliDecode } from './core/brotliDecode';
import { ensureVibeHotLoaded, isVibeHotReady } from './core/vibeHot';

interface DecodeRequest {
	id: number;
	bytes: ArrayBuffer;
	byteOffset: number;
	byteLength: number;
}

const hotReady = ensureVibeHotLoaded().catch(() => null);

self.onmessage = async (event: MessageEvent<DecodeRequest>) => {
	const { id, bytes, byteOffset, byteLength } = event.data;
	try {
		if (!isVibeHotReady()) {
			await hotReady;
		}
		const out = brotliDecode(new Uint8Array(bytes, byteOffset, byteLength));
		(self as unknown as Worker).postMessage(
			{ id, bytes: out.buffer, byteOffset: out.byteOffset, byteLength: out.byteLength },
			[out.buffer as ArrayBuffer]
		);
	} catch (err) {
		(self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) });
	}
};
