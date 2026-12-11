// Pure TypeScript Microsoft Management Console (mmc.exe) snap-in host and renderer.
// Supports devmgmt.msc, services.msc (live SCM), eventvwr.msc (live EventLog),
// and diskmgmt.msc (virtual volumes), with Classic, XP, Win7, and Win10 HTML/CSS themes.

import {
	ScmAccess,
	ServiceAccess,
	ServiceControl,
	ServiceControlManager,
	ServiceStartType,
	ServiceState,
} from './services';

export type MmcSnapInId = 'devmgmt.msc' | 'services.msc' | 'eventvwr.msc' | 'diskmgmt.msc';
export type MmcTheme = 'classic' | 'xp' | 'win7' | 'win10';

export type EventLogChannel = 'Application' | 'Security' | 'System' | 'Setup';
export type EventLogLevel = 'Information' | 'Warning' | 'Error' | 'Critical' | 'Audit Success' | 'Audit Failure';

export interface EventLogEntry {
	recordId: number;
	channel: EventLogChannel;
	level: EventLogLevel;
	timestamp: string;
	source: string;
	eventId: number;
	taskCategory: string;
	computer: string;
	message: string;
}

export interface EventLogQueryOptions {
	channel?: EventLogChannel;
	level?: EventLogLevel;
	source?: string;
	limit?: number;
}

export class EventLog {
	private readonly entries: EventLogEntry[] = [];
	private nextRecordId = 1;
	private readonly computerName: string;

	constructor(computerName = 'DESKTOP-VIBEOS', seedDefaults = true) {
		this.computerName = computerName;
		if (seedDefaults) {
			this.seedBootEvents();
		}
	}

	private seedBootEvents(): void {
		const now = Date.now();
		const iso = (offsetMs: number): string => new Date(now - offsetMs).toISOString();

		this.writeEvent({
			channel: 'System',
			level: 'Information',
			source: 'EventLog',
			eventId: 6005,
			taskCategory: 'None',
			timestamp: iso(120000),
			message: 'The Event log service was started.',
		});
		this.writeEvent({
			channel: 'System',
			level: 'Information',
			source: 'Kernel-General',
			eventId: 12,
			taskCategory: '(1)',
			timestamp: iso(119500),
			message: 'The operating system started on vibeOS virtual x86/x64 hardware.',
		});
		this.writeEvent({
			channel: 'System',
			level: 'Information',
			source: 'Service Control Manager',
			eventId: 7036,
			taskCategory: 'None',
			timestamp: iso(118000),
			message: 'The Plug and Play service entered the running state.',
		});
		this.writeEvent({
			channel: 'System',
			level: 'Information',
			source: 'NE2000',
			eventId: 5002,
			taskCategory: 'Network',
			timestamp: iso(116000),
			message: 'NE2000 Compatible PCI Ethernet Adapter link established at 100 Mbps.',
		});
		this.writeEvent({
			channel: 'Application',
			level: 'Information',
			source: 'MsiInstaller',
			eventId: 1033,
			taskCategory: 'None',
			timestamp: iso(60000),
			message: 'Windows Installer service initialized and ready.',
		});
		this.writeEvent({
			channel: 'Security',
			level: 'Audit Success',
			source: 'Microsoft-Windows-Security-Auditing',
			eventId: 4624,
			taskCategory: 'Logon',
			timestamp: iso(90000),
			message: 'An account was successfully logged on (user).',
		});
		this.writeEvent({
			channel: 'Setup',
			level: 'Information',
			source: 'Servicing',
			eventId: 1,
			taskCategory: 'None',
			timestamp: iso(115000),
			message: 'vibeOS NT compatibility layer components verified.',
		});
	}

	writeEvent(input: Omit<EventLogEntry, 'recordId' | 'computer' | 'timestamp'> & { timestamp?: string }): EventLogEntry {
		const entry: EventLogEntry = {
			recordId: this.nextRecordId++,
			channel: input.channel,
			level: input.level,
			timestamp: input.timestamp ?? new Date().toISOString(),
			source: input.source,
			eventId: input.eventId,
			taskCategory: input.taskCategory,
			computer: this.computerName,
			message: input.message,
		};
		this.entries.push(entry);
		return entry;
	}

