import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	ACPI_DISABLE_CMD,
	ACPI_ENABLE_CMD,
	ACPI_FADT_PROC_C1,
	ACPI_FADT_RESET_REG_SUP,
	ACPI_FADT_SLP_BUTTON,
	ACPI_FADT_TMR_VAL_EXT,
	ACPI_FADT_WBINVD,
	ACPI_HPET_ADDR,
	ACPI_HPET_MIN_TICK,
	ACPI_IOAPIC_ADDR,
	ACPI_LAPIC_ADDR,
	ACPI_PM1A_CNT_BLK,
	ACPI_PM1A_EVT_BLK,
	ACPI_PM1_CNT_SCI_EN,
	ACPI_PM1_CNT_SLP_EN,
	ACPI_PM1_STS_PWRBTN_STS,
	ACPI_PM_TMR_BLK,
	ACPI_PM_TMR_FREQ_HZ,
	ACPI_RESET_REG_PORT,
	ACPI_RESET_VALUE,
	ACPI_SCI_INT,
	ACPI_SMI_CMD_PORT,
	AcpiPmDevice,
	acpiChecksum,
	buildAcpiTables,
	encodeEisaId,
} = await import('./acpi.ts');

const {
	HPET_CLK_PERIOD_FS,
	HPET_GCAP_HI,
	HPET_GCAP_LO,
	HPET_GEN_CONF_ENABLE,
	HPET_GEN_CONF_LEGACY,
	HPET_IRQ_ROUTE_CAP,
	HPET_REG_GCAP_ID,
	HPET_REG_GEN_CONF,
	HPET_REG_GINTR_STA,
	HPET_REG_MAIN_CNT,
	HPET_REG_TIM0_BASE,
	HPET_TIM_CMP_OFF,
	HPET_TIM_CONF_OFF,
	HPET_TIM_STRIDE,
	HPET_TN_32MODE,
	HPET_TN_INT_ENB,
	HPET_TN_INT_ROUTE_SHIFT,
	HPET_TN_INT_TYPE_LEVEL,
	HPET_TN_TYPE_PERIODIC,
	HPET_TN_VAL_SET,
	HpetDevice,
} = await import('./hpet.ts');

function readAscii(buf, off, len) {
	let out = '';
	for (let i = 0; i < len; i++) {
		out += String.fromCharCode(buf[off + i]);
	}
	return out;
}

function readU16(buf, off) {
	return buf[off] | (buf[off + 1] << 8);
}

