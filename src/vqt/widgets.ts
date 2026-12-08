// vqt/widgets.ts: Native DOM Qt6 widget hierarchy for vibeBox and Python PyQt6/PySide6.
import { QAction, QObject, QSignal, Qt, type QtOrientation, type QtToolButtonStyle } from './core';
import vqtCss from './vqt.css?raw';

let vqtStyleInjected = false;
export function ensureVqtStyles(doc: Document = document): void {
	if (vqtStyleInjected && doc.getElementById('vqt-styles')) return;
	if (!doc.getElementById('vqt-styles')) {
		const style = doc.createElement('style');
		style.id = 'vqt-styles';
		style.textContent = vqtCss;
		doc.head.appendChild(style);
	}
	vqtStyleInjected = true;
}

export class QWidget extends QObject {
	readonly element: HTMLElement;
	private _layout: QLayout | null = null;

	constructor(tag: keyof HTMLElementTagNameMap = 'div', parent: QWidget | null = null) {
		super(parent);
		ensureVqtStyles();
		this.element = document.createElement(tag);
		this.element.classList.add('vqt-widget');
	}

	override setObjectName(name: string): void {
		super.setObjectName(name);
		this.element.dataset.qname = name;
	}

	setVisible(visible: boolean): void { this.element.hidden = !visible; }
	show(): void { this.setVisible(true); }
	hide(): void { this.setVisible(false); }
	isVisible(): boolean { return !this.element.hidden; }

	setEnabled(enabled: boolean): void {
		if ('disabled' in this.element) {
			(this.element as HTMLButtonElement | HTMLInputElement).disabled = !enabled;
		}
		this.element.classList.toggle('vqt-disabled', !enabled);
	}

	setToolTip(tip: string): void { this.element.title = tip; }
	setStyleSheet(css: string): void { this.element.style.cssText += ';' + css; }
	setFixedWidth(px: number): void { this.element.style.width = `${px}px`; this.element.style.flexShrink = '0'; }
	setFixedHeight(px: number): void { this.element.style.height = `${px}px`; this.element.style.flexShrink = '0'; }
	setMinimumWidth(px: number): void { this.element.style.minWidth = `${px}px`; }
	setMinimumHeight(px: number): void { this.element.style.minHeight = `${px}px`; }

	layout(): QLayout | null { return this._layout; }
	setLayout(layout: QLayout): void {
		this._layout = layout;
		layout.attachTo(this.element);
	}
}

export abstract class QLayout extends QObject {
	protected container: HTMLElement | null = null;
	protected spacing = 6;
	protected margins: [number, number, number, number] = [0, 0, 0, 0];

	setSpacing(px: number): void {
		this.spacing = px;
		if (this.container) this.container.style.gap = `${px}px`;
	}

	setContentsMargins(left: number, top: number, right: number, bottom: number): void {
		this.margins = [left, top, right, bottom];
		if (this.container) this.container.style.padding = `${top}px ${right}px ${bottom}px ${left}px`;
	}

	abstract attachTo(el: HTMLElement): void;
}

export class QBoxLayout extends QLayout {
	private readonly items: Array<{ el: HTMLElement; stretch: number }> = [];
	constructor(private readonly dir: 'row' | 'column') { super(); }

	addWidget(widget: QWidget, stretch = 0): void {
		if (stretch > 0) widget.element.style.flex = `${stretch} 1 0%`;
		this.items.push({ el: widget.element, stretch });
		this.container?.appendChild(widget.element);
	}

	addElement(el: HTMLElement, stretch = 0): void {
		if (stretch > 0) el.style.flex = `${stretch} 1 0%`;
		this.items.push({ el, stretch });
		this.container?.appendChild(el);
	}

	addLayout(layout: QLayout, stretch = 0): void {
		const wrapper = document.createElement('div');
		wrapper.className = 'vqt-widget';
		if (stretch > 0) wrapper.style.flex = `${stretch} 1 0%`;
		layout.attachTo(wrapper);
		this.items.push({ el: wrapper, stretch });
		this.container?.appendChild(wrapper);
	}

	addStretch(stretch = 1): void {
		const spacer = document.createElement('div');
		spacer.style.flex = `${stretch} 1 0%`;
		this.items.push({ el: spacer, stretch });
		this.container?.appendChild(spacer);
	}