	queryEvents(options: EventLogQueryOptions = {}): EventLogEntry[] {
		let filtered = this.entries.filter((e) => {
			if (options.channel && e.channel !== options.channel) return false;
			if (options.level && e.level !== options.level) return false;
			if (options.source && e.source.toLowerCase() !== options.source.toLowerCase()) return false;
			return true;
		});
		// Most recent first, matching Windows Event Viewer
		filtered = [...filtered].reverse();
		if (options.limit !== undefined && options.limit >= 0) {
			return filtered.slice(0, options.limit);
		}
		return filtered;
	}

	countByChannel(): Record<EventLogChannel, number> {
		const counts: Record<EventLogChannel, number> = {
			Application: 0,
			Security: 0,
			System: 0,
			Setup: 0,
		};
		for (const e of this.entries) {
			counts[e.channel]++;
		}
		return counts;
	}

	clearChannel(channel: EventLogChannel): number {
		let removed = 0;
		for (let i = this.entries.length - 1; i >= 0; i--) {
			if (this.entries[i].channel === channel) {
				this.entries.splice(i, 1);
				removed++;
			}
		}
		return removed;
	}
}

export interface VirtualHardwareDevice {
	id: string;
	category: string;
	name: string;
	manufacturer: string;
	driverVersion: string;
	hardwareId: string;
	busLocation: string;
	status: 'Working properly' | 'Disabled' | 'Problem';
}

export interface VirtualVolumeDescriptor {
	id: string;
	driveLetter: string;
	label: string;
	fileSystem: 'NTFS' | 'FAT32' | 'CDFS' | 'RAW';
	capacityMb: number;
	freeMb: number;
	healthStatus: string;
	flags: string[];
}

export interface VirtualDiskDescriptor {
	diskNumber: number;
	model: string;
	type: 'Basic' | 'Dynamic' | 'Removable';
	partitionStyle: 'MBR' | 'GPT';
	status: 'Online' | 'Offline';
	totalMb: number;
	volumes: VirtualVolumeDescriptor[];
}

export interface MmcTreeNode {
	id: string;
	label: string;
	icon: string;
	expanded?: boolean;
	selected?: boolean;
	badge?: string;
	children?: MmcTreeNode[];
}

export interface MmcColumn {
	key: string;
	label: string;
	width?: string;
}

export interface MmcRow {
	id: string;
	cells: Record<string, string>;
	statusTone?: 'ok' | 'warn' | 'error' | 'muted';
	meta?: Record<string, unknown>;
}

export interface MmcAction {
	id: string;
	label: string;
	enabled: boolean;
}

export interface MmcSnapInView {
	snapInId: MmcSnapInId;
	title: string;
	computerName: string;
	tree: MmcTreeNode[];
	columns: MmcColumn[];
	rows: MmcRow[];
	actions: MmcAction[];
	statusBarText: string;
	extra?: Record<string, unknown>;
}

export interface MmcHostOptions {
	computerName?: string;
	scm?: ServiceControlManager;
	eventLog?: EventLog;
	devices?: VirtualHardwareDevice[];
	disks?: VirtualDiskDescriptor[];
}