function readU32(buf, off) {
	return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function readU64(buf, off) {
	return BigInt(readU32(buf, off)) | (BigInt(readU32(buf, off + 4)) << 32n);
}

function decodeAmlPkgLength(buf, pos) {
	const lead = buf[pos];
	const byteCount = (lead >>> 6) & 0x3;
	if (byteCount === 0) {
		return { pkgLen: lead & 0x3F, consumed: 1 };
	}
	let len = lead & 0x0F;
	for (let i = 1; i <= byteCount; i++) {
		len |= buf[pos + i] << (4 + (i - 1) * 8);
	}
	return { pkgLen: len, consumed: 1 + byteCount };
}

function readAmlNameString(buf, pos) {
	let p = pos;
	let name = '';
	if (buf[p] === 0x5C) {
		name += '\\';
		p++;
	}
	if (buf[p] === 0x2E) {
		p++;
		name += readAscii(buf, p, 4) + '.' + readAscii(buf, p + 4, 4);
		p += 8;
	} else if (buf[p] === 0x2F) {
		const count = buf[p + 1];
		p += 2;
		const segs = [];
		for (let i = 0; i < count; i++) {
			segs.push(readAscii(buf, p, 4));
			p += 4;
		}
		name += segs.join('.');
	} else {
		name += readAscii(buf, p, 4);
		p += 4;
	}
	return { name, next: p };
}

// Parse top-level and nested AML containers (Scope, Device, Name) to verify bytecode structure.
function parseAmlObjects(buf, start, end) {
	const objects = [];
	let p = start;
	while (p < end) {
		const op = buf[p];
		if (op === 0x10) {
			// ScopeOp
			const { pkgLen, consumed } = decodeAmlPkgLength(buf, p + 1);
			const pkgEnd = p + 1 + pkgLen;
			assert.ok(pkgEnd <= end, `ScopeOp overflows bounds: ${pkgEnd} > ${end}`);
			const { name, next } = readAmlNameString(buf, p + 1 + consumed);
			objects.push({
				type: 'Scope',
				name,
				children: parseAmlObjects(buf, next, pkgEnd),
			});
			p = pkgEnd;
		} else if (op === 0x5B && buf[p + 1] === 0x82) {
			// DeviceOp
			const { pkgLen, consumed } = decodeAmlPkgLength(buf, p + 2);
			const pkgEnd = p + 2 + pkgLen;
			assert.ok(pkgEnd <= end, `DeviceOp overflows bounds: ${pkgEnd} > ${end}`);
			const { name, next } = readAmlNameString(buf, p + 2 + consumed);
			objects.push({
				type: 'Device',
				name,
				children: parseAmlObjects(buf, next, pkgEnd),
			});
			p = pkgEnd;
		} else if (op === 0x08) {
			// NameOp
			const { name, next } = readAmlNameString(buf, p + 1);
			const valOp = buf[next];
			if (valOp === 0x00) {
				objects.push({ type: 'Name', name, kind: 'int', value: 0 });
				p = next + 1;
			} else if (valOp === 0x01) {
				objects.push({ type: 'Name', name, kind: 'int', value: 1 });
				p = next + 1;
			} else if (valOp === 0x0A) {
				objects.push({ type: 'Name', name, kind: 'int', value: buf[next + 1] });
				p = next + 2;
			} else if (valOp === 0x0B) {
				objects.push({ type: 'Name', name, kind: 'int', value: readU16(buf, next + 1) });
				p = next + 3;
			} else if (valOp === 0x0C) {
				objects.push({ type: 'Name', name, kind: 'int', value: readU32(buf, next + 1) });
				p = next + 5;
			} else if (valOp === 0x11) {
				// BufferOp
				const { pkgLen, consumed } = decodeAmlPkgLength(buf, next + 1);
				const pkgEnd = next + 1 + pkgLen;
				assert.ok(pkgEnd <= end, `BufferOp overflows bounds: ${pkgEnd} > ${end}`);
				let dataPos = next + 1 + consumed;
				const szOp = buf[dataPos];
				let declaredLen = 0;
				if (szOp === 0x00) {
					declaredLen = 0;
					dataPos += 1;
				} else if (szOp === 0x01) {
					declaredLen = 1;
					dataPos += 1;
				} else if (szOp === 0x0A) {
					declaredLen = buf[dataPos + 1];
					dataPos += 2;
				} else if (szOp === 0x0B) {
					declaredLen = readU16(buf, dataPos + 1);
					dataPos += 3;
				} else {
					assert.fail(`Unexpected BufferSize opcode 0x${szOp.toString(16)}`);
				}
				const bytes = buf.subarray(dataPos, pkgEnd);
				assert.equal(bytes.length, declaredLen, `Buffer ${name} length mismatch`);
				objects.push({ type: 'Name', name, kind: 'buffer', bytes });
				p = pkgEnd;
			} else if (valOp === 0x12) {
				// PackageOp
				const { pkgLen, consumed } = decodeAmlPkgLength(buf, next + 1);
				const pkgEnd = next + 1 + pkgLen;
				assert.ok(pkgEnd <= end, `PackageOp overflows bounds: ${pkgEnd} > ${end}`);
				const numElements = buf[next + 1 + consumed];
				objects.push({
					type: 'Name',
					name,
					kind: 'package',
					numElements,
					raw: buf.subarray(next + 1 + consumed + 1, pkgEnd),
				});
				p = pkgEnd;
			} else {
				assert.fail(`Unexpected AML value opcode 0x${valOp.toString(16)} for ${name}`);
			}
		} else {
			assert.fail(`Unexpected AML opcode 0x${op.toString(16)} at offset ${p}`);
		}
	}
	assert.equal(p, end, 'AML stream should end exactly on container boundary');
	return objects;
}

test('ACPI 2.0 tables have valid checksums, signatures, alignment, and pointers', () => {
	// Intentionally pass a non-64-byte-aligned acpiBase to verify FACS 64-byte alignment.
	const acpiBase = 0x00F00010;
	const rsdpAddr = 0x000FE100;
	const bundle = buildAcpiTables({ acpiBase, rsdpAddr, cpuCount: 4 });

	// 1. RSDP (36 bytes, rev 2, OEM VIBEOS, both 20-byte and 36-byte checksums == 0).
	const rsdp = bundle.tables.rsdp;
	assert.equal(rsdp.length, 36);
	assert.equal(readAscii(rsdp, 0, 8), 'RSD PTR ');
	assert.equal(readAscii(rsdp, 9, 6), 'VIBEOS');
	assert.equal(rsdp[15], 2, 'RSDP revision must be 2 (ACPI 2.0)');
	assert.equal(readU32(rsdp, 16), bundle.addresses.rsdt);
	assert.equal(readU32(rsdp, 20), 36);
	assert.equal(readU64(rsdp, 24), BigInt(bundle.addresses.xsdt));
	assert.equal(acpiChecksum(rsdp, 0, 20), 0, 'RSDP ACPI 1.0 checksum (0..19) must be 0');
	assert.equal(acpiChecksum(rsdp, 0, 36), 0, 'RSDP extended checksum (0..35) must be 0');

	// 2. FACS is 64 bytes and 64-byte aligned.
	assert.equal(bundle.addresses.facs % 64, 0, 'FACS must be 64-byte aligned');
	assert.equal(readAscii(bundle.tables.facs, 0, 4), 'FACS');
	assert.equal(readU32(bundle.tables.facs, 4), 64);

	// 3. Every SDT table has 8-bit checksum == 0 and matching signature + length.
	const sdtChecks = [
		['RSDT', bundle.tables.rsdt, bundle.addresses.rsdt],
		['XSDT', bundle.tables.xsdt, bundle.addresses.xsdt],
		['FACP', bundle.tables.fadt, bundle.addresses.fadt],
		['APIC', bundle.tables.madt, bundle.addresses.madt],
		['HPET', bundle.tables.hpet, bundle.addresses.hpet],
		['DSDT', bundle.tables.dsdt, bundle.addresses.dsdt],
	];

	for (const [sig, table, addr] of sdtChecks) {
		assert.equal(readAscii(table, 0, 4), sig, `${sig} signature mismatch`);
		assert.equal(readU32(table, 4), table.length, `${sig} length field mismatch`);
		assert.equal(acpiChecksum(table), 0, `${sig} checksum must be 0`);
		// Verify reclaimBlob holds the exact table bytes at addr - acpiBase.
		const rel = addr - acpiBase;
		const slice = bundle.reclaimBlob.subarray(rel, rel + table.length);
		assert.deepEqual(slice, table, `${sig} bytes in reclaimBlob mismatch`);
	}

	// 4. RSDT and XSDT both point to FADT, MADT, HPET.
	const rsdt = bundle.tables.rsdt;
	assert.equal(rsdt.length, 36 + 3 * 4);
	assert.equal(readU32(rsdt, 36), bundle.addresses.fadt);
	assert.equal(readU32(rsdt, 40), bundle.addresses.madt);
	assert.equal(readU32(rsdt, 44), bundle.addresses.hpet);

	const xsdt = bundle.tables.xsdt;
	assert.equal(xsdt.length, 36 + 3 * 8);
	assert.equal(readU64(xsdt, 36), BigInt(bundle.addresses.fadt));
	assert.equal(readU64(xsdt, 44), BigInt(bundle.addresses.madt));
	assert.equal(readU64(xsdt, 52), BigInt(bundle.addresses.hpet));
});

test('FADT, MADT, and HPET tables contain all required ACPI 2.0 fields', () => {
	const bundle = buildAcpiTables({ acpiBase: 0x00E00000, rsdpAddr: 0x000FE100, cpuCount: 3 });

	// FADT (FACP) rev 3, 244 bytes.
	const fadt = bundle.tables.fadt;
	assert.equal(fadt.length, 244);
	assert.equal(fadt[8], 3, 'FADT revision must be 3');
	assert.equal(readU32(fadt, 36), bundle.addresses.facs);
	assert.equal(readU32(fadt, 40), bundle.addresses.dsdt);
	assert.equal(readU16(fadt, 46), ACPI_SCI_INT);
	assert.equal(readU32(fadt, 48), ACPI_SMI_CMD_PORT);
	assert.equal(fadt[52], ACPI_ENABLE_CMD);
	assert.equal(fadt[53], ACPI_DISABLE_CMD);
	assert.equal(readU32(fadt, 56), ACPI_PM1A_EVT_BLK);
	assert.equal(readU32(fadt, 64), ACPI_PM1A_CNT_BLK);
	assert.equal(readU32(fadt, 76), ACPI_PM_TMR_BLK);
	assert.equal(fadt[88], 4, 'PM1_EVT_LEN');
	assert.equal(fadt[89], 2, 'PM1_CNT_LEN');
	assert.equal(fadt[91], 4, 'PM_TMR_LEN');

	const expectedFlags =
		ACPI_FADT_WBINVD |
		ACPI_FADT_PROC_C1 |
		ACPI_FADT_SLP_BUTTON |
		ACPI_FADT_TMR_VAL_EXT |
		ACPI_FADT_RESET_REG_SUP;
	assert.equal(readU32(fadt, 112), expectedFlags);

	// RESET_REG GAS at offset 116: I/O space (1), port 0xCF9, reset value 0x06 at 128.
	assert.equal(fadt[116], 1, 'RESET_REG must be System I/O');
	assert.equal(readU64(fadt, 120), BigInt(ACPI_RESET_REG_PORT));
	assert.equal(fadt[128], ACPI_RESET_VALUE);

	// 64-bit extended pointers and GAS blocks.
	assert.equal(readU64(fadt, 132), BigInt(bundle.addresses.facs));
	assert.equal(readU64(fadt, 140), BigInt(bundle.addresses.dsdt));
	assert.equal(readU64(fadt, 152), BigInt(ACPI_PM1A_EVT_BLK));
	assert.equal(readU64(fadt, 176), BigInt(ACPI_PM1A_CNT_BLK));
	assert.equal(readU64(fadt, 212), BigInt(ACPI_PM_TMR_BLK));

	// MADT (APIC).
	const madt = bundle.tables.madt;
	assert.equal(readU32(madt, 36), ACPI_LAPIC_ADDR);
	assert.equal(readU32(madt, 40), 1, 'PCAT_COMPAT must be set');

	const lapics = [];
	const ioapics = [];
	const isos = [];
	const nmis = [];
	let pos = 44;
	while (pos < madt.length) {
		const type = madt[pos];
		const len = madt[pos + 1];
		assert.ok(len >= 2, 'MADT entry length must be >= 2');
		if (type === 0) {
			lapics.push({
				uid: madt[pos + 2],
				apicId: madt[pos + 3],
				flags: readU32(madt, pos + 4),
			});
		} else if (type === 1) {
			ioapics.push({
				id: madt[pos + 2],
				addr: readU32(madt, pos + 4),
				gsiBase: readU32(madt, pos + 8),
			});
		} else if (type === 2) {
			isos.push({
				bus: madt[pos + 2],
				source: madt[pos + 3],
				gsi: readU32(madt, pos + 4),
				flags: readU16(madt, pos + 8),
			});
		} else if (type === 4) {
			nmis.push({
				uid: madt[pos + 2],
				flags: readU16(madt, pos + 3),
				lint: madt[pos + 5],
			});
		}
		pos += len;
	}
	assert.equal(pos, madt.length);
	assert.equal(lapics.length, 3);
	assert.deepEqual(
		lapics.map((l) => l.apicId),
		[0, 1, 2],
	);
	assert.equal(ioapics.length, 1);
	assert.equal(ioapics[0].addr, ACPI_IOAPIC_ADDR);
	assert.equal(ioapics[0].gsiBase, 0);

	assert.equal(isos.length, 2);
	assert.deepEqual(isos[0], { bus: 0, source: 0, gsi: 2, flags: 0x0000 });
	assert.deepEqual(isos[1], { bus: 0, source: 9, gsi: 9, flags: 0x000F });

	assert.equal(nmis.length, 1);
	assert.equal(nmis[0].uid, 0xFF);
	assert.equal(nmis[0].lint, 1);

	// HPET ACPI table (56 bytes).
	const hpet = bundle.tables.hpet;
	assert.equal(hpet.length, 56);
	assert.equal(readU32(hpet, 36), HPET_GCAP_LO);
	assert.equal(hpet[40], 0, 'HPET GAS must be System Memory');
	assert.equal(readU64(hpet, 44), BigInt(ACPI_HPET_ADDR));
	assert.equal(readU16(hpet, 53), ACPI_HPET_MIN_TICK);
});

test('DSDT AML parses cleanly and defines \\_S5, \\_SB.PCI0 (_CRS, _PRT), and ISA devices', () => {
	const bundle = buildAcpiTables({ acpiBase: 0x00E00000, rsdpAddr: 0x000FE100 });
	const dsdt = bundle.tables.dsdt;
	assert.equal(acpiChecksum(dsdt), 0);

	const rootObjs = parseAmlObjects(dsdt, 36, dsdt.length);
	const s5 = rootObjs.find((o) => o.type === 'Name' && o.name === '\\_S5_');
	assert.ok(s5, '\\_S5 package must exist at root');
	assert.equal(s5.kind, 'package');
	assert.equal(s5.numElements, 4);
	assert.deepEqual(Array.from(s5.raw), [0x00, 0x00, 0x00, 0x00]);

	const sb = rootObjs.find((o) => o.type === 'Scope' && o.name === '\\_SB_');
	assert.ok(sb, '\\_SB scope must exist');

	const pci0 = sb.children.find((o) => o.type === 'Device' && o.name === 'PCI0');
	assert.ok(pci0, '\\_SB.PCI0 device must exist');

	const pci0Hid = pci0.children.find((o) => o.name === '_HID');
	const pci0Adr = pci0.children.find((o) => o.name === '_ADR');
	const pci0Uid = pci0.children.find((o) => o.name === '_UID');
	const pci0Crs = pci0.children.find((o) => o.name === '_CRS');
	const pci0Prt = pci0.children.find((o) => o.name === '_PRT');

	assert.equal(pci0Hid?.value, encodeEisaId('PNP0A03'));
	assert.equal(pci0Adr?.value, 0);
	assert.equal(pci0Uid?.value, 0);
	assert.equal(pci0Crs?.kind, 'buffer');
	// Verify PCI0 _CRS ends with EndTag [0x79, 0x00] and contains MMIO 0xC0000000..0xFEBFFFFF.
	const crsBytes = pci0Crs.bytes;
	assert.equal(crsBytes[crsBytes.length - 2], 0x79);
	assert.equal(crsBytes[crsBytes.length - 1], 0x00);
	// DWord memory descriptor starts at offset 16 + 16 + 16 = 48.
	assert.equal(crsBytes[48], 0x87);
	assert.equal(readU32(crsBytes, 48 + 10), 0xC0000000);
	assert.equal(readU32(crsBytes, 48 + 14), 0xFEBFFFFF);

	assert.equal(pci0Prt?.kind, 'package');
	assert.equal(pci0Prt.numElements, 16, '_PRT must route slots 1..4 x INTA..INTD (16 entries)');

	const isa = pci0.children.find((o) => o.type === 'Device' && o.name === 'ISA_');
	assert.ok(isa, '\\_SB.PCI0.ISA device must exist');
	const isaAdr = isa.children.find((o) => o.name === '_ADR');
	assert.equal(isaAdr?.value, 0x00010000);

	const expectedIsaDevices = [
		['HPET', 'PNP0103'],
		['PIC_', 'PNP0000'],
		['TIMR', 'PNP0100'],
		['RTC_', 'PNP0B00'],
		['KBD_', 'PNP0303'],
		['MOU_', 'PNP0F13'],
	];
	for (const [devName, eisa] of expectedIsaDevices) {
		const dev = isa.children.find((o) => o.type === 'Device' && o.name === devName);
		assert.ok(dev, `ISA child device ${devName} must exist`);
		const hid = dev.children.find((o) => o.name === '_HID');
		assert.equal(hid?.value, encodeEisaId(eisa), `${devName} _HID mismatch`);
		const crs = dev.children.find((o) => o.name === '_CRS');
		assert.equal(crs?.kind, 'buffer', `${devName} must define _CRS`);
	}

	// Verify HPET _CRS contains fixed memory descriptor at 0xFED00000.
	const hpetDev = isa.children.find((o) => o.name === 'HPET');
	const hpetCrs = hpetDev.children.find((o) => o.name === '_CRS').bytes;
	assert.equal(hpetCrs[0], 0x86);
	assert.equal(readU32(hpetCrs, 4), ACPI_HPET_ADDR);
});

test('AcpiPmDevice handles ACPI_ENABLE/DISABLE, PM1_STS W1C, S5 power-off, and 3.579545 MHz PM_TMR', () => {
	let fakeNs = 0;
	let powerOffCount = 0;
	let resetCount = 0;
	let sciCount = 0;

	const pm = new AcpiPmDevice({
		nowNs: () => fakeNs,
		onPowerOff: () => powerOffCount++,
		onReset: () => resetCount++,
		onSci: () => sciCount++,
	});

	// Initially ACPI is disabled (SCI_EN = 0).
	assert.equal(pm.in16(ACPI_PM1A_CNT_BLK) & ACPI_PM1_CNT_SCI_EN, 0);

	// Writing ACPI_ENABLE (0xF1) to SMI_CMD (0xB2) sets SCI_EN.
	pm.out8(ACPI_SMI_CMD_PORT, ACPI_ENABLE_CMD);
	assert.equal(pm.in16(ACPI_PM1A_CNT_BLK) & ACPI_PM1_CNT_SCI_EN, ACPI_PM1_CNT_SCI_EN);
	assert.equal(pm.isAcpiEnabled(), true);

	// Writing ACPI_DISABLE (0xF0) clears SCI_EN.
	pm.out8(ACPI_SMI_CMD_PORT, ACPI_DISABLE_CMD);
	assert.equal(pm.in16(ACPI_PM1A_CNT_BLK) & ACPI_PM1_CNT_SCI_EN, 0);
	assert.equal(pm.isAcpiEnabled(), false);

	// Re-enable ACPI and test PM1_EN + PM1_STS write-1-to-clear + SCI delivery.
	pm.out8(ACPI_SMI_CMD_PORT, ACPI_ENABLE_CMD);
	pm.out16(ACPI_PM1A_EVT_BLK + 2, ACPI_PM1_STS_PWRBTN_STS);
	assert.equal(pm.in16(ACPI_PM1A_EVT_BLK + 2), ACPI_PM1_STS_PWRBTN_STS);

	pm.raisePm1Event(ACPI_PM1_STS_PWRBTN_STS);
	assert.equal(pm.in16(ACPI_PM1A_EVT_BLK), ACPI_PM1_STS_PWRBTN_STS);
	assert.equal(sciCount, 1);

	// Write-1-to-clear clears PWRBTN_STS.
	pm.out16(ACPI_PM1A_EVT_BLK, ACPI_PM1_STS_PWRBTN_STS);
	assert.equal(pm.in16(ACPI_PM1A_EVT_BLK), 0);

	// PM_TMR monotonic 3.579545 MHz progression.
	const t0 = pm.in32(ACPI_PM_TMR_BLK);
	assert.equal(t0, 0);

	fakeNs += 1_000_000_000; // +1 second
	const t1 = pm.in32(ACPI_PM_TMR_BLK);
	assert.equal(t1, ACPI_PM_TMR_FREQ_HZ);

	fakeNs += 500_000_000; // +0.5 second
	const t2 = pm.in32(ACPI_PM_TMR_BLK);
	assert.equal(t2, Math.floor(ACPI_PM_TMR_FREQ_HZ * 1.5));
	assert.ok(t2 > t1 && t1 > t0, 'PM_TMR must advance monotonically');

	// ACPI S5 soft power-off via PM1a_CNT (SLP_TYP=0, SLP_EN=1).
	pm.out16(ACPI_PM1A_CNT_BLK, ACPI_PM1_CNT_SCI_EN | ACPI_PM1_CNT_SLP_EN);
	assert.equal(powerOffCount, 1, 'S5 write must trigger onPowerOff');
	assert.equal(
		pm.in16(ACPI_PM1A_CNT_BLK) & ACPI_PM1_CNT_SLP_EN,
		0,
		'SLP_EN must read back as 0',
	);

	// Split 8-bit write to PM1a_CNT high byte also triggers S5 power-off.
	pm.out8(ACPI_PM1A_CNT_BLK + 1, (ACPI_PM1_CNT_SLP_EN >>> 8) & 0xFF);
	assert.equal(powerOffCount, 2);

	// Reset register 0xCF9 with value 0x06 triggers onReset.
	pm.out8(ACPI_RESET_REG_PORT, ACPI_RESET_VALUE);
	assert.equal(resetCount, 1);
});

test('HpetDevice exposes capabilities and advances 64-bit main counter at 10 MHz', () => {
	const hpet = new HpetDevice();

	// GCAP_ID low & high 32-bit registers.
	assert.equal(hpet.read32(HPET_REG_GCAP_ID), HPET_GCAP_LO);
	assert.equal(hpet.read32(HPET_REG_GCAP_ID + 4), HPET_GCAP_HI);
	assert.equal(hpet.read32(HPET_REG_GCAP_ID + 4), HPET_CLK_PERIOD_FS);
	// Verify vendor=0x8086, LEG_RT_CAP=1, COUNT_SIZE_CAP=1, NUM_TIM_CAP=2 (3 timers).
	const gcapLo = hpet.read32(HPET_REG_GCAP_ID);
	assert.equal((gcapLo >>> 16) & 0xFFFF, 0x8086);
	assert.notEqual(gcapLo & (1 << 15), 0);
	assert.notEqual(gcapLo & (1 << 13), 0);
	assert.equal((gcapLo >>> 8) & 0x1F, 2);

	// Each of the 3 timers reports IRQ route capabilities for GSIs 2, 8, 10, 11.
	for (let i = 0; i < 3; i++) {
		const routeCap = hpet.read32(HPET_REG_TIM0_BASE + i * HPET_TIM_STRIDE + HPET_TIM_CONF_OFF + 4);
		assert.equal(routeCap, HPET_IRQ_ROUTE_CAP);
	}

	// Counter stays halted while ENABLE_CNF = 0.
	hpet.tick(10_000);
	assert.equal(hpet.read64(HPET_REG_MAIN_CNT), 0n);

	// Enable counter and advance 1 ms = 1,000,000 ns = 10,000 ticks at 10 MHz.
	hpet.write32(HPET_REG_GEN_CONF, HPET_GEN_CONF_ENABLE);
	hpet.tick(1_000_000);
	assert.equal(hpet.read64(HPET_REG_MAIN_CNT), 10_000n);

	// Sub-tick fractional ns accumulation (40 + 60 = 100 ns = 1 tick).
	hpet.tick(40);
	assert.equal(hpet.read64(HPET_REG_MAIN_CNT), 10_000n);
	hpet.tick(60);
	assert.equal(hpet.read64(HPET_REG_MAIN_CNT), 10_001n);

	// 64-bit main counter carries across the 32-bit boundary.
	hpet.write32(HPET_REG_GEN_CONF, 0);
	hpet.write32(HPET_REG_MAIN_CNT, 0xFFFFFFF0);
	hpet.write32(HPET_REG_MAIN_CNT + 4, 0x00000001);
	assert.equal(hpet.read64(HPET_REG_MAIN_CNT), 0x00000001FFFFFFF0n);
	hpet.write32(HPET_REG_GEN_CONF, HPET_GEN_CONF_ENABLE);
	hpet.tick(3_200); // +32 ticks
	assert.equal(hpet.read64(HPET_REG_MAIN_CNT), 0x0000000200000010n);
});

test('HpetDevice fires one-shot, periodic, legacy-routed, and level-triggered interrupts', () => {
	const irqs = [];
	const hpet = new HpetDevice({
		onIrq: (gsi, timerIndex) => irqs.push({ gsi, timerIndex }),
	});

	// 1. One-shot timer 0 routed to GSI 10 (non-legacy mode), comparator = 500 ticks (50 us).
	const t0Conf = HPET_REG_TIM0_BASE + HPET_TIM_CONF_OFF;
	const t0Cmp = HPET_REG_TIM0_BASE + HPET_TIM_CMP_OFF;
	hpet.write32(t0Conf, HPET_TN_INT_ENB | (10 << HPET_TN_INT_ROUTE_SHIFT));
	hpet.write64(t0Cmp, 500n);
	hpet.write32(HPET_REG_GEN_CONF, HPET_GEN_CONF_ENABLE);

	hpet.tick(49_900); // 499 ticks: not yet
	assert.equal(irqs.length, 0);

	hpet.tick(100); // 500 ticks: fires once on GSI 10
	assert.deepEqual(irqs, [{ gsi: 10, timerIndex: 0 }]);

	hpet.tick(100_000); // one-shot must not re-fire
	assert.equal(irqs.length, 1);

	// 2. Periodic timer 1 with Legacy Replacement routing (Timer 1 -> GSI 8) and level-triggered status.
	irqs.length = 0;
	hpet.reset();
	const t1Conf = HPET_REG_TIM0_BASE + HPET_TIM_STRIDE + HPET_TIM_CONF_OFF;
	const t1Cmp = HPET_REG_TIM0_BASE + HPET_TIM_STRIDE + HPET_TIM_CMP_OFF;

	hpet.write32(
		t1Conf,
		HPET_TN_INT_ENB | HPET_TN_TYPE_PERIODIC | HPET_TN_VAL_SET | HPET_TN_INT_TYPE_LEVEL,
	);
	// First write sets initial comparator = 1000, second write sets period = 250.
	hpet.write64(t1Cmp, 1000n);
	assert.equal(
		hpet.read32(t1Conf) & HPET_TN_VAL_SET,
		0,
		'VAL_SET_CNF must auto-clear after first write',
	);
	hpet.write64(t1Cmp, 250n);

	// Enable HPET with LEG_RT_CNF=1 (Timer 0 -> GSI 2, Timer 1 -> GSI 8).
	hpet.write32(HPET_REG_GEN_CONF, HPET_GEN_CONF_ENABLE | HPET_GEN_CONF_LEGACY);

	// Advance 100 us (1000 ticks) -> 1st fire at 1000.
	hpet.tick(100_000);
	assert.deepEqual(irqs, [{ gsi: 8, timerIndex: 1 }]);
	assert.equal(hpet.read32(HPET_REG_GINTR_STA), 1 << 1, 'Level-triggered timer sets GINTR_STA');

	// Write-1-to-clear clears GINTR_STA bit 1.
	hpet.write32(HPET_REG_GINTR_STA, 1 << 1);
	assert.equal(hpet.read32(HPET_REG_GINTR_STA), 0);

	// Advance 75 us (750 ticks = 3 periods of 250) -> 3 more fires at 1250, 1500, 1750.
	hpet.tick(75_000);
	assert.equal(irqs.length, 4);
	assert.ok(irqs.every((e) => e.gsi === 8 && e.timerIndex === 1));

	// 3. Timer 2 in 32-bit periodic mode routed to GSI 11 (legacy mode does not override Timer 2).
	irqs.length = 0;
	hpet.reset();
	const t2Conf = HPET_REG_TIM0_BASE + 2 * HPET_TIM_STRIDE + HPET_TIM_CONF_OFF;
	const t2Cmp = HPET_REG_TIM0_BASE + 2 * HPET_TIM_STRIDE + HPET_TIM_CMP_OFF;
	hpet.write32(
		t2Conf,
		HPET_TN_INT_ENB |
			HPET_TN_TYPE_PERIODIC |
			HPET_TN_VAL_SET |
			HPET_TN_32MODE |
			(11 << HPET_TN_INT_ROUTE_SHIFT),
	);
	hpet.write32(t2Cmp, 100); // 10 us period
	hpet.write32(HPET_REG_GEN_CONF, HPET_GEN_CONF_ENABLE | HPET_GEN_CONF_LEGACY);

	hpet.tick(30_000); // 300 ticks -> 3 fires at 100, 200, 300
	assert.equal(irqs.length, 3);
	assert.ok(irqs.every((e) => e.gsi === 11 && e.timerIndex === 2));
});

test('HpetDevice.nextDeadlineNs and AcpiPmDevice readTickNs unlock boot timer calibration', () => {
	const hpet = new HpetDevice();
	assert.equal(hpet.nextDeadlineNs(), null);
	hpet.write32(HPET_REG_GEN_CONF, HPET_GEN_CONF_ENABLE);
	assert.equal(hpet.nextDeadlineNs(), null, 'no comparator has INT_ENB yet');

	const t0Conf = HPET_REG_TIM0_BASE + HPET_TIM_CONF_OFF;
	const t0Cmp = HPET_REG_TIM0_BASE + HPET_TIM_CMP_OFF;
	hpet.write32(t0Conf, HPET_TN_INT_ENB | (10 << HPET_TN_INT_ROUTE_SHIFT));
	hpet.write64(t0Cmp, 2500n); // 250 us
	assert.equal(hpet.nextDeadlineNs(), 250_000);

	hpet.tick(100_050); // 1000 ticks + 50 ns remainder -> 1500 ticks - 50 ns = 149,950 ns
	assert.equal(hpet.nextDeadlineNs(), 149_950);

	const pm = new AcpiPmDevice({ nowNs: () => 0, readTickNs: 280 });
	const p0 = pm.in32(ACPI_PM_TMR_BLK);
	const p1 = pm.in32(ACPI_PM_TMR_BLK);
	const p2 = pm.in32(ACPI_PM_TMR_BLK);
	assert.ok(p1 > p0 && p2 > p1, 'PM_TMR advances monotonically on consecutive polls');
});
