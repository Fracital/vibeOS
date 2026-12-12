// Host pool job for file manager icons (src/dom/vmExeIcons.ts): one RT_ICON image, or a
// whole 16-bit NE module, decoded and written as PNG off the main thread.
import { decodeWinIconImage, encodeRgbaToPngBytes, extractWinIconGroups, pickWinIconImage } from '../nt/x86hle/peIconExtractor';

export function iconImageToPng(kind: 'dib' | 'ne', bytes: Uint8Array): Uint8Array | null {
	if (kind === 'ne') {
		const group = extractWinIconGroups(bytes)[0];
		const img = group ? pickWinIconImage(group, 32) : null;
		return img ? encodeRgbaToPngBytes(img.width, img.height, img.rgba) : null;
	}
	const img = decodeWinIconImage(bytes);
	return img ? encodeRgbaToPngBytes(img.width, img.height, img.rgba) : null;
}

// input [kind byte: 0 DIB, 1 NE][bytes] -> PNG bytes, empty when the image does not decode
export function peIconPoolJob(input: Uint8Array): Uint8Array {
	return iconImageToPng(input[0] === 1 ? 'ne' : 'dib', input.subarray(1)) ?? new Uint8Array(0);
}