export function getDefaultVirtualHardware(): VirtualHardwareDevice[] {
	return [
		{
			id: 'computer-acpi',
			category: 'Computer',
			name: 'ACPI x64-based PC',
			manufacturer: '(Standard computers)',
			driverVersion: '10.0.19045.1',
			hardwareId: 'ACPI_HAL\\PNP0C08',
			busLocation: 'Root',
			status: 'Working properly',
		},
		{
			id: 'cpu-0',
			category: 'Processors',
			name: 'vibeOS Virtual x86/x64 CPU',
			manufacturer: 'vibeOS / v86 Virtual CPU',
			driverVersion: '10.0.19045.1',
			hardwareId: 'ACPI\\GenuineIntel_-_x86_Family_6',
			busLocation: 'Socket 0',
			status: 'Working properly',
		},
		{
			id: 'pci-bus',
			category: 'System devices',
			name: 'PCI Bus',
			manufacturer: '(Standard system devices)',
			driverVersion: '10.0.19045.1',
			hardwareId: 'ACPI\\PNP0A03',
			busLocation: 'PCI Bus 0',
			status: 'Working properly',
		},
		{
			id: 'pci-host-bridge',
			category: 'System devices',
			name: 'Intel 440FX PCI Host Bridge',
			manufacturer: 'Intel',
			driverVersion: '10.0.19045.1',
			hardwareId: 'PCI\\VEN_8086&DEV_1237',
			busLocation: 'PCI bus 0, device 0, function 0',
			status: 'Working properly',
		},
		{
			id: 'display-bochs-svga',
			category: 'Display adapters',
			name: 'Bochs SVGA Adapter (BGA VBE)',
			manufacturer: 'Bochs / vibeOS Display',
			driverVersion: '2.6.11.0',
			hardwareId: 'PCI\\VEN_1234&DEV_1111',
			busLocation: 'PCI bus 0, device 2, function 0',
			status: 'Working properly',
		},
		{
			id: 'net-ne2k',
			category: 'Network adapters',
			name: 'NE2000 Compatible PCI Ethernet Adapter (NE2K)',
			manufacturer: 'Realtek / vibeOS WispNet',
			driverVersion: '5.508.803.2000',
			hardwareId: 'PCI\\VEN_10EC&DEV_8029',
			busLocation: 'PCI bus 0, device 3, function 0',
			status: 'Working properly',
		},
		{
			id: 'audio-sb16',
			category: 'Sound, video and game controllers',
			name: 'Creative Sound Blaster 16 (SB16)',
			manufacturer: 'Creative Technology Ltd.',
			driverVersion: '4.12.01.2001',
			hardwareId: 'ISAPNP\\CTL0001',
			busLocation: 'ISA Bus (I/O 0x220, IRQ 5, DMA 1)',
			status: 'Working properly',
		},
		{
			id: 'storage-ide',
			category: 'IDE ATA/ATAPI controllers',
			name: 'Standard Dual Channel PCI IDE Controller',
			manufacturer: '(Standard IDE ATA/ATAPI controllers)',
			driverVersion: '10.0.19045.1',
			hardwareId: 'PCI\\VEN_8086&DEV_7010',
			busLocation: 'PCI bus 0, device 1, function 1',
			status: 'Working properly',
		},
		{
			id: 'storage-ahci',
			category: 'IDE ATA/ATAPI controllers',
			name: 'Standard SATA AHCI Controller',
			manufacturer: 'Standard SATA AHCI Controller',
			driverVersion: '10.0.19045.1',
			hardwareId: 'PCI\\VEN_8086&DEV_2922',
			busLocation: 'PCI bus 0, device 4, function 0',
			status: 'Working properly',
		},
		{
			id: 'disk-vibeos',
			category: 'Disk drives',
			name: 'vibeOS Virtual ATA/SATA Disk',
			manufacturer: '(Standard disk drives)',
			driverVersion: '10.0.19045.1',
			hardwareId: 'IDE\\DiskvibeOS_Virtual_HD____1.0',
			busLocation: 'Bus Number 0, Target Id 0, LUN 0',
			status: 'Working properly',
		},
		{
			id: 'mouse-ps2',
			category: 'Mice and other pointing devices',
			name: 'PS/2 Compatible Mouse',
			manufacturer: 'Microsoft',
			driverVersion: '10.0.19045.1',
			hardwareId: 'ACPI\\PNP0F13',
			busLocation: 'Plugged into PS/2 mouse port (IRQ 12)',
			status: 'Working properly',
		},
		{
			id: 'mouse-usb-hid',
			category: 'Mice and other pointing devices',
			name: 'USB HID-compliant Mouse',
			manufacturer: 'Microsoft',
			driverVersion: '10.0.19045.1',
			hardwareId: 'HID\\VID_0627&PID_0001',
			busLocation: 'USB Input Device (Port 1)',
			status: 'Working properly',
		},
		{
			id: 'kbd-ps2',
			category: 'Keyboards',
			name: 'Standard PS/2 Keyboard',
			manufacturer: '(Standard keyboards)',
			driverVersion: '10.0.19045.1',
			hardwareId: 'ACPI\\PNP0303',
			busLocation: 'Plugged into keyboard port (IRQ 1)',
			status: 'Working properly',
		},
		{
			id: 'kbd-usb-hid',
			category: 'Keyboards',
			name: 'USB HID Keyboard Device',
			manufacturer: '(Standard keyboards)',
			driverVersion: '10.0.19045.1',
			hardwareId: 'HID\\VID_0627&PID_0002',
			busLocation: 'USB Input Device (Port 2)',
			status: 'Working properly',
		},
	];
}

