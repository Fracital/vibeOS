// vqt/core.ts: Qt6-compatible signal/slot, QObject, and Qt enum primitives for the web.

export const Qt = {
	Horizontal: 1,
	Vertical: 2,
	AlignLeft: 0x0001,
	AlignRight: 0x0002,
	AlignHCenter: 0x0004,
	AlignTop: 0x0020,
	AlignBottom: 0x0040,
	AlignVCenter: 0x0080,
	AlignCenter: 0x0084,
	Unchecked: 0,
	PartiallyChecked: 1,
	Checked: 2,
	ToolButtonIconOnly: 0,
	ToolButtonTextOnly: 1,
	ToolButtonTextBesideIcon: 2,
	ToolButtonTextUnderIcon: 3,
} as const;

export type QtOrientation = typeof Qt.Horizontal | typeof Qt.Vertical;
export type QtToolButtonStyle =
	| typeof Qt.ToolButtonIconOnly
	| typeof Qt.ToolButtonTextOnly
	| typeof Qt.ToolButtonTextBesideIcon
	| typeof Qt.ToolButtonTextUnderIcon;

export type QSlot<Args extends unknown[] = []> = (...args: Args) => void;

export class QSignal<Args extends unknown[] = []> {
	private readonly listeners = new Set<QSlot<Args>>();

	connect(slot: QSlot<Args>): () => void {
		this.listeners.add(slot);
		return () => this.listeners.delete(slot);
	}

	disconnect(slot?: QSlot<Args>): void {
		if (!slot) this.listeners.clear();
		else this.listeners.delete(slot);
	}

	emit(...args: Args): void {
		for (const fn of [...this.listeners]) fn(...args);
	}
}

export class QObject {
	private _objectName = '';
	private _parent: QObject | null = null;
	private readonly _children: QObject[] = [];
	readonly destroyed = new QSignal<[QObject]>();

	constructor(parent: QObject | null = null) {
		if (parent) this.setParent(parent);
	}

	objectName(): string {
		return this._objectName;
	}

	setObjectName(name: string): void {
		this._objectName = name;
	}

	parent(): QObject | null {
		return this._parent;
	}

	setParent(parent: QObject | null): void {
		if (this._parent === parent) return;
		if (this._parent) {
			const idx = this._parent._children.indexOf(this);
			if (idx >= 0) this._parent._children.splice(idx, 1);
		}
		this._parent = parent;
		if (parent) parent._children.push(this);
	}

	children(): readonly QObject[] {
		return this._children;
	}

	deleteLater(): void {
		this.dispose();
	}

	dispose(): void {
		for (const child of [...this._children]) child.dispose();
		this.setParent(null);
		this.destroyed.emit(this);
	}
}

export class QAction extends QObject {
	private _text: string;
	private _iconSvg = '';
	private _enabled = true;
	private _checkable = false;
	private _checked = false;
	private _toolTip = '';
	private _shortcut = '';
	readonly triggered = new QSignal<[boolean]>();
	readonly toggled = new QSignal<[boolean]>();
	readonly changed = new QSignal<[]>();

	constructor(text = '', iconSvg = '', parent: QObject | null = null) {
		super(parent);
		this._text = text;
		this._iconSvg = iconSvg;
	}

	text(): string { return this._text; }
	setText(text: string): void { this._text = text; this.changed.emit(); }

	iconSvg(): string { return this._iconSvg; }
	setIconSvg(svg: string): void { this._iconSvg = svg; this.changed.emit(); }

	isEnabled(): boolean { return this._enabled; }
	setEnabled(enabled: boolean): void {
		if (this._enabled === enabled) return;
		this._enabled = enabled;
		this.changed.emit();
	}

	isCheckable(): boolean { return this._checkable; }
	setCheckable(checkable: boolean): void { this._checkable = checkable; this.changed.emit(); }

	isChecked(): boolean { return this._checked; }
	setChecked(checked: boolean): void {
		if (this._checked === checked) return;
		this._checked = checked;
		this.toggled.emit(checked);
		this.changed.emit();
	}

	toolTip(): string { return this._toolTip; }
	setToolTip(tip: string): void { this._toolTip = tip; this.changed.emit(); }

	shortcut(): string { return this._shortcut; }
	setShortcut(sc: string): void { this._shortcut = sc; this.changed.emit(); }

	trigger(): void {
		if (!this._enabled) return;
		if (this._checkable) {
			this._checked = !this._checked;
			this.toggled.emit(this._checked);
			this.changed.emit();
		}
		this.triggered.emit(this._checked);
	}
}
