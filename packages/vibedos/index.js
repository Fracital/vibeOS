export const VIBEDOS_VERSION = '0.1.0';
export const VIBEDOS_SITE_URL = 'https://vibeos.fracit.al';
export const VIBEDOS_MANIFEST_URL = 'https://vibeos.fracit.al/vibedos-wasm/manifest.json';

export async function fetchVibeDosWasmManifest(baseUrl = VIBEDOS_SITE_URL) {
	const url = `${baseUrl.replace(/\/+$/, '')}/vibedos-wasm/manifest.json`;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
	return res.json();
}