export function getDefaultVirtualDisks(): VirtualDiskDescriptor[] {
	return [
		{
			diskNumber: 0,
			model: 'vibeOS Virtual ATA/SATA Disk 0',
			type: 'Basic',
			partitionStyle: 'MBR',
			status: 'Online',
			totalMb: 65536,
			volumes: [
				{
					id: 'vol-sys-reserved',
					driveLetter: '',
					label: 'System Reserved',
					fileSystem: 'NTFS',
					capacityMb: 512,
					freeMb: 380,
					healthStatus: 'Healthy (System, Active, Primary Partition)',
					flags: ['System', 'Active', 'Primary'],
				},
				{
					id: 'vol-c',
					driveLetter: 'C:',
					label: 'vibeOS',
					fileSystem: 'NTFS',
					capacityMb: 65024,
					freeMb: 48200,
					healthStatus: 'Healthy (Boot, Page File, Crash Dump, Primary Partition)',
					flags: ['Boot', 'Page File', 'Primary'],
				},
			],
		},
		{
			diskNumber: 1,
			model: 'vibeOS Virtual Optical / Shared Volume',
			type: 'Removable',
			partitionStyle: 'MBR',
			status: 'Online',
			totalMb: 4096,
			volumes: [
				{
					id: 'vol-d',
					driveLetter: 'D:',
					label: 'VIBEOS_DATA',
					fileSystem: 'FAT32',
					capacityMb: 4096,
					freeMb: 2816,
					healthStatus: 'Healthy (Primary Partition)',
					flags: ['Primary'],
				},
			],
		},
	];
}

const SERVICE_STATE_TEXT: Record<number, string> = {
	[ServiceState.SERVICE_STOPPED]: 'Stopped',
	[ServiceState.SERVICE_START_PENDING]: 'Starting',
	[ServiceState.SERVICE_STOP_PENDING]: 'Stopping',
	[ServiceState.SERVICE_RUNNING]: 'Running',
	[ServiceState.SERVICE_CONTINUE_PENDING]: 'Resuming',
	[ServiceState.SERVICE_PAUSE_PENDING]: 'Pausing',
	[ServiceState.SERVICE_PAUSED]: 'Paused',
};

const START_TYPE_TEXT: Record<number, string> = {
	[ServiceStartType.SERVICE_BOOT_START]: 'Boot',
	[ServiceStartType.SERVICE_SYSTEM_START]: 'System',
	[ServiceStartType.SERVICE_AUTO_START]: 'Automatic',
	[ServiceStartType.SERVICE_DEMAND_START]: 'Manual',
	[ServiceStartType.SERVICE_DISABLED]: 'Disabled',
};

export class MmcHost {
	readonly computerName: string;
	readonly scm: ServiceControlManager;
	readonly eventLog: EventLog;
	private readonly devices: VirtualHardwareDevice[];
	private readonly disks: VirtualDiskDescriptor[];

	constructor(options: MmcHostOptions = {}) {
		this.computerName = options.computerName ?? 'DESKTOP-VIBEOS';
		this.scm = options.scm ?? new ServiceControlManager({ era: 'win10' });
		this.eventLog = options.eventLog ?? new EventLog(this.computerName, true);
		this.devices = options.devices ? options.devices.map((d) => ({ ...d })) : getDefaultVirtualHardware();
		this.disks = options.disks ? options.disks.map((d) => ({ ...d, volumes: d.volumes.map((v) => ({ ...v })) })) : getDefaultVirtualDisks();
	}

	openSnapIn(
		snapIn: MmcSnapInId | string,
		options: { channel?: EventLogChannel; category?: string } = {},
	): MmcSnapInView {
		const normalized = snapIn.trim().toLowerCase();
		if (normalized === 'devmgmt.msc' || normalized === 'devmgmt') {
			return this.buildDeviceManagerView(options.category);
		}
		if (normalized === 'services.msc' || normalized === 'services') {
			return this.buildServicesView();
		}
		if (normalized === 'eventvwr.msc' || normalized === 'eventvwr') {
			return this.buildEventViewerView(options.channel);
		}
		if (normalized === 'diskmgmt.msc' || normalized === 'diskmgmt') {
			return this.buildDiskManagementView();
		}
		throw new Error(`Unsupported MMC snap-in: ${snapIn}`);
	}

