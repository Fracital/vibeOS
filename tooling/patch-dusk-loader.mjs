// Patch the verified Dusk 1.0.1 native worker loader during staging, never
// node_modules. A guest's synchronous kernel call stores 0 in the shared
// length word, posts the request and waits for the word to change. The host
// replies by storing the length and then calling Atomics.notify. When the
// reply lands before the guest starts waiting, Atomics.wait returns
// "not-equal" at once and the guest goes on; the host's notify for that
// reply can then arrive after the guest's NEXT request zeroed the word and
// started waiting, and wakes it with no reply (length 0). The guest then
// parses an empty response ("SyntaxError: Unexpected end of JSON input"),
// which kills the process (a loaded machine makes the window wide enough;
// dsh on xfce4-terminal died this way). Waiting until the word is nonzero
// makes a stale wakeup harmless: every real reply is at least "{}".
// Unknown upstream loaders fail closed.
import { createHash } from 'node:crypto';

export const LOADER_PATCH_REVISION = 'dusk-native-loader-wait-v1';
export const NATIVE_LOADER = 'native-loader-KNhSyo67.js';
const expectedSha256 = '9b204004efc565bae4a0e539ba6790fefef220a4c41386dbd47965509f95a3eb';
const original = '    hostAtomics.wait(length, 0, 0, Infinity);\n';
const replacement = '    while (hostAtomics.load(length, 0) === 0) hostAtomics.wait(length, 0, 0, Infinity);\n';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export const patchDuskLoader = (source) => {
	if (sha256(source) !== expectedSha256)
		throw Error('Dusk native loader fingerprint mismatch. Review upstream before patching its kernel call wait.');
	const index = source.indexOf(original);
	if (index < 0 || source.indexOf(original, index + original.length) >= 0)
		throw Error('Expected exactly one wait for a kernel call reply in the Dusk native loader; refusing an ambiguous patch.');
	const before = source.slice(Math.max(0, index - 300), index);
	const after = source.slice(index + original.length, index + original.length + 200);
	if (!before.includes('hostAtomics.store(length, 0, 0);') || !after.includes('const size = hostAtomics.load(length, 0);'))
		throw Error('Dusk native loader context changed; refusing to patch the kernel call wait.');
	const patched = source.slice(0, index) + replacement + source.slice(index + original.length);
	return { patched, upstreamSha256: expectedSha256, patchedSha256: sha256(patched) };
};
