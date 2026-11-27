// xfdesktop src/xfdesktop-backdrop-cycler.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004 Brian Tarricone, <brian@tarricone.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
// Selection and timer interval state. GObject properties, guest directory
// monitoring and timer scheduling are bound in backdrop/runtime.ts.
// GLib filename collation and PRNG equivalence remain unverified.
import { CyclePeriod, ImageStyle } from './types.ts';

export class XfdesktopBackdropCycler {
	imageStyle = ImageStyle.Zoomed;
	curImageFile: string | null = null;
	enabled = false;
	period = CyclePeriod.Minutes;
	timer = 10;
	randomOrder = false;
	private imageFiles: string[] = [];
	private usedImageFiles: string[] = [];
	private readonly collator = new Intl.Collator(undefined, { numeric: true });

	// GLib filename collation is approximated by browser locale collation.
	fileCreated(file: string, hasMediaMimeType: boolean): void {
		if (!this.isEnabled()) return;
		if (this.imageFiles.includes(file) || this.usedImageFiles.includes(file)) return;
		if (!hasMediaMimeType) return;
		this.imageFiles.unshift(file);
		if (!this.randomOrder) this.sortImageList();
	}

	fileDeleted(file: string): void {
		if (!this.isEnabled()) return;
		let foundList = this.imageFiles;
		let index = foundList.indexOf(file);
		if (index === -1) {
			foundList = this.usedImageFiles;
			index = foundList.indexOf(file);
		}
		if (index !== -1) foundList.splice(index, 1);
	}

	hasImages(): boolean {
		return this.imageFiles.length !== 0 || this.usedImageFiles.length !== 0;
	}

	private sortImageList(): void {
		this.imageFiles.sort(this.collator.compare);
	}

	loadImageFiles(files: readonly string[]): void {
		if (this.imageFiles.length === 0 && this.usedImageFiles.length === 0 && this.isEnabled()) {
			this.imageFiles = [...files].reverse();
			if (!this.randomOrder) this.sortImageList();
		}
	}

	chooseNext(): string | null {
		if (!this.imageFiles.length) return null;
		const curLink = this.curImageFile === null ? -1 : this.imageFiles.indexOf(this.curImageFile);
		return this.imageFiles[(curLink + 1) % this.imageFiles.length];
	}

	chooseRandom(random: () => number = Math.random): string | null {
		if (!this.imageFiles.length) {
			if (!this.usedImageFiles.length) return null;
			this.imageFiles = this.usedImageFiles;
			this.usedImageFiles = [];
		}
		const nextFileIndex = Math.floor(random() * this.imageFiles.length);
		const [file] = this.imageFiles.splice(nextFileIndex, 1);
		this.usedImageFiles.unshift(file);
		return file;
	}

	chooseChronological(now = new Date()): string | null {
		const nItems = this.imageFiles.length;
		if (nItems === 0) return null;
		if (nItems === 1) return this.imageFiles[0];
		const epoch = Math.trunc(now.getHours() / (24 / Math.min(nItems, 24)));
		return this.imageFiles[epoch];
	}

	doCycle(now = new Date(), random: () => number = Math.random): string | null {
		if (!this.isEnabled()) return null;
		let newBackdrop: string | null;
		if (this.period === CyclePeriod.Chronological) newBackdrop = this.chooseChronological(now);
		else if (this.randomOrder) newBackdrop = this.chooseRandom(random);
		else newBackdrop = this.chooseNext();
		if (newBackdrop !== null) this.curImageFile = newBackdrop;
		return newBackdrop;
	}

	// zero means stop, null means retain the existing recurring interval.
	timerIntervalAfterCycle(now = new Date()): number | null {
		switch (this.period) {
			case CyclePeriod.Startup:
				return 0;
			case CyclePeriod.Chronological:
			case CyclePeriod.Hourly:
				return (59 - now.getMinutes()) * 60 + (60 - now.getSeconds());
			case CyclePeriod.Daily:
				return (23 - now.getHours()) * 3600 + (59 - now.getMinutes()) * 60 + (60 - now.getSeconds());
			default:
				return null;
		}
	}

	setImageStyle(style: ImageStyle): void {
		this.imageStyle = style;
	}

	setImageFilename(filename: string | null): void {
		if (this.curImageFile === filename) return;
		const parent = (path: string | null) => path === null ? null : path.slice(0, path.lastIndexOf('/'));
		if (parent(this.curImageFile) !== parent(filename)) {
			this.imageFiles = [];
			this.usedImageFiles = [];
		}
		this.curImageFile = filename;
	}

	setEnabled(enabled: boolean): void {
		if (this.enabled !== enabled) {
			this.enabled = enabled;
			if (!enabled) {
				this.imageFiles = [];
				this.usedImageFiles = [];
			}
		}
	}

	setPeriod(period: CyclePeriod): void {
		if (period !== CyclePeriod.Invalid) this.period = period;
	}

	setTimer(cycleTimer: number, now = new Date()): number {
		this.timer = Math.min(Math.max(0, Math.trunc(cycleTimer)), 65535);
		if (!this.timer || !this.isEnabled()) return 0;
		switch (this.period) {
			case CyclePeriod.Seconds:
				return this.timer;
			case CyclePeriod.Minutes:
				return this.timer * 60;
			case CyclePeriod.Hours:
				return this.timer * 3600;
			case CyclePeriod.Chronological:
			case CyclePeriod.Startup:
				return 1;
			case CyclePeriod.Hourly:
			case CyclePeriod.Daily:
				return this.timerIntervalAfterCycle(now) ?? 0;
			default:
				return 0;
		}
	}

	setRandomOrder(randomOrder: boolean): void {
		if (this.randomOrder !== randomOrder) {
			this.randomOrder = randomOrder;
			if (!randomOrder) {
				this.imageFiles = this.imageFiles.concat(this.usedImageFiles);
				this.usedImageFiles = [];
				this.sortImageList();
			}
		}
	}

	isEnabled(): boolean {
		return this.enabled && this.imageStyle !== ImageStyle.None && this.curImageFile !== null;
	}
}
