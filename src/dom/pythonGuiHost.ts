// Main-thread GUI host for Python PyQt6/PySide6 (backed by src/vqt/) and
// gi.repository.Gtk (backed by src/vgtk/). The Pyodide worker sends synchronous
// RPCs over SharedArrayBuffer so Python GUI scripts open real vibeOS windows
// and receive live DOM widget signals without freezing the page.
import type { DesktopAPI, DesktopWindow } from './types';
import {
	Qt,
	QAction,
	QBoxLayout,
	QCheckBox,
	QComboBox,
	QFormLayout,
	QFrame,
	QGridLayout,
	QGroupBox,
	QHBoxLayout,
	QLabel,
	QLayout,
	QLineEdit,
	QListWidget,
	QMainWindow,
	QProgressBar,
	QPushButton,
	QRadioButton,
	QSlider,
	QSpinBox,
	QSplitter,
	QStackedWidget,
	QStatusBar,
	QTabWidget,
	QTextEdit,
	QToolBar,
	QToolButton,
	QVBoxLayout,
	QWidget,
	ensureVqtStyles,
} from '../vqt';
import {
	GtkAdjustment,
	GtkBox,
	GtkButton,
	GtkCalendar,
	GtkCheckButton,
	GtkColorButton,
	GtkComboBoxText,
	GtkContainer,
	GtkDialog,
	GtkEntry,
	GtkExpander,
	GtkFrame,
	GtkGrid,
	GtkHeaderBar,
	GtkInfoBar,
	GtkLabel,
	GtkListBox,
	GtkListBoxRow,
	GtkMessageDialog,
	GtkNotebook,
	GtkPaned,
	GtkProgressBar,
	GtkRadioButton,
	GtkRevealer,
	GtkScale,
	GtkScrolledWindow,
	GtkSearchEntry,
	GtkSeparator,
	GtkSpinButton,
	GtkStack,
	GtkStatusbar,
	GtkSwitch,
	GtkTextView,
	GtkToggleButton,
	GtkWidget,
	GtkWindow,
} from '../vgtk';

export interface PythonGuiEvent {
	target: number;
	signal: string;
	args: unknown[];
}

export interface PythonGuiRequest {
	op: string;
	id?: number;
	kind?: string;
	method?: string;
	args?: unknown[];
	props?: Record<string, unknown>;
	timeoutMs?: number;
}

interface QtWindowRecord {
	win: DesktopWindow | null;
	root: QWidget;
	title: string;
	width: number;
	height: number;
	shown: boolean;
}

interface GtkWindowRecord {
	win: DesktopWindow | null;
	widget: GtkWindow;
	title: string;
	width: number;
	height: number;
	shown: boolean;
}

let desktopHost: DesktopAPI | null = null;

export function setPythonGuiHost(api: DesktopAPI): void {
	desktopHost = api;
}

class PythonGuiSession {
	private readonly qtObjects = new Map<number, QWidget | QLayout | QAction>();
	private readonly qtWindows = new Map<number, QtWindowRecord>();
	private readonly gtkObjects = new Map<number, GtkWidget | GtkAdjustment>();
	private readonly gtkWindows = new Map<number, GtkWindowRecord>();
	private readonly events: PythonGuiEvent[] = [];
	private waiter: ((batch: PythonGuiEvent[]) => void) | null = null;
	private waiterTimer: ReturnType<typeof setTimeout> | null = null;
	private disposed = false;

	pushEvent(target: number, signal: string, args: unknown[] = []): void {
		if (this.disposed) return;
		this.events.push({ target, signal, args });
		if (this.waiter) {
			const resolve = this.waiter;
			this.waiter = null;
			if (this.waiterTimer !== null) {
				clearTimeout(this.waiterTimer);
				this.waiterTimer = null;
			}
			resolve(this.events.splice(0));
		}
	}

	pollEvents(timeoutMs: number): Promise<PythonGuiEvent[]> {
		if (this.disposed) return Promise.resolve([{ target: 0, signal: '__exit__', args: [] }]);
		if (this.events.length > 0) return Promise.resolve(this.events.splice(0));
		const waitMs = Math.max(10, Math.min(150, Number(timeoutMs) || 50));
		return new Promise((resolve) => {
			this.waiter = resolve;
			this.waiterTimer = setTimeout(() => {
				if (this.waiter === resolve) {
					this.waiter = null;
					this.waiterTimer = null;
					resolve(this.events.splice(0));
				}
			}, waitMs);
		});
	}

	async handle(req: PythonGuiRequest): Promise<unknown> {
		if (this.disposed) return { closed: true };
		if (req.op === 'pollEvent') return this.pollEvents(req.timeoutMs ?? 50);
		if (req.op === 'quit') {
			this.closeAllWindows();
			return { ok: true };
		}
		if (req.op === 'qt.create') return this.qtCreate(Number(req.id), String(req.kind ?? 'QWidget'), req.props ?? {});
		if (req.op === 'qt.call') return this.qtCall(Number(req.id), String(req.method ?? ''), req.args ?? []);
		if (req.op === 'qt.messageBox') return this.qtMessageBox(req.props ?? {});
		if (req.op === 'gtk.create') return this.gtkCreate(Number(req.id), String(req.kind ?? 'Window'), req.props ?? {});
		if (req.op === 'gtk.call') return this.gtkCall(Number(req.id), String(req.method ?? ''), req.args ?? []);
		throw new Error('Unknown GUI op: ' + req.op);
	}