	attachTo(el: HTMLElement): void {
		this.container = el;
		el.style.display = 'flex';
		el.style.flexDirection = this.dir;
		el.style.gap = `${this.spacing}px`;
		const [l, t, r, b] = this.margins;
		if (l || t || r || b) el.style.padding = `${t}px ${r}px ${b}px ${l}px`;
		for (const item of this.items) el.appendChild(item.el);
	}
}

export class QVBoxLayout extends QBoxLayout {
	constructor() { super('column'); }
}

export class QHBoxLayout extends QBoxLayout {
	constructor() { super('row'); }
}

export class QFormLayout extends QLayout {
	private readonly rows: Array<[HTMLElement, HTMLElement]> = [];

	addRow(labelText: string | QWidget, field: QWidget | HTMLElement): void {
		const left = typeof labelText === 'string'
			? Object.assign(document.createElement('label'), { textContent: labelText })
			: labelText.element;
		const right = field instanceof QWidget ? field.element : field;
		this.rows.push([left, right]);
		if (this.container) {
			this.container.appendChild(left);
			this.container.appendChild(right);
		}
	}

	attachTo(el: HTMLElement): void {
		this.container = el;
		el.classList.add('vqt-form-grid');
		const [l, t, r, b] = this.margins;
		if (l || t || r || b) el.style.padding = `${t}px ${r}px ${b}px ${l}px`;
		for (const [left, right] of this.rows) {
			el.appendChild(left);
			el.appendChild(right);
		}
	}
}

export class QLabel extends QWidget {
	constructor(text = '', parent: QWidget | null = null) {
		super('span', parent);
		this.element.textContent = text;
	}
	text(): string { return this.element.textContent ?? ''; }
	setText(text: string): void { this.element.textContent = text; }
	setHtml(html: string): void { this.element.innerHTML = html; }
	setWordWrap(wrap: boolean): void { this.element.style.whiteSpace = wrap ? 'normal' : 'nowrap'; }
}

export class QPushButton extends QWidget {
	readonly clicked = new QSignal<[]>();
	constructor(text = '', parent: QWidget | null = null) {
		super('button', parent);
		(this.element as HTMLButtonElement).type = 'button';
		this.element.classList.add('vqt-pushbutton');
		this.element.textContent = text;
		this.element.addEventListener('click', () => this.clicked.emit());
	}
	setText(text: string): void { this.element.textContent = text; }
	setDefault(isDefault: boolean): void { this.element.classList.toggle('vqt-default', isDefault); }
}

export class QToolButton extends QWidget {
	readonly clicked = new QSignal<[]>();
	private readonly iconWrap: HTMLSpanElement;
	private readonly labelSpan: HTMLSpanElement;

	constructor(action?: QAction, style: QtToolButtonStyle = Qt.ToolButtonTextUnderIcon) {
		super('button');
		(this.element as HTMLButtonElement).type = 'button';
		this.element.classList.add('vqt-toolbutton');
		if (style === Qt.ToolButtonTextBesideIcon) this.element.classList.add('vqt-tb-beside');
		if (style === Qt.ToolButtonIconOnly) this.element.classList.add('vqt-tb-icon-only');
		this.iconWrap = document.createElement('span');
		this.iconWrap.style.display = 'inline-flex';
		this.labelSpan = document.createElement('span');
		this.element.append(this.iconWrap);
		if (style !== Qt.ToolButtonIconOnly) this.element.append(this.labelSpan);
		if (action) this.bindAction(action);
		this.element.addEventListener('click', () => {
			if (action) action.trigger();
			this.clicked.emit();
		});
	}

	private bindAction(action: QAction): void {
		const sync = (): void => {
			this.iconWrap.innerHTML = action.iconSvg();
			this.labelSpan.textContent = action.text();
			(this.element as HTMLButtonElement).disabled = !action.isEnabled();
			this.element.classList.toggle('vqt-checked', action.isChecked());
			this.element.title = action.toolTip() || action.text();
		};
		sync();
		action.changed.connect(sync);
	}
}

