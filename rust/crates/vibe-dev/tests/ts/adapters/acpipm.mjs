// src/dos/acpi.ts for dev_trace.mjs: AcpiPmDevice on the ports vibeDos registers, with a
// clock the scenario sets ({ fn: 'clock', ns }); onSci raises IRQ 9 like vibeDos, the other
// callbacks are returned by 'drain'. The table builders are reached through call ops.
import path from 'node:path';
import { fnv } from './util.mjs';

const hex = (b) => Buffer.from(b).toString('hex');

export default async ({ repo, mem, scenario }) => {
	const acpi = await import(path.join(repo, 'src/dos/acpi.ts'));
	let clock = scenario.clock0 ?? 0;
	let events = [];
	const dev = new acpi.AcpiPmDevice({
		nowNs: () => clock,
		onSci: () => mem.raiseIrq(acpi.ACPI_SCI_INT),
		onSleep: (t) => events.push(['sleep', t]),
		onPowerOff: () => events.push(['off']),
		onReset: () => events.push(['reset']),
	});
	mem.registerIoPortRange(acpi.ACPI_PM1A_EVT_BLK, acpi.ACPI_PM_TMR_BLK + acpi.ACPI_PM_TMR_LEN - 1, dev);
	mem.registerIoPortRange(acpi.ACPI_SMI_CMD_PORT, acpi.ACPI_SMI_CMD_PORT, dev);
	mem.registerIoPortRange(acpi.ACPI_RESET_REG_PORT, acpi.ACPI_RESET_REG_PORT, dev);
	const call = (op) => {
		switch (op.fn) {
			case 'clock':
				clock = op.ns;
				return null;
			case 'advance':
				dev.advanceNs(op.ns);
				return null;
			case 'pm1event':
				dev.raisePm1Event(op.bit);
				return null;
			case 'timer':
				return dev.readPmTimer();
			case 'drain': {
				const out = events;
				events = [];
				return out;
			}
			case 'import':
				dev.importState(op.state);
				return null;
			case 'reset':
				dev.reset();
				return null;
			case 'checksum':
				return acpi.acpiChecksum(Uint8Array.from(op.bytes));
			case 'eisa':
				try {
					return acpi.encodeEisaId(op.id);
				} catch {
					return 'error';
				}
			case 'dsdtAml':
				return hex(op.hpetAddr === undefined ? acpi.buildDsdtAml() : acpi.buildDsdtAml(op.hpetAddr));
			case 'build': {
				const b = acpi.buildAcpiTables(op.options);
				const t = b.tables;
				const out = { acpiBase: b.acpiBase, rsdpAddr: b.rsdpAddr, totalSize: b.totalSize, addresses: b.addresses, blob: fnv(b.reclaimBlob), blobLen: b.reclaimBlob.length, sums: {} };
				for (const k of Object.keys(t)) out.sums[k] = [t[k].length, fnv(t[k])];
				for (const k of op.full ?? []) out[k] = hex(t[k]);
				return out;
			}
		}
		throw new Error(`acpipm: unknown call ${op.fn}`);
	};
	return { dev, call };
};