	private requireHost(): DesktopAPI {
		if (!desktopHost) throw new Error('Desktop GUI host is not ready');
		return desktopHost;
	}

	// ---- Qt6 (vQt) ----

	private qtCreate(id: number, kind: string, props: Record<string, unknown>): { ok: true } {
		ensureVqtStyles();
		const text = typeof props.text === 'string' ? props.text : '';
		let obj: QWidget | QLayout | QAction;
		switch (kind) {
			case 'QMainWindow': {
				const w = new QMainWindow();
				obj = w;
				this.qtWindows.set(id, { win: null, root: w, title: 'Python Qt App', width: 520, height: 380, shown: false });
				break;
			}
			case 'QDialog':
			case 'QWidget': {
				const w = new QWidget('div');
				w.element.classList.add('vqt-root');
				obj = w;
				break;
			}
			case 'QVBoxLayout':
				obj = new QVBoxLayout();
				break;
			case 'QHBoxLayout':
				obj = new QHBoxLayout();
				break;
			case 'QGridLayout':
				obj = new QGridLayout();
				break;
			case 'QFormLayout':
				obj = new QFormLayout();
				break;
			case 'QLabel':
				obj = new QLabel(text);
				break;
			case 'QPushButton': {
				const b = new QPushButton(text);
				b.clicked.connect(() => this.pushEvent(id, 'clicked', [false]));
				obj = b;
				break;
			}
			case 'QToolButton': {
				const b = new QToolButton(new QAction(text));
				b.clicked.connect(() => this.pushEvent(id, 'clicked', [false]));
				obj = b;
				break;
			}
			case 'QCheckBox': {
				const c = new QCheckBox(text, Boolean(props.checked));
				c.toggled.connect((checked) => {
					this.pushEvent(id, 'toggled', [checked]);
					this.pushEvent(id, 'stateChanged', [checked ? 2 : 0]);
				});
				obj = c;
				break;
			}
			case 'QRadioButton': {
				const r = new QRadioButton(text, typeof props.group === 'string' ? props.group : 'vqt-radio-default');
				r.toggled.connect((checked) => this.pushEvent(id, 'toggled', [checked]));
				r.clicked.connect((checked) => this.pushEvent(id, 'clicked', [checked]));
				obj = r;
				break;
			}
			case 'QLineEdit': {
				const e = new QLineEdit(text);
				e.textChanged.connect((val) => this.pushEvent(id, 'textChanged', [val]));
				e.element.addEventListener('keydown', (ev) => {
					if ((ev as KeyboardEvent).key === 'Enter') this.pushEvent(id, 'returnPressed', []);
				});
				obj = e;
				break;
			}
			case 'QTextEdit': {
				const e = new QTextEdit(text);
				e.textChanged.connect((val) => this.pushEvent(id, 'textChanged', [val]));
				obj = e;
				break;
			}
			case 'QSpinBox': {
				const s = new QSpinBox(
					typeof props.min === 'number' ? props.min : 0,
					typeof props.max === 'number' ? props.max : 99,
					typeof props.value === 'number' ? props.value : 0,
				);
				s.valueChanged.connect((val) => this.pushEvent(id, 'valueChanged', [val]));
				obj = s;
				break;
			}
			case 'QComboBox': {
				const cb = new QComboBox();
				cb.currentIndexChanged.connect((idx) => this.pushEvent(id, 'currentIndexChanged', [idx]));
				cb.currentDataChanged.connect((val) => this.pushEvent(id, 'currentTextChanged', [val]));
				obj = cb;
				break;
			}
			case 'QSlider': {
				const orient = props.orientation === Qt.Vertical ? Qt.Vertical : Qt.Horizontal;
				const s = new QSlider(orient);
				s.valueChanged.connect((val) => this.pushEvent(id, 'valueChanged', [val]));
				obj = s;
				break;
			}
			case 'QProgressBar':
				obj = new QProgressBar();
				break;
			case 'QListWidget': {
				const lw = new QListWidget();
				lw.currentRowChanged.connect((row) => this.pushEvent(id, 'currentRowChanged', [row]));
				lw.itemClicked.connect((label, row) => this.pushEvent(id, 'itemClicked', [label, row]));
				obj = lw;
				break;
			}
			case 'QTabWidget': {
				const tw = new QTabWidget();
				tw.currentChanged.connect((idx) => this.pushEvent(id, 'currentChanged', [idx]));
				obj = tw;
				break;
			}
			case 'QStackedWidget':
				obj = new QStackedWidget();
				break;
			case 'QGroupBox':
				obj = new QGroupBox(text);
				break;
			case 'QSplitter':
				obj = new QSplitter(props.orientation === Qt.Vertical ? Qt.Vertical : Qt.Horizontal);
				break;
			case 'QToolBar':
				obj = new QToolBar();
				break;
			case 'QStatusBar':
				obj = new QStatusBar();
				break;
			case 'QFrame':
				obj = new QFrame();
				break;
			case 'QAction': {
				const a = new QAction(text);
				a.triggered.connect(() => this.pushEvent(id, 'triggered', [false]));
				obj = a;
				break;
			}
			default: {
				const w = new QWidget('div');
				obj = w;
				break;
			}
		}
		this.qtObjects.set(id, obj);
		return { ok: true };
	}