export class QToolBar extends QWidget {
	private style: QtToolButtonStyle = Qt.ToolButtonTextUnderIcon;
	constructor(parent: QWidget | null = null) {
		super('div', parent);
		this.element.classList.add('vqt-toolbar');
	}
	setToolButtonStyle(style: QtToolButtonStyle): void { this.style = style; }
	clear(): void { this.element.replaceChildren(); }
	addAction(action: QAction): QToolButton {
		const btn = new QToolButton(action, this.style);
		this.element.appendChild(btn.element);
		return btn;
	}
	addWidget(widget: QWidget | HTMLElement): void {
		this.element.appendChild(widget instanceof QWidget ? widget.element : widget);
	}
	addSeparator(): void {
		const sep = document.createElement('div');
		sep.className = 'vqt-toolbar-sep';
		this.element.appendChild(sep);
	}
}

export class QStatusBar extends QWidget {
	private readonly msgEl: HTMLSpanElement;
	private readonly rightEl: HTMLDivElement;

	constructor(parent: QWidget | null = null) {
		super('div', parent);
		this.element.classList.add('vqt-statusbar');
		this.msgEl = document.createElement('span');
		this.msgEl.className = 'vqt-statusbar-msg';
		this.rightEl = document.createElement('div');
		this.rightEl.className = 'vqt-statusbar-right';
		this.element.append(this.msgEl, this.rightEl);
	}

	showMessage(text: string): void { this.msgEl.textContent = text; }
	addPermanentWidget(widget: QWidget | HTMLElement): void {
		this.rightEl.appendChild(widget instanceof QWidget ? widget.element : widget);
	}
}

export class QMainWindow extends QWidget {
	private menuBarEl: HTMLElement | null = null;
	private toolBarEl: HTMLElement | null = null;
	private readonly centralHost: HTMLDivElement;
	private statusBarWidget: QStatusBar | null = null;

	constructor() {
		super('div');
		this.element.classList.add('vqt-mainwindow');
		this.centralHost = document.createElement('div');
		this.centralHost.className = 'vqt-mainwindow-central';
		this.element.appendChild(this.centralHost);
	}

	setMenuBar(el: HTMLElement): void {
		this.menuBarEl?.remove();
		this.menuBarEl = el;
		this.element.prepend(el);
	}

	setToolBar(bar: QToolBar): void {
		this.toolBarEl?.remove();
		this.toolBarEl = bar.element;
		if (this.menuBarEl) this.menuBarEl.after(bar.element);
		else this.element.prepend(bar.element);
	}

	setCentralWidget(widget: QWidget | HTMLElement): void {
		this.centralHost.replaceChildren(widget instanceof QWidget ? widget.element : widget);
	}

	setStatusBar(bar: QStatusBar): void {
		this.statusBarWidget?.element.remove();
		this.statusBarWidget = bar;
		this.element.appendChild(bar.element);
	}
}

export class QSplitter extends QWidget {
	private readonly panes: HTMLElement[] = [];
	constructor(private readonly orientation: QtOrientation = Qt.Horizontal) {
		super('div');
		this.element.classList.add('vqt-splitter');
		if (orientation === Qt.Vertical) this.element.classList.add('vqt-vertical');
	}

	addWidget(widget: QWidget | HTMLElement, initialSizePx?: number): void {
		const el = widget instanceof QWidget ? widget.element : widget;
		if (this.panes.length > 0) {
			const prev = this.panes[this.panes.length - 1];
			const handle = document.createElement('div');
			handle.className = 'vqt-splitter-handle';
			handle.addEventListener('pointerdown', (e) => {
				e.preventDefault();
				const horiz = this.orientation === Qt.Horizontal;
				const startPos = horiz ? e.clientX : e.clientY;
				const startSize = horiz ? prev.getBoundingClientRect().width : prev.getBoundingClientRect().height;
				const onMove = (ev: PointerEvent) => {
					const delta = (horiz ? ev.clientX : ev.clientY) - startPos;
					const next = Math.max(140, startSize + delta);
					if (horiz) prev.style.flex = `0 0 ${next}px`;
					else prev.style.flex = `0 0 ${next}px`;
				};
				const onUp = () => {
					window.removeEventListener('pointermove', onMove);
					window.removeEventListener('pointerup', onUp);
				};
				window.addEventListener('pointermove', onMove);
				window.addEventListener('pointerup', onUp);
			});
			this.element.appendChild(handle);
		}
		if (initialSizePx !== undefined) {
			el.style.flex = `0 0 ${initialSizePx}px`;
		} else {
			el.style.flex = '1 1 0%';
		}
		el.style.minWidth = '0';
		el.style.minHeight = '0';
		this.panes.push(el);
		this.element.appendChild(el);
	}
}