	controlServiceAction(
		serviceName: string,
		action: 'start' | 'stop' | 'pause' | 'continue' | 'restart',
	): { ok: boolean; message: string } {
		const hScm = this.scm.openSCManager(null, null, ScmAccess.SC_MANAGER_ALL_ACCESS);
		if (!hScm.ok || hScm.value === undefined) return { ok: false, message: `OpenSCManager failed (${hScm.error})` };
		const scmHandle = hScm.value;

		try {
			const hSvc = this.scm.openService(scmHandle, serviceName, ServiceAccess.SERVICE_ALL_ACCESS);
			if (!hSvc.ok || hSvc.value === undefined) return { ok: false, message: `OpenService failed (${hSvc.error})` };
			const svcHandle = hSvc.value;

			try {
				if (action === 'restart') {
					const stopRes = this.scm.controlService(svcHandle, ServiceControl.SERVICE_CONTROL_STOP);
					if (!stopRes.ok) return { ok: false, message: `Stop service failed (${stopRes.error})` };
					const startRes = this.scm.startService(svcHandle);
					if (!startRes.ok) return { ok: false, message: `Start service failed (${startRes.error})` };
				} else if (action === 'start') {
					const res = this.scm.startService(svcHandle);
					if (!res.ok) return { ok: false, message: `Start service failed (${res.error})` };
				} else {
					const ctrl = action === 'stop'
						? ServiceControl.SERVICE_CONTROL_STOP
						: action === 'pause'
							? ServiceControl.SERVICE_CONTROL_PAUSE
							: ServiceControl.SERVICE_CONTROL_CONTINUE;
					const res = this.scm.controlService(svcHandle, ctrl);
					if (!res.ok) return { ok: false, message: `Control service failed (${res.error})` };
				}

				this.eventLog.writeEvent({
					channel: 'System',
					level: 'Information',
					source: 'Service Control Manager',
					eventId: 7036,
					taskCategory: 'None',
					message: `MMC Services snap-in executed "${action}" on service "${serviceName}".`,
				});
				return { ok: true, message: `Service ${serviceName} ${action} succeeded.` };
			} finally {
				this.scm.closeServiceHandle(svcHandle);
			}
		} finally {
			this.scm.closeServiceHandle(scmHandle);
		}
	}

	private buildDeviceManagerView(categoryFilter?: string): MmcSnapInView {
		const grouped = new Map<string, VirtualHardwareDevice[]>();
		for (const dev of this.devices) {
			const list = grouped.get(dev.category) ?? [];
			list.push(dev);
			grouped.set(dev.category, list);
		}

		const categoryNodes: MmcTreeNode[] = [...grouped.entries()].map(([cat, list]) => ({
			id: `cat:${cat}`,
			label: cat,
			icon: 'folder',
			expanded: true,
			selected: categoryFilter === cat,
			badge: String(list.length),
			children: list.map((d) => ({
				id: d.id,
				label: d.name,
				icon: 'device',
			})),
		}));

		const visible = categoryFilter
			? this.devices.filter((d) => d.category.toLowerCase() === categoryFilter.toLowerCase())
			: this.devices;

		const rows: MmcRow[] = visible.map((d) => ({
			id: d.id,
			cells: {
				name: d.name,
				category: d.category,
				manufacturer: d.manufacturer,
				driverVersion: d.driverVersion,
				hardwareId: d.hardwareId,
				status: d.status,
			},
			statusTone: d.status === 'Working properly' ? 'ok' : d.status === 'Disabled' ? 'muted' : 'error',
			meta: { busLocation: d.busLocation },
		}));

		return {
			snapInId: 'devmgmt.msc',
			title: 'Device Manager',
			computerName: this.computerName,
			tree: [
				{
					id: 'root-devmgmt',
					label: this.computerName,
					icon: 'computer',
					expanded: true,
					selected: !categoryFilter,
					children: categoryNodes,
				},
			],
			columns: [
				{ key: 'name', label: 'Device Name', width: '28%' },
				{ key: 'category', label: 'Category', width: '18%' },
				{ key: 'manufacturer', label: 'Manufacturer', width: '18%' },
				{ key: 'driverVersion', label: 'Driver', width: '10%' },
				{ key: 'hardwareId', label: 'Hardware ID', width: '16%' },
				{ key: 'status', label: 'Status', width: '10%' },
			],
			rows,
			actions: [
				{ id: 'scan-hardware', label: 'Scan for hardware changes', enabled: true },
				{ id: 'properties', label: 'Properties', enabled: true },
				{ id: 'update-driver', label: 'Update driver', enabled: true },
			],
			statusBarText: `${visible.length} hardware device(s) detected on ${this.computerName}`,
			extra: { devices: visible },
		};
	}