	private ensureQtWindowRecord(id: number, widget: QWidget): QtWindowRecord {
		let rec = this.qtWindows.get(id);
		if (!rec) {
			rec = { win: null, root: widget, title: 'Python Qt App', width: 480, height: 340, shown: false };
			this.qtWindows.set(id, rec);
		}
		return rec;
	}

	private showQtWindow(id: number, widget: QWidget): void {
		const rec = this.ensureQtWindowRecord(id, widget);
		if (rec.win) {
			widget.show();
			rec.win.focus();
			return;
		}
		const host = this.requireHost();
		rec.shown = true;
		rec.root.element.classList.add('vqt-root');
		rec.root.element.style.width = '100%';
		rec.root.element.style.height = '100%';
		rec.root.element.style.boxSizing = 'border-box';
		if (!rec.root.element.style.padding && !(rec.root instanceof QMainWindow)) {
			rec.root.element.style.padding = '10px';
		}
		rec.win = host.openWindow({
			title: rec.title,
			appId: 'python-qt-' + id,
			width: rec.width,
			height: rec.height,
			position: 'center',
			render: (w) => {
				w.content.style.display = 'flex';
				w.content.style.flexDirection = 'column';
				w.content.style.overflow = 'auto';
				w.content.appendChild(rec.root.element);
				return () => {
					rec.win = null;
					rec.shown = false;
					this.pushEvent(id, 'closed', []);
					if (this.openWindowCount() === 0) {
						this.pushEvent(0, 'lastWindowClosed', []);
					}
				};
			},
		});
	}

