import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const atlDir = '/home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/atl30';
const outDir = path.join(here, 'out', 'sdk_overlay');
fs.mkdirSync(outDir, { recursive: true });

// 1. Patch atlbase.h: CComQIPtr<IUnknown, &IID_IUnknown> specialization mistakenly uses `T` instead of `IUnknown`.
let atlbase = fs.readFileSync(path.join(atlDir, 'atlbase.h'), 'utf8').replace(/\r\n/g, '\n');
const specStart = atlbase.indexOf('class CComQIPtr<IUnknown');
if (specStart >= 0) {
	const specEnd = atlbase.indexOf('\n};', specStart);
	if (specEnd > specStart) {
		const before = atlbase.slice(0, specStart);
		let body = atlbase.slice(specStart, specEnd);
		const after = atlbase.slice(specEnd);
		body = body
			.replaceAll('_NoAddRefReleaseOnCComPtr<T>', '_NoAddRefReleaseOnCComPtr<IUnknown>')
			.replaceAll('HRESULT CopyTo(T** ppT)', 'HRESULT CopyTo(IUnknown** ppT)')
			.replaceAll('__uuidof(T)', 'IID_IUnknown');
		atlbase = before + body + after;
	}
}
fs.writeFileSync(path.join(outDir, 'atlbase.h'), atlbase, 'utf8');

// 2. Patch atlcom.h: when _ATL_NO_UUIDOF is active, map _ATL_IIDOF(x) to IID_##x,
//    and replace the x86 naked __asm CComStdCallThunkHelper with a portable C stub.
let atlcom = fs.readFileSync(path.join(atlDir, 'atlcom.h'), 'utf8').replace(/\r\n/g, '\n');
atlcom = atlcom.replace(
	'#define _ATL_IIDOF(x) __uuidof(x)',
	'#ifdef _ATL_NO_UUIDOF\n#define _ATL_IIDOF(x) IID_##x\n#else\n#define _ATL_IIDOF(x) __uuidof(x)\n#endif'
);
atlcom = atlcom.replace(
	/inline\s+void\s+__declspec\(naked\)\s+__stdcall\s+CComStdCallThunkHelper\(\)\s*\{[\s\S]*?\n\}/,
	'inline void __stdcall CComStdCallThunkHelper() {}'
);
fs.writeFileSync(path.join(outDir, 'atlcom.h'), atlcom, 'utf8');

// 3. Patch atlwin.h: remove duplicate default template argument on line 1310 (redefines line 91).
let atlwin = fs.readFileSync(path.join(atlDir, 'atlwin.h'), 'utf8').replace(/\r\n/g, '\n');
let seenTBaseDefault = false;
atlwin = atlwin.replace(/template <class TBase = CWindow>/g, (m) => {
	if (!seenTBaseDefault) {
		seenTBaseDefault = true;
		return m;
	}
	return 'template <class TBase>';
});
atlwin = atlwin.replace('for(i = 0; i < m_aChainEntry.GetSize(); i++)', 'for(int i = 0; i < m_aChainEntry.GetSize(); i++)');
atlwin = atlwin.replace(
	'template <class T, class TBase = CWindow, class TWinTraits = CControlWinTraits>',
	'template <class T, class TBase, class TWinTraits>'
);
fs.writeFileSync(path.join(outDir, 'atlwin.h'), atlwin, 'utf8');

console.log('[nt51-wasm] wrote out/sdk_overlay/{atlbase.h,atlcom.h,atlwin.h}');
