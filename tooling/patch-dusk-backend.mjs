// Patch the verified Dusk 1.0.1 browser bundle during staging, never node_modules.
// bootRepl only accepts "tfs" or "memory" for its persistent mount. vibeOS
// supplies its own OPFS backend (src/dom/guestFs.ts) because Dusk's TFS
// backend reads files and metadata outside its mutation lock and lets TFS
// rewrite .TFS_STORE from unawaited promises, which races OPFS writable
// commits. The patch lets an FSBackend object be passed as options.fs and
// leaves the original string choices unchanged. Unknown upstream bundles
// fail closed.
import { createHash } from 'node:crypto';

export const BACKEND_PATCH_REVISION = 'dusk-injected-persistent-backend-v1';
const expectedSha256 = '20da7079d741ed990b736e0bc4fa5451b6e2af5aeced596a1788008d548020be';
const original =
	'  const persistent = ((options == null ? void 0 : options.fs) ?? "tfs") === "memory" ? createMemoryBackend() : await createTfsBackend();';
const replacement =
	'  const persistent = typeof (options == null ? void 0 : options.fs) === "object" && options.fs !== null ? options.fs : ((options == null ? void 0 : options.fs) ?? "tfs") === "memory" ? createMemoryBackend() : await createTfsBackend();';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export const patchDuskBackend = (source) => {
	if (sha256(source) !== expectedSha256)
		throw Error('Dusk runtime fingerprint mismatch. Review upstream before injecting the vibeOS filesystem.');
	const index = source.indexOf(original);
	if (index < 0 || source.indexOf(original, index + original.length) >= 0)
		throw Error('Expected exactly one Dusk persistent backend selection; refusing an ambiguous patch.');
	const before = source.slice(Math.max(0, index - 1200), index);
	const after = source.slice(index + original.length, index + original.length + 200);
	if (
		!before.includes('const bootRepl = async (write, options) =>') ||
		!after.includes('const engineHolder = { engine: null };')
	)
		throw Error('Dusk bootRepl context changed; refusing to patch the persistent mount.');
	const patched = source.slice(0, index) + replacement + source.slice(index + original.length);
	if (patched.length > 25 * 1024 * 1024 || patched === source)
		throw Error('Patched Dusk bundle failed safety checks.');
	return { patched, upstreamSha256: expectedSha256, patchedSha256: sha256(patched) };
};