	private qtCall(id: number, method: string, args: unknown[]): unknown {
		const obj = this.qtObjects.get(id);
		if (!obj) throw new Error(`Qt object ${id} not found`);

		if (obj instanceof QWidget) {
			switch (method) {
				case 'show':
					this.showQtWindow(id, obj);
					return null;
				case 'hide':
					obj.hide();
					return null;
				case 'close': {
					const rec = this.qtWindows.get(id);
					if (rec?.win) rec.win.close();
					else obj.hide();
					return true;
				}
				case 'setWindowTitle': {
					const title = String(args[0] ?? '');
					const rec = this.ensureQtWindowRecord(id, obj);
					rec.title = title;
					rec.win?.setTitle(title);
					return null;
				}
				case 'resize': {
					const w = Math.max(120, Number(args[0]) || 400);
					const h = Math.max(80, Number(args[1]) || 300);
					const rec = this.ensureQtWindowRecord(id, obj);
					rec.width = w;
					rec.height = h;
					return null;
				}
				case 'setFixedSize': {
					const w = Math.max(40, Number(args[0]) || 100);
					const h = Math.max(20, Number(args[1]) || 30);
					obj.element.style.width = `${w}px`;
					obj.element.style.height = `${h}px`;
					return null;
				}
				case 'setMinimumSize': {
					obj.element.style.minWidth = `${Number(args[0]) || 0}px`;
					obj.element.style.minHeight = `${Number(args[1]) || 0}px`;
					return null;
				}
				case 'setEnabled':
					obj.setEnabled(Boolean(args[0]));
					return null;
				case 'setVisible':
					obj.setVisible(Boolean(args[0]));
					return null;
				case 'setToolTip':
					obj.setToolTip(String(args[0] ?? ''));
					return null;
				case 'setStyleSheet': {
					const css = String(args[0] ?? '');
					// Apply inline declarations cleanly when given "prop: val; ..." style rules
					if (!css.includes('{')) {
						obj.element.style.cssText += ';' + css;
					}
					return null;
				}
				case 'setLayout': {
					const layout = this.qtObjects.get(Number(args[0]));
					if (layout instanceof QLayout) obj.setLayout(layout);
					return null;
				}
				case 'setText':
					if (obj instanceof QLabel || obj instanceof QPushButton || obj instanceof QCheckBox || obj instanceof QRadioButton || obj instanceof QLineEdit) {
						obj.setText(String(args[0] ?? ''));
					} else if (obj instanceof QToolButton) {
						obj.element.textContent = String(args[0] ?? '');
					}
					return null;
				case 'text':
					if (obj instanceof QLineEdit) return obj.text();
					if (obj instanceof QLabel || obj instanceof QPushButton) return obj.element.textContent ?? '';
					return '';
				case 'setPlaceholderText':
					if (obj instanceof QLineEdit) obj.setPlaceholderText(String(args[0] ?? ''));
					return null;
				case 'setEchoMode':
					if (obj instanceof QLineEdit) (obj.element as HTMLInputElement).type = Number(args[0]) === 2 ? 'password' : 'text';
					return null;
				case 'setReadOnly':
					if (obj instanceof QLineEdit) (obj.element as HTMLInputElement).readOnly = Boolean(args[0]);
					if (obj instanceof QTextEdit) (obj.element as HTMLTextAreaElement).readOnly = Boolean(args[0]);
					return null;
				case 'setPlainText':
					if (obj instanceof QTextEdit) obj.setPlainText(String(args[0] ?? ''));
					return null;
				case 'toPlainText':
					if (obj instanceof QTextEdit) return obj.toPlainText();
					return '';
				case 'setWordWrap':
					if (obj instanceof QLabel) obj.setWordWrap(Boolean(args[0]));
					return null;
				case 'setDefault':
					if (obj instanceof QPushButton) obj.setDefault(Boolean(args[0]));
					return null;
				case 'setChecked':
					if (obj instanceof QCheckBox || obj instanceof QRadioButton) obj.setChecked(Boolean(args[0]));
					return null;
				case 'isChecked':
					if (obj instanceof QCheckBox || obj instanceof QRadioButton) return obj.isChecked();
					return false;
				case 'setValue':
					if (obj instanceof QSpinBox || obj instanceof QSlider || obj instanceof QProgressBar) obj.setValue(Number(args[0]) || 0);
					return null;
				case 'value':
					if (obj instanceof QSpinBox || obj instanceof QSlider) return obj.value();
					return 0;
				case 'setRange':
					if (obj instanceof QSpinBox || obj instanceof QSlider || obj instanceof QProgressBar) {
						obj.setRange(Number(args[0]) || 0, Number(args[1]) || 100);
					}
					return null;
				case 'setMinimum':
					if (obj instanceof QSlider) obj.setMinimum(Number(args[0]) || 0);
					return null;
				case 'setMaximum':
					if (obj instanceof QSlider) obj.setMaximum(Number(args[0]) || 100);
					return null;
				case 'setSingleStep':
					if (obj instanceof QSlider) obj.setSingleStep(Number(args[0]) || 1);
					return null;
				case 'addItem':
					if (obj instanceof QComboBox) obj.addItem(String(args[0] ?? ''), args[1] != null ? String(args[1]) : undefined);
					else if (obj instanceof QListWidget) obj.addItem(String(args[0] ?? ''));
					return null;
				case 'addItems': {
					const items = Array.isArray(args[0]) ? args[0] : [];
					for (const item of items) {
						if (obj instanceof QComboBox) obj.addItem(String(item));
						else if (obj instanceof QListWidget) obj.addItem(String(item));
					}
					return null;
				}
				case 'clear':
					if (obj instanceof QComboBox || obj instanceof QListWidget) obj.clear();
					else if (obj instanceof QLineEdit) obj.setText('');
					else if (obj instanceof QTextEdit) obj.setPlainText('');
					return null;
				case 'currentText':
					if (obj instanceof QComboBox) return obj.currentData();
					if (obj instanceof QListWidget) return obj.itemText(obj.currentRow());
					return '';
				case 'currentIndex':
					if (obj instanceof QComboBox) return obj.currentIndex();
					if (obj instanceof QTabWidget) return obj.currentIndex();
					return -1;
				case 'setCurrentIndex':
					if (obj instanceof QComboBox) obj.setCurrentIndex(Number(args[0]) || 0);
					else if (obj instanceof QTabWidget) obj.setCurrentIndex(Number(args[0]) || 0);
					else if (obj instanceof QStackedWidget) obj.setCurrentIndex(Number(args[0]) || 0);
					return null;
				case 'currentRow':
					if (obj instanceof QListWidget) return obj.currentRow();
					return -1;
				case 'setCurrentRow':
					if (obj instanceof QListWidget) obj.setCurrentRow(Number(args[0]) || 0);
					return null;
				case 'count':
					if (obj instanceof QListWidget) return obj.count();
					return 0;
				case 'addTab': {
					const child = this.qtObjects.get(Number(args[0]));
					if (obj instanceof QTabWidget && child instanceof QWidget) {
						return obj.addTab(child, String(args[1] ?? 'Tab'));
					}
					return -1;
				}
				case 'addWidget': {
					const child = this.qtObjects.get(Number(args[0]));
					if (child instanceof QWidget) {
						if (obj instanceof QStackedWidget) return obj.addWidget(child);
						if (obj instanceof QSplitter) obj.addWidget(child);
						if (obj instanceof QToolBar) obj.addWidget(child);
					}
					return null;
				}
				case 'setCentralWidget': {
					const child = this.qtObjects.get(Number(args[0]));
					if (obj instanceof QMainWindow && child instanceof QWidget) obj.setCentralWidget(child);
					return null;
				}
				case 'addToolBar': {
					const tb = this.qtObjects.get(Number(args[0]));
					if (obj instanceof QMainWindow && tb instanceof QToolBar) obj.setToolBar(tb);
					return null;
				}
				case 'setStatusBar': {
					const sb = this.qtObjects.get(Number(args[0]));
					if (obj instanceof QMainWindow && sb instanceof QStatusBar) obj.setStatusBar(sb);
					return null;
				}
				case 'showMessage':
					if (obj instanceof QStatusBar) obj.showMessage(String(args[0] ?? ''));
					return null;
				case 'addAction': {
					const action = this.qtObjects.get(Number(args[0]));
					if (obj instanceof QToolBar && action instanceof QAction) obj.addAction(action);
					return null;
				}
				case 'addSeparator':
					if (obj instanceof QToolBar) obj.addSeparator();
					return null;
				case 'setFrameShape':
					if (obj instanceof QFrame) obj.setFrameShape(Number(args[0]) || 0);
					return null;
			}
		}

		if (obj instanceof QLayout) {
			switch (method) {
				case 'setSpacing':
					obj.setSpacing(Number(args[0]) || 0);
					return null;
				case 'setContentsMargins':
					obj.setContentsMargins(Number(args[0]) || 0, Number(args[1]) || 0, Number(args[2]) || 0, Number(args[3]) || 0);
					return null;
				case 'addWidget': {
					const child = this.qtObjects.get(Number(args[0]));
					if (!(child instanceof QWidget)) return null;
					if (obj instanceof QBoxLayout) obj.addWidget(child, Number(args[1]) || 0);
					else if (obj instanceof QGridLayout) {
						obj.addWidget(child, Number(args[1]) || 0, Number(args[2]) || 0, Number(args[3]) || 1, Number(args[4]) || 1);
					}
					return null;
				}
				case 'addLayout': {
					const child = this.qtObjects.get(Number(args[0]));
					if (!(child instanceof QLayout)) return null;
					if (obj instanceof QBoxLayout) obj.addLayout(child, Number(args[1]) || 0);
					else if (obj instanceof QGridLayout) {
						obj.addLayout(child, Number(args[1]) || 0, Number(args[2]) || 0, Number(args[3]) || 1, Number(args[4]) || 1);
					}
					return null;
				}
				case 'addStretch':
					if (obj instanceof QBoxLayout) obj.addStretch(Number(args[0]) || 1);
					return null;
				case 'addRow': {
					if (obj instanceof QFormLayout) {
						const field = this.qtObjects.get(Number(args[1]));
						if (field instanceof QWidget) obj.addRow(String(args[0] ?? ''), field);
					}
					return null;
				}
			}
		}

		if (obj instanceof QAction) {
			if (method === 'setText') obj.setText(String(args[0] ?? ''));
			if (method === 'setEnabled') obj.setEnabled(Boolean(args[0]));
			return null;
		}
		return null;
	}