export class QTabWidget extends QWidget {
	private readonly tabBar: HTMLDivElement;
	private readonly pageHost: HTMLDivElement;
	private readonly tabs: Array<{ btn: HTMLButtonElement; page: HTMLElement }> = [];
	private _currentIndex = -1;
	readonly currentChanged = new QSignal<[number]>();

	constructor() {
		super('div');
		this.element.classList.add('vqt-tabwidget');
		this.tabBar = document.createElement('div');
		this.tabBar.className = 'vqt-tabbar';
		this.pageHost = document.createElement('div');
		this.pageHost.className = 'vqt-tab-pages';
		this.element.append(this.tabBar, this.pageHost);
	}

	addTab(widget: QWidget | HTMLElement, label: string): number {
		const idx = this.tabs.length;
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'vqt-tab';
		btn.textContent = label;
		const page = widget instanceof QWidget ? widget.element : widget;
		page.hidden = true;
		btn.addEventListener('click', () => this.setCurrentIndex(idx));
		this.tabBar.appendChild(btn);
		this.pageHost.appendChild(page);
		this.tabs.push({ btn, page });
		if (this._currentIndex === -1) this.setCurrentIndex(0);
		return idx;
	}

	currentIndex(): number { return this._currentIndex; }
	setCurrentIndex(index: number): void {
		if (index < 0 || index >= this.tabs.length || index === this._currentIndex) return;
		this._currentIndex = index;
		this.tabs.forEach((t, i) => {
			const active = i === index;
			t.btn.classList.toggle('vqt-active', active);
			t.page.hidden = !active;
		});
		this.currentChanged.emit(index);
	}
}

export class QStackedWidget extends QWidget {
	private readonly pages: HTMLElement[] = [];
	private _currentIndex = -1;
	constructor() {
		super('div');
		this.element.style.display = 'flex';
		this.element.style.flexDirection = 'column';
		this.element.style.flex = '1 1 auto';
		this.element.style.minHeight = '0';
		this.element.style.minWidth = '0';
	}
	addWidget(widget: QWidget | HTMLElement): number {
		const el = widget instanceof QWidget ? widget.element : widget;
		el.hidden = true;
		el.style.flex = '1 1 auto';
		el.style.minHeight = '0';
		this.pages.push(el);
		this.element.appendChild(el);
		if (this._currentIndex === -1) this.setCurrentIndex(0);
		return this.pages.length - 1;
	}
	setCurrentIndex(index: number): void {
		if (index < 0 || index >= this.pages.length) return;
		this._currentIndex = index;
		this.pages.forEach((p, i) => {
			p.hidden = i !== index;
		});
	}
	currentIndex(): number { return this._currentIndex; }
}

export class QGroupBox extends QWidget {
	private readonly legend: HTMLLegendElement;
	private readonly body: HTMLDivElement;
	constructor(title = '') {
		super('fieldset');
		this.element.classList.add('vqt-groupbox');
		this.legend = document.createElement('legend');
		this.legend.textContent = title;
		this.body = document.createElement('div');
		this.element.append(this.legend, this.body);
	}
	setTitle(title: string): void { this.legend.textContent = title; }
	override setLayout(layout: QLayout): void { layout.attachTo(this.body); }
	contentElement(): HTMLDivElement { return this.body; }
}

export class QCheckBox extends QWidget {
	readonly input: HTMLInputElement;
	private readonly labelSpan: HTMLSpanElement;
	readonly toggled = new QSignal<[boolean]>();
	constructor(text = '', checked = false) {
		super('label');
		this.element.classList.add('vqt-checkbox');
		this.input = document.createElement('input');
		this.input.type = 'checkbox';
		this.input.checked = checked;
		this.input.addEventListener('change', () => this.toggled.emit(this.input.checked));
		this.labelSpan = document.createElement('span');
		this.labelSpan.textContent = text;
		this.element.append(this.input, this.labelSpan);
	}
	isChecked(): boolean { return this.input.checked; }
	setChecked(checked: boolean): void { this.input.checked = checked; }
	setText(text: string): void { this.labelSpan.textContent = text; }
	override setEnabled(enabled: boolean): void { this.input.disabled = !enabled; super.setEnabled(enabled); }
}

