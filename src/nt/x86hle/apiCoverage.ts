// Loads every Win32 export coverage pack and re-exports the lookup the
// dispatcher uses. See apiCoverageCore.ts for the rules a pack follows.

import './coverageKernel32';
import './coverageShlwapi';
import './coverageForwards';

export { listCoverage, lookupCoverage, runCoverage, setCoverageEnabled } from './apiCoverageCore';
export type { CoverageHost } from './apiCoverageCore';