	private buildServicesView(): MmcSnapInView {
		const records = this.scm.listServiceRecords();
		const runningCount = records.filter((r) => r.status.currentState === ServiceState.SERVICE_RUNNING).length;

		const rows: MmcRow[] = records.map((rec) => {
			const state = SERVICE_STATE_TEXT[rec.status.currentState] ?? 'Unknown';
			const startup = START_TYPE_TEXT[rec.config.startType] ?? 'Manual';
			return {
				id: rec.config.serviceName,
				cells: {
					name: rec.config.displayName,
					serviceName: rec.config.serviceName,
					description: rec.config.description ?? '',
					status: state,
					startupType: startup,
					logOnAs: rec.config.serviceStartName ?? 'LocalSystem',
				},
				statusTone: rec.status.currentState === ServiceState.SERVICE_RUNNING
					? 'ok'
					: rec.status.currentState === ServiceState.SERVICE_PAUSED
						? 'warn'
						: 'muted',
				meta: {
					pid: rec.status.processId,
					dependencies: rec.config.dependencies ?? [],
				},
			};
		});

		return {
			snapInId: 'services.msc',
			title: 'Services',
			computerName: this.computerName,
			tree: [
				{
					id: 'root-services',
					label: `Services (Local - ${this.computerName})`,
					icon: 'services',
					expanded: true,
					selected: true,
					badge: `${runningCount}/${records.length}`,
				},
			],
			columns: [
				{ key: 'name', label: 'Name', width: '24%' },
				{ key: 'serviceName', label: 'Service', width: '12%' },
				{ key: 'description', label: 'Description', width: '28%' },
				{ key: 'status', label: 'Status', width: '10%' },
				{ key: 'startupType', label: 'Startup Type', width: '12%' },
				{ key: 'logOnAs', label: 'Log On As', width: '14%' },
			],
			rows,
			actions: [
				{ id: 'start', label: 'Start service', enabled: true },
				{ id: 'stop', label: 'Stop service', enabled: true },
				{ id: 'pause', label: 'Pause service', enabled: true },
				{ id: 'restart', label: 'Restart service', enabled: true },
			],
			statusBarText: `${records.length} service(s) (${runningCount} running)`,
			extra: { totalServices: records.length, runningServices: runningCount },
		};
	}

	private buildEventViewerView(channel?: EventLogChannel): MmcSnapInView {
		const counts = this.eventLog.countByChannel();
		const activeChannel = channel ?? 'System';
		const events = this.eventLog.queryEvents({ channel: activeChannel });

		const channels: EventLogChannel[] = ['Application', 'Security', 'Setup', 'System'];
		const channelNodes: MmcTreeNode[] = channels.map((ch) => ({
			id: `channel:${ch}`,
			label: ch,
			icon: 'log',
			selected: ch === activeChannel,
			badge: String(counts[ch]),
		}));

		const rows: MmcRow[] = events.map((ev) => ({
			id: `event-${ev.recordId}`,
			cells: {
				level: ev.level,
				timestamp: ev.timestamp,
				source: ev.source,
				eventId: String(ev.eventId),
				taskCategory: ev.taskCategory,
				message: ev.message,
			},
			statusTone: ev.level === 'Error' || ev.level === 'Critical' || ev.level === 'Audit Failure'
				? 'error'
				: ev.level === 'Warning'
					? 'warn'
					: 'ok',
			meta: { recordId: ev.recordId, channel: ev.channel },
		}));

		return {
			snapInId: 'eventvwr.msc',
			title: 'Event Viewer',
			computerName: this.computerName,
			tree: [
				{
					id: 'root-eventvwr',
					label: `Event Viewer (Local)`,
					icon: 'eventvwr',
					expanded: true,
					children: [
						{
							id: 'windows-logs',
							label: 'Windows Logs',
							icon: 'folder',
							expanded: true,
							children: channelNodes,
						},
					],
				},
			],
			columns: [
				{ key: 'level', label: 'Level', width: '12%' },
				{ key: 'timestamp', label: 'Date and Time', width: '20%' },
				{ key: 'source', label: 'Source', width: '18%' },
				{ key: 'eventId', label: 'Event ID', width: '8%' },
				{ key: 'taskCategory', label: 'Task Category', width: '12%' },
				{ key: 'message', label: 'Message', width: '30%' },
			],
			rows,
			actions: [
				{ id: 'refresh', label: 'Refresh', enabled: true },
				{ id: 'clear-log', label: 'Clear Log...', enabled: true },
				{ id: 'filter-log', label: 'Filter Current Log...', enabled: true },
			],
			statusBarText: `${activeChannel}: ${events.length} event(s)`,
			extra: { activeChannel, counts, events },
		};
	}