export class QLineEdit extends QWidget {
	readonly textChanged = new QSignal<[string]>();
	constructor(text = '') {
		super('input');
		const input = this.element as HTMLInputElement;
		input.type = 'text';
		input.classList.add('vqt-lineedit');
		input.value = text;
		input.addEventListener('input', () => this.textChanged.emit(input.value));
	}
	text(): string { return (this.element as HTMLInputElement).value; }
	setText(text: string): void { (this.element as HTMLInputElement).value = text; }
	setPlaceholderText(text: string): void { (this.element as HTMLInputElement).placeholder = text; }
}

export class QTextEdit extends QWidget {
	readonly textChanged = new QSignal<[string]>();
	constructor(text = '') {
		super('textarea');
		const ta = this.element as HTMLTextAreaElement;
		ta.classList.add('vqt-textedit');
		ta.value = text;
		ta.addEventListener('input', () => this.textChanged.emit(ta.value));
	}
	toPlainText(): string { return (this.element as HTMLTextAreaElement).value; }
	setPlainText(text: string): void { (this.element as HTMLTextAreaElement).value = text; }
}

export class QSpinBox extends QWidget {
	readonly valueChanged = new QSignal<[number]>();
	constructor(min = 0, max = 100, value = 0) {
		super('input');
		const input = this.element as HTMLInputElement;
		input.type = 'number';
		input.classList.add('vqt-spinbox');
		input.min = String(min);
		input.max = String(max);
		input.value = String(value);
		input.addEventListener('change', () => this.valueChanged.emit(Number(input.value)));
	}
	value(): number { return Number((this.element as HTMLInputElement).value); }
	setValue(v: number): void { (this.element as HTMLInputElement).value = String(v); }
	setRange(min: number, max: number): void {
		const input = this.element as HTMLInputElement;
		input.min = String(min);
		input.max = String(max);
	}
}

export class QComboBox extends QWidget {
	readonly currentIndexChanged = new QSignal<[number]>();
	readonly currentDataChanged = new QSignal<[string]>();
	constructor() {
		super('select');
		const sel = this.element as HTMLSelectElement;
		sel.classList.add('vqt-combobox');
		sel.addEventListener('change', () => {
			this.currentIndexChanged.emit(sel.selectedIndex);
			this.currentDataChanged.emit(sel.value);
		});
	}
	clear(): void { (this.element as HTMLSelectElement).replaceChildren(); }
	addItem(text: string, data?: string): void {
		const opt = document.createElement('option');
		opt.textContent = text;
		opt.value = data ?? text;
		(this.element as HTMLSelectElement).appendChild(opt);
	}
	currentData(): string { return (this.element as HTMLSelectElement).value; }
	setCurrentData(data: string): void { (this.element as HTMLSelectElement).value = data; }
	currentIndex(): number { return (this.element as HTMLSelectElement).selectedIndex; }
	setCurrentIndex(index: number): void { (this.element as HTMLSelectElement).selectedIndex = index; }
}

export class QProgressBar extends QWidget {
	private readonly fill: HTMLDivElement;
	private _min = 0;
	private _max = 100;
	constructor() {
		super('div');
		this.element.classList.add('vqt-progressbar');
		this.fill = document.createElement('div');
		this.fill.className = 'vqt-progressbar-fill';
		this.fill.style.width = '0%';
		this.element.appendChild(this.fill);
	}
	setRange(min: number, max: number): void { this._min = min; this._max = max; }
	setValue(value: number): void {
		const span = Math.max(1, this._max - this._min);
		const pct = Math.max(0, Math.min(100, ((value - this._min) / span) * 100));
		this.fill.style.width = `${pct}%`;
	}
}

export class QGridLayout extends QLayout {
	private readonly cells: Array<{ el: HTMLElement; row: number; col: number; rowSpan: number; colSpan: number }> = [];