	private qtMessageBox(props: Record<string, unknown>): Promise<number> {
		ensureVqtStyles();
		const host = this.requireHost();
		const title = String(props.title ?? 'Message');
		const text = String(props.text ?? '');
		const kind = String(props.kind ?? 'information');
		return new Promise((resolve) => {
			let settled = false;
			const finish = (code: number): void => {
				if (settled) return;
				settled = true;
				resolve(code);
			};
			let win: DesktopWindow | null = null;
			win = host.openWindow({
				title,
				appId: 'python-qt-msgbox',
				width: 360,
				height: 150,
				position: 'center',
				resizable: false,
				render: (w) => {
					const root = document.createElement('div');
					root.className = 'vqt-root';
					root.style.display = 'flex';
					root.style.flexDirection = 'column';
					root.style.height = '100%';
					const body = document.createElement('div');
					body.style.flex = '1 1 auto';
					body.style.padding = '16px';
					body.textContent = text;
					const footer = document.createElement('div');
					footer.className = 'vqt-dialog-footer';
					if (kind === 'question') {
						const yes = new QPushButton('Yes');
						yes.setDefault(true);
						yes.clicked.connect(() => { finish(0x00004000); win?.close(); });
						const no = new QPushButton('No');
						no.clicked.connect(() => { finish(0x00010000); win?.close(); });
						footer.append(yes.element, no.element);
					} else {
						const ok = new QPushButton('OK');
						ok.setDefault(true);
						ok.clicked.connect(() => { finish(0x00000400); win?.close(); });
						footer.append(ok.element);
					}
					root.append(body, footer);
					w.content.appendChild(root);
					return () => finish(0x00010000);
				},
			});
		});
	}

	// ---- GTK3 (vGTK) ----

