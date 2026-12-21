import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const atlDir = '/home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/atl30';
const wtlDir = '/home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/wtl10';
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

// Helper: strip duplicate `= <Default>` arguments ONLY on class template definitions whose
// forward declarations already supply them (MSVC 6 accepted this; Clang rejects it).
function stripDupDefaultsByClass(src, classNames) {
	const nameRe = classNames.join('|');
	const defRe = new RegExp(
		'(template\\s*<[^>]*>\\s*\\n\\s*class\\s+(?:ATL_NO_VTABLE\\s+)?(' + nameRe + ')\\b)',
		'g'
	);
	return src.replace(defRe, (match) => {
		const idx = match.indexOf('>');
		if (idx < 0) return match;
		const head = match.slice(0, idx + 1).replace(/\s*=\s*[A-Za-z0-9_:]+/g, '');
		return head + match.slice(idx + 1);
	});
}

// 3. Patch atlwin.h: strip duplicate default template args on definitions that were forward-declared.
let atlwin = fs.readFileSync(path.join(atlDir, 'atlwin.h'), 'utf8').replace(/\r\n/g, '\n');
atlwin = stripDupDefaultsByClass(atlwin, [
	'CAxWindowT',
	'CWindowImpl',
	'CDialogImpl',
	'CAxDialogImpl',
	'CContainedWindowT',
	'CSimpleDialog',
]);
atlwin = atlwin.replace('for(i = 0; i < m_aChainEntry.GetSize(); i++)', 'for(int i = 0; i < m_aChainEntry.GetSize(); i++)');
atlwin = atlwin.replace(
	'template <class T, class TBase = CWindow> class CPropertySheetImpl;',
	'template <class T, class TBase = CWindow> class CPropertySheetImpl;'
);
atlwin = atlwin.replace(
	/template\s*<\s*class\s+T\s*,\s*class\s+TBase\s*=\s*CWindow\s*,\s*class\s+TWinTraits\s*=\s*CControlWinTraits\s*>\s*\n\s*class\s+ATL_NO_VTABLE\s+CWindowImplBaseT/,
	'template <class T, class TBase = CWindow, class TWinTraits = CControlWinTraits>\nclass ATL_NO_VTABLE CWindowImplBaseT'
);
fs.writeFileSync(path.join(outDir, 'atlwin.h'), atlwin, 'utf8');

// 4. Patch WTL 1.0 headers (atlframe.h, atldlgs.h, atlmisc.h, atlctrlx.h).
const wtlClasses = {
	'atlframe.h': ['CFrameWindowImpl', 'CMDIFrameWindowImpl', 'CMDIChildWindowImpl'],
	'atldlgs.h': ['CPropertySheetImpl', 'CPropertyPageImpl'],
	'atlmisc.h': [],
	'atlctrlx.h': [
		'CBitmapButtonImpl',
		'CCheckListViewCtrlImpl',
		'CHyperLinkImpl',
		'CMultiPaneStatusBarCtrlImpl',
		'CPaneContainerImpl',
	],
};
for (const h of ['atlframe.h', 'atldlgs.h', 'atlmisc.h', 'atlctrlx.h']) {
	let src = fs.readFileSync(path.join(wtlDir, h), 'utf8').replace(/\r\n/g, '\n');
	if (h === 'atlmisc.h') {
		src = src.replace(
			/for\s*\(\s*int\s+i\s*=\s*0;\s*i\s*<\s*cchLen\s*-\s*1;\s*i\+\+\s*\)/,
			'int i;\n\t\tfor(i = 0; i < cchLen - 1; i++)'
		);
	} else if (wtlClasses[h].length > 0) {
		src = stripDupDefaultsByClass(src, wtlClasses[h]);
		if (h === 'atlctrlx.h') {
			src = src.replace('CPaintDC dc(m_hWnd);', 'CPaintDC dc(this->m_hWnd);');
		}
	}
	fs.writeFileSync(path.join(outDir, h), src, 'utf8');
}

console.log('[nt51-wasm] wrote out/sdk_overlay/{atlbase,atlcom,atlwin,atlframe,atldlgs,atlmisc,atlctrlx}.h');