	addWidget(widget: QWidget, row: number, col: number, rowSpan = 1, colSpan = 1): void {
		this.addElement(widget.element, row, col, rowSpan, colSpan);
	}

	addLayout(layout: QLayout, row: number, col: number, rowSpan = 1, colSpan = 1): void {
		const wrapper = document.createElement('div');
		wrapper.className = 'vqt-widget';
		layout.attachTo(wrapper);
		this.addElement(wrapper, row, col, rowSpan, colSpan);
	}

	addElement(el: HTMLElement, row: number, col: number, rowSpan = 1, colSpan = 1): void {
		el.style.gridRow = `${row + 1} / span ${Math.max(1, rowSpan)}`;
		el.style.gridColumn = `${col + 1} / span ${Math.max(1, colSpan)}`;
		this.cells.push({ el, row, col, rowSpan, colSpan });
		this.container?.appendChild(el);
	}

	attachTo(el: HTMLElement): void {
		this.container = el;
		el.style.display = 'grid';
		el.style.gap = `${this.spacing}px`;
		const [l, t, r, b] = this.margins;
		if (l || t || r || b) el.style.padding = `${t}px ${r}px ${b}px ${l}px`;
		for (const cell of this.cells) el.appendChild(cell.el);
	}
}

export class QSlider extends QWidget {
	readonly valueChanged = new QSignal<[number]>();
	private readonly input: HTMLInputElement;
	constructor(orientation: QtOrientation = Qt.Horizontal) {
		super('div');
		this.element.classList.add('vqt-slider-wrap');
		this.input = document.createElement('input');
		this.input.type = 'range';
		this.input.className = orientation === Qt.Vertical ? 'vqt-slider vqt-slider-vertical' : 'vqt-slider';
		this.input.min = '0';
		this.input.max = '99';
		this.input.value = '0';
		this.input.addEventListener('input', () => this.valueChanged.emit(Number(this.input.value)));
		this.element.appendChild(this.input);
	}
	value(): number { return Number(this.input.value); }
	setValue(v: number): void { this.input.value = String(v); }
	setMinimum(v: number): void { this.input.min = String(v); }
	setMaximum(v: number): void { this.input.max = String(v); }
	setRange(min: number, max: number): void { this.input.min = String(min); this.input.max = String(max); }
	setSingleStep(step: number): void { this.input.step = String(step); }
}

export class QRadioButton extends QWidget {
	readonly toggled = new QSignal<[boolean]>();
	readonly clicked = new QSignal<[boolean]>();
	private readonly input: HTMLInputElement;
	private readonly span: HTMLSpanElement;
	constructor(text = '', group = 'vqt-radio') {
		super('label');
		this.element.classList.add('vqt-checkbox', 'vqt-radiobutton');
		this.input = document.createElement('input');
		this.input.type = 'radio';
		this.input.name = group;
		this.span = document.createElement('span');
		this.span.textContent = text;
		this.element.append(this.input, this.span);
		this.input.addEventListener('change', () => {
			this.toggled.emit(this.input.checked);
			this.clicked.emit(this.input.checked);
		});
	}
	isChecked(): boolean { return this.input.checked; }
	setChecked(checked: boolean): void { this.input.checked = checked; }
	setText(text: string): void { this.span.textContent = text; }
	setGroup(group: string): void { this.input.name = group; }
}

export class QListWidget extends QWidget {
	readonly currentRowChanged = new QSignal<[number]>();
	readonly itemClicked = new QSignal<[string, number]>();
	private readonly rows: Array<{ el: HTMLDivElement; text: string }> = [];
	private selectedRow = -1;
	constructor() {
		super('div');
		this.element.classList.add('vqt-listwidget');
	}
	clear(): void {
		this.rows.length = 0;
		this.selectedRow = -1;
		this.element.replaceChildren();
	}
	addItem(text: string): void {
		const idx = this.rows.length;
		const row = document.createElement('div');
		row.className = 'vqt-list-item';
		row.textContent = text;
		row.addEventListener('click', () => {
			this.setCurrentRow(idx);
			this.itemClicked.emit(text, idx);
		});
		this.rows.push({ el: row, text });
		this.element.appendChild(row);
	}
	count(): number { return this.rows.length; }
	currentRow(): number { return this.selectedRow; }
	setCurrentRow(row: number): void {
		if (row < -1 || row >= this.rows.length) return;
		this.selectedRow = row;
		this.rows.forEach((item, i) => item.el.classList.toggle('vqt-selected', i === row));
		this.currentRowChanged.emit(row);
	}
	itemText(row: number): string { return this.rows[row]?.text ?? ''; }
}

