// d3d9.dll PIX performance marker and profiling exports:
// D3DPERF_BeginEvent, D3DPERF_EndEvent, D3DPERF_GetStatus, D3DPERF_SetMarker,
// D3DPERF_SetRegion, D3DPERF_QueryRepeatFrame, and D3DPERF_SetOptions.

import { defBoth, type CoverageHost } from './apiCoverageCore';

const D3D9 = 'd3d9.dll';

interface D3DPerfState {
	depth: number;
	options: number;
	lastMarker: string;
}

const perfStateByHost = new WeakMap<CoverageHost, D3DPerfState>();

function perfState(host: CoverageHost): D3DPerfState {
	let st = perfStateByHost.get(host);
	if (!st) {
		st = { depth: 0, options: 0, lastMarker: '' };
		perfStateByHost.set(host, st);
	}
	return st;
}

// int WINAPI D3DPERF_BeginEvent(D3DCOLOR col, LPCWSTR wszName)
defBoth(D3D9, 'D3DPERF_BeginEvent', 2, (c) => {
	const st = perfState(c.host);
	if (st.options & 1) return c.ret(0xffff_ffff); // profiling disabled
	const level = st.depth++;
	c.ret(level >>> 0);
});

// int WINAPI D3DPERF_EndEvent(void)
defBoth(D3D9, 'D3DPERF_EndEvent', 0, (c) => {
	const st = perfState(c.host);
	if (st.options & 1) return c.ret(0xffff_ffff);
	if (st.depth > 0) st.depth--;
	c.ret(st.depth >>> 0);
});

// DWORD WINAPI D3DPERF_GetStatus(void)
defBoth(D3D9, 'D3DPERF_GetStatus', 0, (c) => {
	c.ret(0);
});

// void WINAPI D3DPERF_SetMarker(D3DCOLOR col, LPCWSTR wszName)
defBoth(D3D9, 'D3DPERF_SetMarker', 2, (c) => {
	const st = perfState(c.host);
	const pName = c.arg(1);
	if (pName !== 0) st.lastMarker = c.mem.readWString(pName, 256);
	c.ret(0);
});

// void WINAPI D3DPERF_SetRegion(D3DCOLOR col, LPCWSTR wszName)
defBoth(D3D9, 'D3DPERF_SetRegion', 2, (c) => {
	const st = perfState(c.host);
	const pName = c.arg(1);
	if (pName !== 0) st.lastMarker = c.mem.readWString(pName, 256);
	c.ret(0);
});

// BOOL WINAPI D3DPERF_QueryRepeatFrame(void)
defBoth(D3D9, 'D3DPERF_QueryRepeatFrame', 0, (c) => {
	c.ret(0);
});

// void WINAPI D3DPERF_SetOptions(DWORD dwOptions)
defBoth(D3D9, 'D3DPERF_SetOptions', 1, (c) => {
	perfState(c.host).options = c.arg(0);
	c.ret(0);
});
