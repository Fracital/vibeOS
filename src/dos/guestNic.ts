// The part of an emulated network adapter the host network stack (wispNet.ts) drives: Ethernet
// frames out of the guest through onTxFrame, frames into the guest through receiveFrame. The
// NE2000 (ne2000.ts) and the Intel 82540EM (e1000.ts) both implement it, so one stack serves
// whichever adapter the machine exposes.

export interface GuestNic {
	readonly mac: Uint8Array;
	onTxFrame: ((frame: Uint8Array) => void) | null;
	// called when a received frame raised the adapter's interrupt, so an idle host loop wakes up
	onRxIrq: (() => void) | null;
	// called when the guest hands receive buffers back, so frames held for a full ring can go in
	onRxRingFreed: (() => void) | null;
	// false when the frame could not be stored (receiver off or no free buffers)
	receiveFrame(frame: Uint8Array, deferIrq?: boolean): boolean;
	// raises the interrupt for frames delivered with deferIrq = true
	flushRxIrq(): void;
}

export type NicModel = 'ne2k' | 'e1000';
