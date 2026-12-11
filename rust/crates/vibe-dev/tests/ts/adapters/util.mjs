// Helpers shared by dev_trace.mjs and the adapters (adapters cannot import dev_trace.mjs).

export const fnv = (bytes) => {
	let h = 0x811C9DC5;
	for (let i = 0; i < bytes.length; i++) {
		h ^= bytes[i];
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
};

export const pattern = (op, i) => ((Math.imul(i, op.mul ?? 1) + (op.add ?? 0)) >>> (op.shift ?? 0)) & 0xFF;