	private gtkCreate(id: number, kind: string, props: Record<string, unknown>): { ok: true } {
		let obj: GtkWidget | GtkAdjustment;
		switch (kind) {
			case 'Window': {
				const w = new GtkWindow({ title: typeof props.title === 'string' ? props.title : 'Python GTK App' });
				obj = w;
				this.gtkWindows.set(id, {
					win: null,
					widget: w,
					title: typeof props.title === 'string' ? props.title : 'Python GTK App',
					width: 480,
					height: 340,
					shown: false,
				});
				break;
			}
			case 'Dialog': {
				const d = new GtkDialog({ title: typeof props.title === 'string' ? props.title : 'Dialog' });
				obj = d;
				this.gtkWindows.set(id, { win: null, widget: d, title: typeof props.title === 'string' ? props.title : 'Dialog', width: 420, height: 260, shown: false });
				break;
			}
			case 'MessageDialog': {
				const d = new GtkMessageDialog({
					title: typeof props.title === 'string' ? props.title : 'Message',
					text: typeof props.text === 'string' ? props.text : '',
				});
				obj = d;
				this.gtkWindows.set(id, { win: null, widget: d, title: typeof props.title === 'string' ? props.title : 'Message', width: 380, height: 180, shown: false });
				break;
			}
			case 'Box':
				obj = new GtkBox({
					orientation: props.orientation === 'vertical' || props.orientation === 1 ? 'vertical' : 'horizontal',
					spacing: typeof props.spacing === 'number' ? props.spacing : 0,
				});
				break;
			case 'Grid':
				obj = new GtkGrid();
				break;
			case 'Paned':
				obj = new GtkPaned({
					orientation: props.orientation === 'vertical' || props.orientation === 1 ? 'vertical' : 'horizontal',
				});
				break;
			case 'ScrolledWindow':
				obj = new GtkScrolledWindow();
				break;
			case 'Notebook': {
				const nb = new GtkNotebook();
				nb.connect('switch-page', (_s, _page, pageNum) => this.pushEvent(id, 'switch-page', [Number(pageNum) || 0]));
				obj = nb;
				break;
			}
			case 'Frame':
				obj = new GtkFrame({ label: typeof props.label === 'string' ? props.label : undefined });
				break;
			case 'Stack':
				obj = new GtkStack();
				break;
			case 'HeaderBar':
				obj = new GtkHeaderBar({ title: typeof props.title === 'string' ? props.title : '' });
				break;
			case 'Label':
				obj = new GtkLabel({ label: typeof props.label === 'string' ? props.label : '' });
				break;
			case 'Button': {
				const b = new GtkButton({ label: typeof props.label === 'string' ? props.label : '' });
				b.connect('clicked', () => this.pushEvent(id, 'clicked', []));
				obj = b;
				break;
			}
			case 'ToggleButton': {
				const b = new GtkToggleButton({ label: typeof props.label === 'string' ? props.label : '' });
				b.connect('toggled', () => this.pushEvent(id, 'toggled', [b.getActive()]));
				obj = b;
				break;
			}
			case 'CheckButton': {
				const b = new GtkCheckButton({ label: typeof props.label === 'string' ? props.label : '' });
				b.connect('toggled', () => this.pushEvent(id, 'toggled', [b.getActive()]));
				obj = b;
				break;
			}
			case 'RadioButton': {
				const b = new GtkRadioButton({ label: typeof props.label === 'string' ? props.label : '' });
				b.connect('toggled', () => this.pushEvent(id, 'toggled', [b.getActive()]));
				obj = b;
				break;
			}
			case 'Switch': {
				const sw = new GtkSwitch();
				sw.connect('notify::active', () => {
					this.pushEvent(id, 'notify::active', [sw.getActive()]);
					this.pushEvent(id, 'state-set', [sw.getActive()]);
				});
				obj = sw;
				break;
			}
			case 'Entry': {
				const e = new GtkEntry({ text: typeof props.text === 'string' ? props.text : '' });
				e.connect('changed', () => this.pushEvent(id, 'changed', [e.getText()]));
				e.connect('activate', () => this.pushEvent(id, 'activate', [e.getText()]));
				obj = e;
				break;
			}
			case 'SearchEntry': {
				const e = new GtkSearchEntry({ text: typeof props.text === 'string' ? props.text : '' });
				e.connect('changed', () => this.pushEvent(id, 'changed', [e.getText()]));
				e.connect('activate', () => this.pushEvent(id, 'activate', [e.getText()]));
				obj = e;
				break;
			}
			case 'TextView': {
				const tv = new GtkTextView();
				obj = tv;
				break;
			}
			case 'SpinButton': {
				const adj = new GtkAdjustment({
					value: typeof props.value === 'number' ? props.value : 0,
					lower: typeof props.lower === 'number' ? props.lower : 0,
					upper: typeof props.upper === 'number' ? props.upper : 100,
					'step-increment': typeof props.step === 'number' ? props.step : 1,
				});
				const sb = new GtkSpinButton({ adjustment: adj });
				sb.connect('value-changed', () => this.pushEvent(id, 'value-changed', [sb.getValue()]));
				obj = sb;
				break;
			}
			case 'ComboBoxText': {
				const cb = new GtkComboBoxText();
				cb.connect('changed', () => this.pushEvent(id, 'changed', [Number(cb.getProperty('active') ?? -1), cb.getActiveText() ?? '']));
				obj = cb;
				break;
			}
			case 'Scale': {
				const adj = new GtkAdjustment({
					value: typeof props.value === 'number' ? props.value : 0,
					lower: typeof props.lower === 'number' ? props.lower : 0,
					upper: typeof props.upper === 'number' ? props.upper : 100,
					'step-increment': typeof props.step === 'number' ? props.step : 1,
				});
				const sc = new GtkScale({
					orientation: props.orientation === 'vertical' || props.orientation === 1 ? 'vertical' : 'horizontal',
					adjustment: adj,
				});
				sc.connect('value-changed', () => this.pushEvent(id, 'value-changed', [sc.getValue()]));
				obj = sc;
				break;
			}
			case 'ProgressBar':
				obj = new GtkProgressBar();
				break;
			case 'Separator':
				obj = new GtkSeparator({
					orientation: props.orientation === 'vertical' || props.orientation === 1 ? 'vertical' : 'horizontal',
				});
				break;
			case 'ColorButton': {
				const cb = new GtkColorButton();
				cb.connect('color-set', () => this.pushEvent(id, 'color-set', []));
				obj = cb;
				break;
			}
			case 'Calendar': {
				const cal = new GtkCalendar();
				cal.connect('day-selected', () => this.pushEvent(id, 'day-selected', []));
				obj = cal;
				break;
			}
			case 'ListBox': {
				const lb = new GtkListBox();
				lb.connect('row-activated', () => this.pushEvent(id, 'row-activated', []));
				obj = lb;
				break;
			}
			case 'ListBoxRow':
				obj = new GtkListBoxRow();
				break;
			case 'Expander':
				obj = new GtkExpander({ label: typeof props.label === 'string' ? props.label : '' });
				break;
			case 'InfoBar':
				obj = new GtkInfoBar();
				break;
			case 'Revealer':
				obj = new GtkRevealer();
				break;
			case 'Statusbar':
				obj = new GtkStatusbar();
				break;
			case 'Adjustment':
				obj = new GtkAdjustment({
					value: typeof props.value === 'number' ? props.value : 0,
					lower: typeof props.lower === 'number' ? props.lower : 0,
					upper: typeof props.upper === 'number' ? props.upper : 100,
					'step-increment': typeof props.step === 'number' ? props.step : 1,
				});
				break;
			default:
				obj = new GtkBox({ orientation: 'vertical' });
				break;
		}
		this.gtkObjects.set(id, obj);
		return { ok: true };
	}

