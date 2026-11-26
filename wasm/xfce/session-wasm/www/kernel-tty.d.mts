export class NiceScheduler {
	constructor(schedule?: (run: () => void) => unknown);
	run(pid: number, nice: number, action: () => void): void;
}
