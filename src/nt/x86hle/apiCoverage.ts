// Loads every Win32 export coverage pack and re-exports the lookup the
// dispatcher uses. See apiCoverageCore.ts for the rules a pack follows.

import './coverageKernel32';
import './coverageShlwapi';
import './coverageShlwapiPrivate';
import './coverageUser32';
import './coverageGdi32';
import './coverageOle32';
import './coverageAdvapi32';
import './coverageNtdll';
import './coverageRpcrt4';
import './coverageWinmm';
import './coverageMci';
import './coverageProfile';
import './coverageSetupapi';
import './coverageOleaut32';
import './coverageComctl32';
import './coverageMsvcrt';
import './coverageMsvcrtOld';
import './coverageUcrt';
import './coverageShell32';
import './coverageGdiMeta';
import './coverageAtl';
import './coverageForwards';
import './coverageSechost';
import './coverageWin9xThunks';
import './coverageX64Unwind';
import './coverageShellOrdinals';
import './coverageMiscOrdinals';
import './coverageOleStorage';
import './coveragePropsys';
import './coverageNdr';
import './coverageWininet';
import './coverageWinsock';
import './coverageNetMisc';
import './coverageKernel32Ext';
import './coveragePowrprof';
import './coverageMsacm32';
import './coverageSmallDlls';
import './coverageUserGdiExt';
import './coverageUxtheme';
import './coverageImeUsp';
import './coverageAdvapiCrypt';
import './coverageSetupSpool';
import './coverageShellStreams';

export { listCoverage, lookupCoverage, runCoverage, setCoverageEnabled } from './apiCoverageCore';
export type { CoverageHost } from './apiCoverageCore';