export class QFrame extends QWidget {
	constructor() {
		super('div');
		this.element.classList.add('vqt-frame');
	}
	setFrameShape(shape: number): void {
		this.element.classList.remove('vqt-frame-hline', 'vqt-frame-vline', 'vqt-frame-box');
		if (shape === 4) this.element.classList.add('vqt-frame-hline');
		else if (shape === 5) this.element.classList.add('vqt-frame-vline');
		else if (shape > 0) this.element.classList.add('vqt-frame-box');
	}
}

type QMenuEntry =
	| { kind: 'separator' }
	| { kind: 'action'; action: QAction }
	| { kind: 'submenu'; menu: QMenu };

export class QMenu extends QWidget {
	private _title: string;
	private _iconHtml: string;
	private readonly entries: QMenuEntry[] = [];
	private popupEl: HTMLDivElement | null = null;
	private openSubmenu: QMenu | null = null;
	private parentMenu: QMenu | null = null;
	private dismissHandler: ((ev: PointerEvent) => void) | null = null;
	private keyHandler: ((ev: KeyboardEvent) => void) | null = null;
	readonly aboutToHide = new QSignal<[]>();

	constructor(title = '', iconHtml = '', parent: QWidget | null = null) {
		super('div', parent);
		this._title = title;
		this._iconHtml = iconHtml;
		this.element.classList.add('vqt-menu');
	}

	title(): string { return this._title; }
	setTitle(title: string): void { this._title = title; }

	iconHtml(): string { return this._iconHtml; }
	setIconHtml(html: string): void { this._iconHtml = html; }

	clear(): void {
		this.entries.length = 0;
	}

	addAction(action: QAction): QAction;
	addAction(text: string, onTriggered?: () => void, iconHtml?: string): QAction;
	addAction(actionOrText: QAction | string, onTriggered?: () => void, iconHtml = ''): QAction {
		const action = typeof actionOrText === 'string' ? new QAction(actionOrText, iconHtml) : actionOrText;
		if (onTriggered) action.triggered.connect(onTriggered);
		this.entries.push({ kind: 'action', action });
		return action;
	}

	addMenu(menuOrLabel: QMenu | string, iconHtml = ''): QMenu {
		const sub = typeof menuOrLabel === 'string' ? new QMenu(menuOrLabel, iconHtml) : menuOrLabel;
		sub.parentMenu = this;
		this.entries.push({ kind: 'submenu', menu: sub });
		return sub;
	}

	addSeparator(): void {
		this.entries.push({ kind: 'separator' });
	}

	isPopupOpen(): boolean {
		return this.popupEl !== null;
	}

	private closeAllRoots(): void {
		let root: QMenu = this;
		while (root.parentMenu) root = root.parentMenu;
		root.hideMenu();
	}

	hideMenu(): void {
		if (this.openSubmenu) {
			this.openSubmenu.hideMenu();
			this.openSubmenu = null;
		}
		if (this.popupEl) {
			this.popupEl.remove();
			this.popupEl = null;
			this.aboutToHide.emit();
		}
		if (this.dismissHandler) {
			document.removeEventListener('pointerdown', this.dismissHandler, true);
			this.dismissHandler = null;
		}
		if (this.keyHandler) {
			window.removeEventListener('keydown', this.keyHandler, true);
			this.keyHandler = null;
		}
	}

	private containsNode(node: Node | null): boolean {
		if (!node) return false;
		if (this.popupEl?.contains(node)) return true;
		return this.openSubmenu ? this.openSubmenu.containsNode(node) : false;
	}