	private showGtkWindow(id: number, widget: GtkWindow): void {
		let rec = this.gtkWindows.get(id);
		if (!rec) {
			rec = { win: null, widget, title: 'Python GTK App', width: 480, height: 340, shown: false };
			this.gtkWindows.set(id, rec);
		}
		if (rec.win) {
			widget.show();
			rec.win.focus();
			return;
		}
		const host = this.requireHost();
		rec.shown = true;
		widget.element.style.width = '100%';
		widget.element.style.height = '100%';
		widget.element.style.boxSizing = 'border-box';
		rec.win = host.openWindow({
			title: rec.title,
			appId: 'python-gtk-' + id,
			width: rec.width,
			height: rec.height,
			position: 'center',
			render: (w) => {
				w.content.classList.add('vgtk-theme-root');
				w.content.style.display = 'flex';
				w.content.style.flexDirection = 'column';
				w.content.style.overflow = 'auto';
				w.content.appendChild(widget.element);
				widget.showAll();
				return () => {
					rec!.win = null;
					rec!.shown = false;
					this.pushEvent(id, 'delete-event', []);
					this.pushEvent(id, 'destroy', []);
				};
			},
		});
	}

	private gtkCall(id: number, method: string, args: unknown[]): unknown {
		const obj = this.gtkObjects.get(id);
		if (!obj) throw new Error(`GTK object ${id} not found`);

		if (obj instanceof GtkWidget) {
			switch (method) {
				case 'show':
				case 'show_all':
					if (obj instanceof GtkWindow) this.showGtkWindow(id, obj);
					else if (method === 'show_all') obj.showAll();
					else obj.show();
					return null;
				case 'hide':
					obj.hide();
					return null;
				case 'close':
				case 'destroy': {
					const rec = this.gtkWindows.get(id);
					if (rec?.win) rec.win.close();
					else obj.destroy();
					return null;
				}
				case 'set_title': {
					const title = String(args[0] ?? '');
					if (obj instanceof GtkWindow) {
						const rec = this.gtkWindows.get(id);
						if (rec) {
							rec.title = title;
							rec.win?.setTitle(title);
						}
						obj.setProperty('title', title);
					} else if (obj instanceof GtkHeaderBar) {
						obj.setProperty('title', title);
					}
					return null;
				}
				case 'set_default_size': {
					const rec = this.gtkWindows.get(id);
					if (rec) {
						rec.width = Math.max(120, Number(args[0]) || 480);
						rec.height = Math.max(80, Number(args[1]) || 340);
					}
					return null;
				}
				case 'set_border_width': {
					const px = Math.max(0, Number(args[0]) || 0);
					obj.element.style.padding = `${px}px`;
					return null;
				}
				case 'set_spacing':
					if (obj instanceof GtkBox) obj.setProperty('spacing', Number(args[0]) || 0);
					return null;
				case 'set_row_spacing':
					if (obj instanceof GtkGrid) obj.setProperty('row-spacing', Number(args[0]) || 0);
					return null;
				case 'set_column_spacing':
					if (obj instanceof GtkGrid) obj.setProperty('column-spacing', Number(args[0]) || 0);
					return null;
				case 'set_sensitive':
					obj.setSensitive(Boolean(args[0]));
					return null;
				case 'set_visible':
					obj.setVisible(Boolean(args[0]));
					return null;
				case 'set_hexpand':
					obj.setProperty('hexpand', Boolean(args[0]));
					return null;
				case 'set_vexpand':
					obj.setProperty('vexpand', Boolean(args[0]));
					return null;
				case 'set_margin_top':
					obj.element.style.marginTop = `${Number(args[0]) || 0}px`;
					return null;
				case 'set_margin_bottom':
					obj.element.style.marginBottom = `${Number(args[0]) || 0}px`;
					return null;
				case 'set_margin_start':
					obj.element.style.marginLeft = `${Number(args[0]) || 0}px`;
					return null;
				case 'set_margin_end':
					obj.element.style.marginRight = `${Number(args[0]) || 0}px`;
					return null;
				case 'set_tooltip_text':
					obj.setProperty('tooltip-text', String(args[0] ?? ''));
					return null;
				case 'add': {
					const child = this.gtkObjects.get(Number(args[0]));
					if (obj instanceof GtkContainer && child instanceof GtkWidget) obj.add(child);
					return null;
				}
				case 'pack_start': {
					const child = this.gtkObjects.get(Number(args[0]));
					if (obj instanceof GtkBox && child instanceof GtkWidget) {
						obj.packStart(child, Boolean(args[1]), args[2] !== false, Number(args[3]) || 0);
					}
					return null;
				}
				case 'pack_end': {
					const child = this.gtkObjects.get(Number(args[0]));
					if (obj instanceof GtkBox && child instanceof GtkWidget) {
						obj.packEnd(child, Boolean(args[1]), args[2] !== false, Number(args[3]) || 0);
					}
					return null;
				}
				case 'attach': {
					const child = this.gtkObjects.get(Number(args[0]));
					if (obj instanceof GtkGrid && child instanceof GtkWidget) {
						obj.attach(child, Number(args[1]) || 0, Number(args[2]) || 0, Number(args[3]) || 1, Number(args[4]) || 1);
					}
					return null;
				}
				case 'append_page': {
					const child = this.gtkObjects.get(Number(args[0]));
					const tabLabel = this.gtkObjects.get(Number(args[1]));
					if (obj instanceof GtkNotebook && child instanceof GtkWidget) {
						obj.appendPage(child, tabLabel instanceof GtkWidget ? tabLabel : new GtkLabel({ label: String(args[1] ?? 'Page') }));
					}
					return null;
				}
				case 'set_text':
					if (obj instanceof GtkLabel) obj.setText(String(args[0] ?? ''));
					else if (obj instanceof GtkEntry) obj.setText(String(args[0] ?? ''));
					else if (obj instanceof GtkProgressBar) obj.setProperty('text', String(args[0] ?? ''));
					return null;
				case 'get_text':
					if (obj instanceof GtkLabel) return obj.getText();
					if (obj instanceof GtkEntry) return obj.getText();
					return '';
				case 'set_markup':
					if (obj instanceof GtkLabel) obj.setMarkup(String(args[0] ?? ''));
					return null;
				case 'set_label':
					if (obj instanceof GtkButton) obj.setProperty('label', String(args[0] ?? ''));
					else if (obj instanceof GtkLabel) obj.setText(String(args[0] ?? ''));
					else if (obj instanceof GtkFrame) obj.setProperty('label', String(args[0] ?? ''));
					return null;
				case 'get_label':
					if (obj instanceof GtkButton) return String(obj.getProperty('label') ?? '');
					if (obj instanceof GtkLabel) return obj.getText();
					return '';
				case 'set_placeholder_text':
					if (obj instanceof GtkEntry) obj.setProperty('placeholder-text', String(args[0] ?? ''));
					return null;
				case 'set_active':
					if (obj instanceof GtkToggleButton || obj instanceof GtkSwitch) obj.setActive(Boolean(args[0]));
					else if (obj instanceof GtkComboBoxText) obj.setProperty('active', Number(args[0]) || 0);
					return null;
				case 'get_active':
					if (obj instanceof GtkToggleButton || obj instanceof GtkSwitch) return obj.getActive();
					if (obj instanceof GtkComboBoxText) return Number(obj.getProperty('active') ?? -1);
					return false;
				case 'append_text':
					if (obj instanceof GtkComboBoxText) obj.appendText(String(args[0] ?? ''));
					return null;
				case 'get_active_text':
					if (obj instanceof GtkComboBoxText) return obj.getActiveText() ?? null;
					return null;
				case 'set_value':
					if (obj instanceof GtkScale || obj instanceof GtkSpinButton) obj.setValue(Number(args[0]) || 0);
					return null;
				case 'get_value':
					if (obj instanceof GtkScale || obj instanceof GtkSpinButton) return obj.getValue();
					return 0;
				case 'set_range':
					if (obj instanceof GtkScale || obj instanceof GtkSpinButton) {
						const adj = obj.getProperty<GtkAdjustment | undefined>('adjustment');
						if (adj) {
							adj.setProperty('lower', Number(args[0]) || 0);
							adj.setProperty('upper', Number(args[1]) || 100);
						}
					}
					return null;
				case 'set_fraction':
					if (obj instanceof GtkProgressBar) obj.setFraction(Number(args[0]) || 0);
					return null;
				case 'pulse':
					if (obj instanceof GtkProgressBar) obj.pulse();
					return null;
				case 'set_buffer_text':
					if (obj instanceof GtkTextView) obj.getBuffer().setText(String(args[0] ?? ''));
					return null;
				case 'get_buffer_text':
					if (obj instanceof GtkTextView) return obj.getBuffer().getText();
					return '';
			}
		}
		return null;
	}

