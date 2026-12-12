// The manager takes only the era icon table from the NT kernel desktop; it lives in its own module,
// so the NT desktop runtime stays out of native vibeBox.
export { getWindowsEraIcon } from '../../../../../src/nt/x86hle/windowsEraIcons';
export type { KernelOsProfileId } from '../../../../../src/nt/x86hle/kernelDesktop';
