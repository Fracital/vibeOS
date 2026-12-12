// The page prefetches a selected VM's boot working set over HTTP; natively the states and disk
// packs are local files (public/ and ~/.cache/vibeos-vpack), so there is nothing to prefetch.
export function prefetchSelectedVm(_vm: unknown, _resume: boolean, _prefetch: (url: string) => void): { cancel(): void } {
	return { cancel() {} };
}
