// xfwm4 4.20, settings-dialogs/range-debouncer.c, 7cadce332.
// Copyright (c) 2017 Viktor Odintsev <zakhams@gmail.com>
// GPL-2.0-or-later. GObject class registration and weak refs replaced by
// explicit view lifetime; property notifications preserve the C ordering.
export interface Range {
	getValue(): number;
	setValue(value: number): void;
	connect(name: string, callback: () => void): number;
	disconnect(id: number): void;
}

export class RangeDebouncer {
	private pressed = false;
	private range: Range | null = null;
	private signals: number[] = [];

	private readonly notify: (value: number) => void;
	constructor(notify: (value: number) => void) { this.notify = notify; }

	static bind(range: Range, notify: (value: number) => void): RangeDebouncer {
		const debouncer = new RangeDebouncer(notify);
		debouncer.range = range;
		debouncer.signals = [
			range.connect('value-changed', () => debouncer.valueChanged()),
			range.connect('button-press-event', () => debouncer.buttonPressed()),
			range.connect('button-release-event', () => debouncer.buttonReleased()),
			range.connect('destroy', () => debouncer.weakNotify()),
		];
		return debouncer;
	}

	finalize(): void {
		for (const signal of this.signals) this.range?.disconnect(signal);
		this.weakNotify();
	}

	getProperty(): number {
		return this.range?.getValue() ?? 0;
	}

	setProperty(value: number): void {
		if (this.range !== null && this.range.getValue() !== value) {
			this.range.setValue(value);
			this.notify(this.getProperty());
		}
	}

	weakNotify(): void {
		this.range = null;
		this.signals = [];
	}

	valueChanged(): void {
		if (!this.pressed) this.notify(this.getProperty());
	}

	buttonPressed(): false {
		this.pressed = true;
		return false;
	}

	buttonReleased(): false {
		this.pressed = false;
		this.notify(this.getProperty());
		return false;
	}
}
