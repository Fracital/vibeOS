// src/dos/apic.ts LocalApic for dev_trace.mjs. onIpi and onEoi are recorded and returned
// by the 'drain' call; scenario.assist attaches a HyperVApicAssistPage (hypervisorWasm.ts)
// over the fake RAM, as vibeDos does for the BSP.
import path from 'node:path';

export default async ({ repo, mem, scenario }) => {
	const { LocalApic } = await import(path.join(repo, 'src/dos/apic.ts'));
	const { HyperVApicAssistPage } = await import(path.join(repo, 'src/dos/hypervisorWasm.ts'));
	let ipis = [];
	let eois = [];
	let cr8 = 0;
	const dev = new LocalApic(scenario.apicId ?? 0, (d, m, v, s) => ipis.push([d, m, v, s]), (v) => eois.push(v));
	dev.getCr8 = () => cr8;
	dev.setCr8 = (v) => {
		cr8 = v & 0x0F;
	};
	dev.attachToMemory(mem);
	const page = scenario.assist ? new HyperVApicAssistPage() : null;
	if (page) dev.attachApicAssist(page, mem.ram);
	const call = (op) => {
		switch (op.fn) {
			case 'drain': {
				const out = { ipis, eois };
				ipis = [];
				eois = [];
				return out;
			}
			case 'raise':
				dev.raiseVector(op.vector, op.level ?? false);
				return null;
			case 'tick':
				dev.tick(op.cycles);
				return null;
			case 'pending':
				return dev.getPendingVector();
			case 'has':
				return dev.hasPendingInterrupt();
			case 'take':
				return dev.takePendingVector();
			case 'ack':
				return dev.acknowledgeVector(op.vector);
			case 'deadline':
				return dev.getNextTimerDeadlineCycles();
			case 'cr8':
				cr8 = op.value;
				return null;
			case 'tprFromCr8':
				dev.setTprFromCr8(op.value);
				return dev.getCr8FromTpr();
			case 'assistMsr':
				page.writeMsr(op.lo, op.hi, mem.ram);
				return null;
			case 'assistState':
				return { enabled: page.enabled, gpa: page.gpa, armed: page.armed, armedCount: page.armedCount, fastEoiCount: page.fastEoiCount, msr: [page.readMsr().lo, page.readMsr().hi] };
			case 'import':
				dev.importState(op.state);
				return null;
			case 'reset':
				dev.reset();
				return null;
		}
		throw new Error(`apic: unknown call ${op.fn}`);
	};
	return { dev, call };
};