	private buildDiskManagementView(): MmcSnapInView {
		const rows: MmcRow[] = [];
		const diskNodes: MmcTreeNode[] = [];

		for (const disk of this.disks) {
			diskNodes.push({
				id: `disk-${disk.diskNumber}`,
				label: `Disk ${disk.diskNumber} (${disk.type}, ${(disk.totalMb / 1024).toFixed(0)} GB)`,
				icon: 'disk',
				expanded: true,
				children: disk.volumes.map((v) => ({
					id: v.id,
					label: v.driveLetter ? `${v.label} (${v.driveLetter})` : v.label,
					icon: 'volume',
				})),
			});

			for (const vol of disk.volumes) {
				const freePct = vol.capacityMb > 0 ? Math.round((vol.freeMb / vol.capacityMb) * 100) : 0;
				rows.push({
					id: vol.id,
					cells: {
						volume: vol.driveLetter ? `${vol.label} (${vol.driveLetter})` : vol.label,
						layout: 'Simple',
						type: disk.type,
						fileSystem: vol.fileSystem,
						status: vol.healthStatus,
						capacity: `${(vol.capacityMb / 1024).toFixed(2)} GB`,
						freeSpace: `${(vol.freeMb / 1024).toFixed(2)} GB`,
						percentFree: `${freePct}%`,
					},
					statusTone: vol.healthStatus.startsWith('Healthy') ? 'ok' : 'warn',
					meta: { diskNumber: disk.diskNumber, partitionStyle: disk.partitionStyle },
				});
			}
		}

		return {
			snapInId: 'diskmgmt.msc',
			title: 'Disk Management',
			computerName: this.computerName,
			tree: [
				{
					id: 'root-diskmgmt',
					label: `Disk Management (${this.computerName})`,
					icon: 'diskmgmt',
					expanded: true,
					selected: true,
					children: diskNodes,
				},
			],
			columns: [
				{ key: 'volume', label: 'Volume', width: '16%' },
				{ key: 'layout', label: 'Layout', width: '9%' },
				{ key: 'type', label: 'Type', width: '9%' },
				{ key: 'fileSystem', label: 'File System', width: '10%' },
				{ key: 'status', label: 'Status', width: '28%' },
				{ key: 'capacity', label: 'Capacity', width: '10%' },
				{ key: 'freeSpace', label: 'Free Space', width: '10%' },
				{ key: 'percentFree', label: '% Free', width: '8%' },
			],
			rows,
			actions: [
				{ id: 'rescan', label: 'Rescan Disks', enabled: true },
				{ id: 'change-letter', label: 'Change Drive Letter and Paths...', enabled: true },
				{ id: 'properties', label: 'Properties', enabled: true },
			],
			statusBarText: `${this.disks.length} disk(s), ${rows.length} volume(s) online`,
			extra: { disks: this.disks },
		};
	}
}