	private openWindowCount(): number {
		let count = 0;
		for (const rec of this.qtWindows.values()) if (rec.win) count++;
		for (const rec of this.gtkWindows.values()) if (rec.win) count++;
		return count;
	}

	private closeAllWindows(): void {
		for (const rec of this.qtWindows.values()) {
			const win = rec.win;
			rec.win = null;
			win?.close();
		}
		for (const rec of this.gtkWindows.values()) {
			const win = rec.win;
			rec.win = null;
			win?.close();
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (this.waiterTimer !== null) {
			clearTimeout(this.waiterTimer);
			this.waiterTimer = null;
		}
		if (this.waiter) {
			const resolve = this.waiter;
			this.waiter = null;
			resolve([{ target: 0, signal: '__exit__', args: [] }]);
		}
		this.closeAllWindows();
		this.qtObjects.clear();
		this.qtWindows.clear();
		this.gtkObjects.clear();
		this.gtkWindows.clear();
	}
}

const sessions = new Map<number, PythonGuiSession>();

export async function handlePythonGuiRequest(runId: number, request: PythonGuiRequest): Promise<unknown> {
	let session = sessions.get(runId);
	if (!session) {
		session = new PythonGuiSession();
		sessions.set(runId, session);
	}
	return session.handle(request);
}

export function disposePythonGuiSession(runId: number): void {
	const session = sessions.get(runId);
	if (!session) return;
	sessions.delete(runId);
	session.dispose();
}
