// src/dos/hyperv.ts HyperVEnlightenments plus HyperVReferenceTscPage, HyperVApicAssistPage
// and HltIdleWarper from src/dos/hypervisorWasm.ts, for dev_trace.mjs. performance.now is
// replaced by a clock the scenario sets ({ fn: 'clock', ms }) before anything reads it.
import path from 'node:path';

export default async ({ repo, mem, scenario }) => {
	const { HyperVEnlightenments } = await import(path.join(repo, 'src/dos/hyperv.ts'));
	const hw = await import(path.join(repo, 'src/dos/hypervisorWasm.ts'));
	let clockMs = scenario.clockMs ?? 0;
	performance.now = () => clockMs;
	let ops = [];
	let tpr = 0;
	const hooks = scenario.hooks ?? true;
	const hv = new HyperVEnlightenments({
		maxVcpus: scenario.maxVcpus,
		maxLogicalProcessors: scenario.maxLogicalProcessors,
		gpuParavirt: scenario.gpuParavirt,
		...(hooks ? {
			onApicEoi: () => ops.push(['eoi']),
			onApicIcrWrite: (lo, hi) => ops.push(['icr', lo, hi]),
			onApicTprRead: () => tpr,
			onApicTprWrite: (v) => ops.push(['tpr', v]),
		} : {}),
	});
	const dev = {
		exportState: () => ({
			maxVcpus: hv.maxVcpus, maxLogicalProcessors: hv.maxLogicalProcessors, gpuParavirt: hv.gpuParavirt,
			guestOsIdLo: hv.guestOsIdLo, guestOsIdHi: hv.guestOsIdHi, hypercallLo: hv.hypercallLo, hypercallHi: hv.hypercallHi,
			icrLo: hv.icrLo, icrHi: hv.icrHi, tpr: hv.tpr, eoiCount: hv.eoiCount, lastTimeRefTicks: hv.lastTimeRefTicks,
		}),
	};
	let tsc = null;
	const assist = new hw.HyperVApicAssistPage();
	let warper = null;
	const tscState = () => ({ enabled: tsc.enabled, gpa: tsc.gpa, tscSequence: tsc.tscSequence, tscScale: tsc.tscScale, tscOffset: tsc.tscOffset, tscFreqHz: tsc.tscFreqHz, msr: [tsc.readMsr().lo, tsc.readMsr().hi] });
	const call = (op) => {
		switch (op.fn) {
			case 'clock':
				clockMs = op.ms;
				return null;
			case 'cpuid': {
				const r = hv.cpuid(op.leaf);
				return r ? [r.eax, r.ebx, r.ecx, r.edx] : null;
			}
			case 'rdmsr': {
				const r = hv.readMsr(op.msr, op.vp ?? 0, op.cycles ?? 0);
				return r ? [r.lo, r.hi] : null;
			}
			case 'wrmsr':
				return hv.writeMsr(op.msr, op.lo, op.hi);
			case 'tpr':
				tpr = op.value;
				return null;
			case 'drain': {
				const out = ops;
				ops = [];
				return out;
			}
			case 'reset':
				hv.reset();
				return null;
			case 'tscNew':
				tsc = op.offset === undefined ? new hw.HyperVReferenceTscPage(op.freq) : new hw.HyperVReferenceTscPage(op.freq, BigInt(op.offset));
				return tscState();
			case 'tscScale':
				return hw.HyperVReferenceTscPage.computeTscScale(op.freq);
			case 'tscMsr':
				tsc.writeMsr(op.lo, op.hi, op.noRam ? undefined : mem.ram);
				return tscState();
			case 'tscRecal':
				if (op.offset === undefined) tsc.recalibrate(op.freq, undefined, op.noRam ? undefined : mem.ram);
				else tsc.recalibrate(op.freq, BigInt(op.offset), op.noRam ? undefined : mem.ram);
				return tscState();
			case 'tscInvalidate':
				tsc.invalidate(op.noRam ? undefined : mem.ram);
				return tscState();
			case 'tscTime':
				return tsc.computeReferenceTime100ns(BigInt(op.tsc));
			case 'tscWrite':
				return tsc.writeToGuestMemory(mem.ram, op.base);
			case 'tscReset':
				tsc.reset();
				return tscState();
			case 'assistMsr':
				assist.writeMsr(op.lo, op.hi, op.noRam ? undefined : mem.ram);
				break;
			case 'assistArm':
				return [assist.armNoEoi(mem.ram, op.base), assist.armed, assist.armedCount];
			case 'assistConsume':
				return [assist.consumeEoiAssist(mem.ram, op.base), assist.fastEoiCount];
			case 'assistDisarm':
				assist.disarm(mem.ram, op.base);
				break;
			case 'assistReset':
				assist.reset();
				break;
			case 'warpNew':
				warper = new hw.HltIdleWarper(op.options);
				return [warper.cpuHz, warper.maxWarpNs, warper.minWarpNs, warper.inputCooldownNs, warper.inputMaxWarpNs];
			case 'warp': {
				const d = warper.computeWarp(op.ifl, op.deadlines, op.pending ?? false, op.now ?? Infinity);
				return [d.canWarp, d.warpNs, d.warpCycles, d.source, d.clamped, warper.totalWarps, warper.totalWarpedNs, warper.totalWarpedCycles, warper.clampedWarps];
			}
			case 'warpInput':
				warper.notifyInput(op.now);
				return null;
			case 'warpReset':
				warper.reset();
				return null;
			default:
				throw new Error(`hyperv: unknown call ${op.fn}`);
		}
		return { enabled: assist.enabled, gpa: assist.gpa, armed: assist.armed, armedCount: assist.armedCount, fastEoiCount: assist.fastEoiCount, msr: [assist.readMsr().lo, assist.readMsr().hi] };
	};
	return { dev, call };
};