function escapeHtml(raw: string): string {
	return raw
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function renderTreeNodesHtml(nodes: MmcTreeNode[]): string {
	if (nodes.length === 0) return '';
	const items = nodes.map((node) => {
		const cls = node.selected ? 'mmc-tree-label is-selected' : 'mmc-tree-label';
		const badge = node.badge ? `<span class="mmc-badge">${escapeHtml(node.badge)}</span>` : '';
		const childrenHtml = node.children && node.children.length > 0
			? `<ul class="mmc-tree-list">${renderTreeNodesHtml(node.children)}</ul>`
			: '';
		return `<li class="mmc-tree-item" data-node-id="${escapeHtml(node.id)}"><div class="${cls}" data-icon="${escapeHtml(node.icon)}">${escapeHtml(node.label)}${badge}</div>${childrenHtml}</li>`;
	});
	return items.join('');
}

export function getMmcThemeCss(theme: MmcTheme = 'win7'): string {
	const palette: Record<
		MmcTheme,
		{ bg: string; chrome: string; border: string; text: string; headerBg: string; accent: string; accentText: string; font: string }
	> = {
		classic: {
			bg: '#ffffff',
			chrome: '#d4d0c8',
			border: '#808080',
			text: '#000000',
			headerBg: '#d4d0c8',
			accent: '#0a246a',
			accentText: '#ffffff',
			font: 'Tahoma, "MS Sans Serif", sans-serif',
		},
		xp: {
			bg: '#ffffff',
			chrome: '#ece9d8',
			border: '#aca899',
			text: '#000000',
			headerBg: '#ebeadb',
			accent: '#316ac5',
			accentText: '#ffffff',
			font: 'Tahoma, "Open Sans", sans-serif',
		},
		win7: {
			bg: '#ffffff',
			chrome: '#f0f0f0',
			border: '#c6c6c6',
			text: '#1e1e1e',
			headerBg: '#f5f6f7',
			accent: '#3399ff',
			accentText: '#ffffff',
			font: '"Segoe UI", "Open Sans", sans-serif',
		},
		win10: {
			bg: '#ffffff',
			chrome: '#f3f3f3',
			border: '#d9d9d9',
			text: '#1a1a1a',
			headerBg: '#fafafa',
			accent: '#0078d7',
			accentText: '#ffffff',
			font: '"Segoe UI", "Open Sans", sans-serif',
		},
	};
	const p = palette[theme];
	return [
		`.mmc-root.mmc-theme-${theme} { display: flex; flex-direction: column; height: 100%; background: ${p.bg}; color: ${p.text}; font-family: ${p.font}; font-size: 12px; border: 1px solid ${p.border}; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-toolbar { display: flex; gap: 6px; padding: 4px 8px; background: ${p.chrome}; border-bottom: 1px solid ${p.border}; align-items: center; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-title { font-weight: 600; margin-right: auto; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-action-btn { background: ${p.headerBg}; border: 1px solid ${p.border}; color: ${p.text}; padding: 2px 8px; cursor: pointer; font-size: 11px; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-body { display: grid; grid-template-columns: 230px 1fr; flex: 1; min-height: 0; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-tree-pane { border-right: 1px solid ${p.border}; overflow: auto; padding: 6px; background: ${p.bg}; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-tree-list { list-style: none; margin: 0; padding-left: 14px; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-tree-pane > .mmc-tree-list { padding-left: 0; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-tree-label { padding: 2px 4px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-tree-label.is-selected { background: ${p.accent}; color: ${p.accentText}; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-badge { font-size: 10px; opacity: 0.8; margin-left: 6px; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-detail-pane { overflow: auto; background: ${p.bg}; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-table { width: 100%; border-collapse: collapse; table-layout: fixed; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-table th { text-align: left; padding: 4px 6px; background: ${p.headerBg}; border-bottom: 1px solid ${p.border}; border-right: 1px solid ${p.border}; font-weight: 600; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-table td { padding: 3px 6px; border-bottom: 1px solid #eeeeee; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-row.tone-error td { color: #b00020; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-row.tone-warn td { color: #8a5300; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-row.tone-muted td { color: #666666; }`,
		`.mmc-root.mmc-theme-${theme} .mmc-statusbar { padding: 3px 8px; background: ${p.chrome}; border-top: 1px solid ${p.border}; font-size: 11px; }`,
	].join('\n');
}

export function renderMmcSnapInHtml(view: MmcSnapInView, theme: MmcTheme = 'win7'): string {
	const actionsHtml = view.actions
		.map(
			(a) =>
				`<button type="button" class="mmc-action-btn" data-action="${escapeHtml(a.id)}"${a.enabled ? '' : ' disabled'}>${escapeHtml(a.label)}</button>`,
		)
		.join('');

	const headersHtml = view.columns
		.map((col) => {
			const style = col.width ? ` style="width:${escapeHtml(col.width)}"` : '';
			return `<th${style}>${escapeHtml(col.label)}</th>`;
		})
		.join('');

	const rowsHtml = view.rows
		.map((row) => {
			const toneClass = row.statusTone ? ` tone-${row.statusTone}` : '';
			const tds = view.columns
				.map((col) => `<td title="${escapeHtml(row.cells[col.key] ?? '')}">${escapeHtml(row.cells[col.key] ?? '')}</td>`)
				.join('');
			return `<tr class="mmc-row${toneClass}" data-row-id="${escapeHtml(row.id)}">${tds}</tr>`;
		})
		.join('');

	return [
		`<div class="mmc-root mmc-theme-${theme}" data-snapin="${escapeHtml(view.snapInId)}">`,
		`<div class="mmc-toolbar"><span class="mmc-title">${escapeHtml(view.title)} (${escapeHtml(view.snapInId)})</span>${actionsHtml}</div>`,
		'<div class="mmc-body">',
		`<aside class="mmc-tree-pane"><ul class="mmc-tree-list">${renderTreeNodesHtml(view.tree)}</ul></aside>`,
		`<section class="mmc-detail-pane"><table class="mmc-table"><thead><tr>${headersHtml}</tr></thead><tbody>${rowsHtml}</tbody></table></section>`,
		'</div>',
		`<div class="mmc-statusbar">${escapeHtml(view.statusBarText)}</div>`,
		'</div>',
	].join('');
}