	popup(x: number, y: number, isSubmenu = false, anchorRect?: DOMRect): void {
		this.hideMenu();
		const el = document.createElement('div');
		el.className = 'vqt-menu';
		el.setAttribute('role', 'menu');

		const hasIconOrCheck = this.entries.some(
			(e) =>
				(e.kind === 'action' && (Boolean(e.action.iconSvg()) || e.action.isCheckable())) ||
				(e.kind === 'submenu' && Boolean(e.menu.iconHtml()))
		);

		for (const entry of this.entries) {
			if (entry.kind === 'separator') {
				const sep = document.createElement('div');
				sep.className = 'vqt-menu-sep';
				sep.setAttribute('role', 'separator');
				el.appendChild(sep);
				continue;
			}

			const row = document.createElement('button');
			row.type = 'button';
			row.className = 'vqt-menu-item';
			row.setAttribute('role', 'menuitem');

			if (entry.kind === 'action') {
				const act = entry.action;
				row.disabled = !act.isEnabled();
				if (hasIconOrCheck) {
					const iconSlot = document.createElement('span');
					iconSlot.className = 'vqt-menu-icon';
					if (act.isCheckable()) {
						iconSlot.classList.add('vqt-menu-check');
						if (act.isChecked()) iconSlot.textContent = '\u2713';
					} else if (act.iconSvg()) {
						iconSlot.innerHTML = act.iconSvg();
					}
					row.appendChild(iconSlot);
				}

				const lbl = document.createElement('span');
				lbl.className = 'vqt-menu-label';
				lbl.textContent = act.text();
				row.appendChild(lbl);

				if (act.shortcut()) {
					const accel = document.createElement('span');
					accel.className = 'vqt-menu-accel';
					accel.textContent = act.shortcut();
					row.appendChild(accel);
				}

				row.addEventListener('pointerenter', () => {
					if (this.openSubmenu) {
						this.openSubmenu.hideMenu();
						this.openSubmenu = null;
					}
				});

				row.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (!act.isEnabled()) return;
					this.closeAllRoots();
					act.trigger();
				});
			} else {
				const sub = entry.menu;
				row.classList.add('vqt-menu-has-sub');
				row.setAttribute('aria-haspopup', 'menu');

				if (hasIconOrCheck) {
					const iconSlot = document.createElement('span');
					iconSlot.className = 'vqt-menu-icon';
					if (sub.iconHtml()) iconSlot.innerHTML = sub.iconHtml();
					row.appendChild(iconSlot);
				}

				const lbl = document.createElement('span');
				lbl.className = 'vqt-menu-label';
				lbl.textContent = sub.title();
				row.appendChild(lbl);

				const arrow = document.createElement('span');
				arrow.className = 'vqt-menu-arrow';
				arrow.textContent = '\u25B8';
				row.appendChild(arrow);

				const openThisSubmenu = (): void => {
					if (this.openSubmenu === sub && sub.isPopupOpen()) return;
					if (this.openSubmenu) {
						this.openSubmenu.hideMenu();
						this.openSubmenu = null;
					}
					this.openSubmenu = sub;
					const rect = row.getBoundingClientRect();
					sub.popup(rect.right - 2, rect.top - 3, true, rect);
				};

				row.addEventListener('pointerenter', openThisSubmenu);
				row.addEventListener('click', (ev) => {
					ev.stopPropagation();
					openThisSubmenu();
				});
			}

			el.appendChild(row);
		}

		document.body.appendChild(el);
		const rect = el.getBoundingClientRect();
		let left = x;
		if (isSubmenu && anchorRect && left + rect.width > window.innerWidth - 4) {
			left = Math.max(4, anchorRect.left - rect.width + 2);
		} else {
			left = Math.max(4, Math.min(left, window.innerWidth - rect.width - 4));
		}
		const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 4));
		el.style.left = `${Math.round(left)}px`;
		el.style.top = `${Math.round(top)}px`;
		this.popupEl = el;

		if (!isSubmenu) {
			this.dismissHandler = (ev: PointerEvent) => {
				if (!this.containsNode(ev.target as Node | null)) {
					this.hideMenu();
				}
			};
			this.keyHandler = (ev: KeyboardEvent) => {
				if (ev.key === 'Escape') {
					ev.preventDefault();
					ev.stopPropagation();
					this.hideMenu();
				}
			};
			document.addEventListener('pointerdown', this.dismissHandler, true);
			window.addEventListener('keydown', this.keyHandler, true);
		}
	}
}
