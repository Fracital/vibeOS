// Faithful TypeScript port of ReactOS / LiberOS Calculator (base/applications/calc/).
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import { WIN32_ICONS, createWin32MenuBar, showWin32MessageBox } from './win32Chrome';

type CalcMode = 'standard' | 'scientific';
type NumberBase = 16 | 10 | 8 | 2;
type AngleUnit = 'deg' | 'rad' | 'grad';

function factorial(n: number): number {
	if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n) || n > 170) return NaN;
	let r = 1;
	for (let i = 2; i <= n; i++) r *= i;
	return r;
}

export function openCalc(desktop: DesktopAPI): DesktopWindow {
	let mode: CalcMode = 'standard';
	let digitGrouping = false;
	let base: NumberBase = 10;
	let angleUnit: AngleUnit = 'deg';
	let invMode = false;
	let hypMode = false;

	let displayText = '0';
	let accumulator: number | null = null;
	let pendingOp: string | null = null;
	let waitingForOperand = true;
	let memory = 0;
	let hasMemory = false;
	let errorState: string | null = null;
	let lastOp: string | null = null;
	let lastOperand = 0;
	const parenStack: Array<{ acc: number | null; op: string | null }> = [];

	const calcWindowSize = (m: CalcMode): { width: number; height: number } =>
		m === 'scientific' ? { width: 515, height: 345 } : { width: 280, height: 270 };

	const initSize = calcWindowSize(mode);

	return desktop.openWindow({
		title: 'Calculator',
		appId: 'wine-calc',
		icon: WIN32_ICONS.calc,
		width: initSize.width,
		height: initSize.height,
		minWidth: 260,
		minHeight: 250,
		render: (w) => {
			const root = document.createElement('div');
			root.className = 'w32-root w32-calc';
			root.tabIndex = 0;

			const body = document.createElement('div');
			body.className = 'w32-calc-body';

			const display = document.createElement('input');
			display.type = 'text';
			display.readOnly = true;
			display.className = 'w32-input w32-calc-display';
			display.value = '0.';

			const sciBar = document.createElement('div');
			sciBar.className = 'w32-calc-sci-bar';

			const topRow = document.createElement('div');
			topRow.className = 'w32-calc-top-row';

			const memInd = document.createElement('div');
			memInd.className = 'w32-sunken w32-calc-ind';
			memInd.title = 'Memory indicator';

			const parenInd = document.createElement('div');
			parenInd.className = 'w32-sunken w32-calc-ind';
			parenInd.style.width = '32px';
			parenInd.title = 'Parenthesis nesting';

			const makeBtn = (
				label: string,
				color: 'blue' | 'red' | 'purple' | 'maroon',
				onClick: () => void,
			): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = `w32-btn w32-calc-btn ${color}`;
				btn.textContent = label;
				btn.addEventListener('click', () => {
					onClick();
					root.focus();
				});
				return btn;
			};

			const backspaceBtn = makeBtn('Backspace', 'red', () => doBackspace());
			backspaceBtn.style.flex = '1';
			const ceBtn = makeBtn('CE', 'red', () => doClearEntry());
			ceBtn.style.flex = '1';
			const cBtn = makeBtn('C', 'red', () => doClearAll());
			cBtn.style.flex = '1';
			topRow.append(memInd, parenInd, backspaceBtn, ceBtn, cBtn);

			const mainRow = document.createElement('div');
			mainRow.className = 'w32-calc-main';

			const sciGrid = document.createElement('div');
			sciGrid.className = 'w32-calc-grid-sci';

			const memCol = document.createElement('div');
			memCol.className = 'w32-calc-mem-col';

			const stdGrid = document.createElement('div');
			stdGrid.className = 'w32-calc-grid-std';

			mainRow.append(sciGrid, memCol, stdGrid);

			const hexDigitButtons: HTMLButtonElement[] = [];
			const digitButtons = new Map<number, HTMLButtonElement>();
			let dotBtn: HTMLButtonElement | null = null;

			const getCurrentValue = (): number => {
				if (errorState) return 0;
				if (base !== 10) {
					const parsed = parseInt(displayText, base);
					return Number.isNaN(parsed) ? 0 : parsed;
				}
				const n = parseFloat(displayText);
				return Number.isFinite(n) ? n : 0;
			};

			const formatNumber = (val: number): string => {
				if (!Number.isFinite(val)) {
					errorState = 'Result is undefined.';
					return errorState;
				}
				if (base !== 10) {
					const intVal = Math.trunc(val);
					const str = (intVal < 0 ? (intVal >>> 0) : intVal).toString(base).toUpperCase();
					return str;
				}
				let s = Object.is(val, -0) ? '0' : String(Number(val.toPrecision(15)));
				if (digitGrouping && !s.includes('e') && !s.includes('E')) {
					const [intPart, fracPart] = s.split('.');
					const sign = intPart.startsWith('-') ? '-' : '';
					const absInt = sign ? intPart.slice(1) : intPart;
					const grouped = absInt.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
					s = fracPart !== undefined ? `${sign}${grouped}.${fracPart}` : `${sign}${grouped}`;
				}
				return s;
			};

			const updateDisplay = (): void => {
				memInd.textContent = hasMemory ? 'M' : '';
				parenInd.textContent = parenStack.length > 0 ? `(${parenStack.length}` : '';
				parenInd.style.display = mode === 'scientific' ? 'flex' : 'none';
				if (errorState) {
					display.value = errorState;
					return;
				}
				if (base !== 10) {
					display.value = displayText.toUpperCase();
					return;
				}
				if (!waitingForOperand) {
					let out = displayText;
					if (digitGrouping && !out.includes('e')) {
						const [intPart, fracPart] = out.split('.');
						const sign = intPart.startsWith('-') ? '-' : '';
						const absInt = sign ? intPart.slice(1) : intPart;
						const grouped = absInt.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
						out = fracPart !== undefined ? `${sign}${grouped}.${fracPart}` : `${sign}${grouped}`;
					}
					display.value = out.includes('.') ? out : `${out}.`;
				} else {
					const formatted = formatNumber(getCurrentValue());
					display.value = formatted.includes('.') || formatted.includes('e') ? formatted : `${formatted}.`;
				}
			};

			const updateBaseButtonStates = (): void => {
				for (const [d, btn] of digitButtons.entries()) {
					btn.disabled = d >= base;
				}
				for (const btn of hexDigitButtons) {
					btn.disabled = base !== 16;
				}
				if (dotBtn) dotBtn.disabled = base !== 10;
			};

			const setError = (msg: string): void => {
				errorState = msg;
				accumulator = null;
				pendingOp = null;
				waitingForOperand = true;
				updateDisplay();
			};

			const setResult = (val: number): void => {
				if (!Number.isFinite(val)) {
					setError('Invalid input for function.');
					return;
				}
				displayText = base === 10 ? String(Number(val.toPrecision(15))) : Math.trunc(val).toString(base).toUpperCase();
				waitingForOperand = true;
				updateDisplay();
			};

			const doClearAll = (): void => {
				displayText = '0';
				accumulator = null;
				pendingOp = null;
				waitingForOperand = true;
				errorState = null;
				lastOp = null;
				lastOperand = 0;
				parenStack.length = 0;
				updateDisplay();
			};

			const doClearEntry = (): void => {
				if (errorState) {
					doClearAll();
					return;
				}
				displayText = '0';
				waitingForOperand = true;
				updateDisplay();
			};

			const doBackspace = (): void => {
				if (errorState) {
					doClearAll();
					return;
				}
				if (waitingForOperand) return;
				if (displayText.length <= 1 || (displayText.length === 2 && displayText.startsWith('-'))) {
					displayText = '0';
					waitingForOperand = true;
				} else {
					displayText = displayText.slice(0, -1);
				}
				updateDisplay();
			};

			const inputDigit = (ch: string): void => {
				if (errorState) doClearAll();
				const digitVal = parseInt(ch, 16);
				if (Number.isNaN(digitVal) || digitVal >= base) return;
				if (waitingForOperand) {
					displayText = ch.toUpperCase();
					waitingForOperand = false;
				} else {
					displayText = displayText === '0' ? ch.toUpperCase() : displayText + ch.toUpperCase();
				}
				updateDisplay();
			};

			const inputDecimal = (): void => {
				if (base !== 10) return;
				if (errorState) doClearAll();
				if (waitingForOperand) {
					displayText = '0.';
					waitingForOperand = false;
				} else if (!displayText.includes('.')) {
					displayText += '.';
				}
				updateDisplay();
			};

			const computeBinary = (a: number, op: string, b: number): number | null => {
				switch (op) {
					case '+':
						return a + b;
					case '-':
						return a - b;
					case '*':
						return a * b;
					case '/':
						if (b === 0) {
							setError('Cannot divide by zero.');
							return null;
						}
						return a / b;
					case 'pow':
						return Math.pow(a, b);
					case 'mod':
						if (b === 0) {
							setError('Cannot divide by zero.');
							return null;
						}
						return a % b;
					case 'and':
						return Math.trunc(a) & Math.trunc(b);
					case 'or':
						return Math.trunc(a) | Math.trunc(b);
					case 'xor':
						return Math.trunc(a) ^ Math.trunc(b);
					case 'lsh':
						return invMode ? Math.trunc(a) >> Math.trunc(b) : Math.trunc(a) << Math.trunc(b);
					default:
						return b;
				}
			};

			const handleOperator = (op: string): void => {
				if (errorState) return;
				const current = getCurrentValue();
				if (accumulator === null) {
					accumulator = current;
				} else if (pendingOp && !waitingForOperand) {
					const res = computeBinary(accumulator, pendingOp, current);
					if (res === null) return;
					accumulator = res;
					setResult(res);
				}
				pendingOp = op;
				waitingForOperand = true;
			};

			const handleEquals = (): void => {
				if (errorState) return;
				const current = getCurrentValue();
				if (pendingOp !== null && accumulator !== null) {
					lastOp = pendingOp;
					lastOperand = current;
					const res = computeBinary(accumulator, pendingOp, current);
					if (res === null) return;
					accumulator = null;
					pendingOp = null;
					setResult(res);
				} else if (lastOp !== null) {
					const res = computeBinary(current, lastOp, lastOperand);
					if (res === null) return;
					setResult(res);
				}
			};

			const toRad = (x: number): number => {
				if (angleUnit === 'deg') return (x * Math.PI) / 180;
				if (angleUnit === 'grad') return (x * Math.PI) / 200;
				return x;
			};

			const fromRad = (r: number): number => {
				if (angleUnit === 'deg') return (r * 180) / Math.PI;
				if (angleUnit === 'grad') return (r * 200) / Math.PI;
				return r;
			};

			const applyUnary = (fn: string): void => {
				if (errorState) return;
				const x = getCurrentValue();
				let res: number;
				switch (fn) {
					case 'neg':
						res = -x;
						break;
					case 'sqrt':
						if (x < 0) {
							setError('Invalid input for function.');
							return;
						}
						res = Math.sqrt(x);
						break;
					case 'recip':
						if (x === 0) {
							setError('Cannot divide by zero.');
							return;
						}
						res = 1 / x;
						break;
					case 'pct':
						res = accumulator !== null ? (accumulator * x) / 100 : x / 100;
						break;
					case 'sin':
						res = hypMode
							? invMode
								? Math.asinh(x)
								: Math.sinh(x)
							: invMode
								? fromRad(Math.asin(x))
								: Math.sin(toRad(x));
						break;
					case 'cos':
						res = hypMode
							? invMode
								? Math.acosh(x)
								: Math.cosh(x)
							: invMode
								? fromRad(Math.acos(x))
								: Math.cos(toRad(x));
						break;
					case 'tan':
						res = hypMode
							? invMode
								? Math.atanh(x)
								: Math.tanh(x)
							: invMode
								? fromRad(Math.atan(x))
								: Math.tan(toRad(x));
						break;
					case 'ln':
						res = invMode ? Math.exp(x) : Math.log(x);
						break;
					case 'log':
						res = invMode ? Math.pow(10, x) : Math.log10(x);
						break;
					case 'sq':
						res = invMode ? Math.sqrt(x) : x * x;
						break;
					case 'cube':
						res = invMode ? Math.cbrt(x) : x * x * x;
						break;
					case 'fact':
						res = factorial(x);
						break;
					case 'not':
						res = ~Math.trunc(x);
						break;
					case 'int':
						res = invMode ? x - Math.trunc(x) : Math.trunc(x);
						break;
					case 'pi':
						res = invMode ? Math.PI * 2 : Math.PI;
						break;
					default:
						return;
				}
				invMode = false;
				hypMode = false;
				invCheckbox.checked = false;
				hypCheckbox.checked = false;
				setResult(res);
			};

			// Scientific radio bars (Base + Angle + Inv/Hyp)
			const baseBox = document.createElement('div');
			baseBox.className = 'w32-calc-radio-box';
			const bases: Array<[string, NumberBase]> = [
				['Hex', 16],
				['Dec', 10],
				['Oct', 8],
				['Bin', 2],
			];
			for (const [label, bVal] of bases) {
				const lbl = document.createElement('label');
				const r = document.createElement('input');
				r.type = 'radio';
				r.name = `w32-calc-base-${Math.random()}`;
				r.checked = bVal === 10;
				r.addEventListener('change', () => {
					const val = getCurrentValue();
					base = bVal;
					displayText = base === 10 ? String(val) : (Math.trunc(val) >>> 0).toString(base).toUpperCase();
					waitingForOperand = true;
					updateBaseButtonStates();
					updateDisplay();
				});
				lbl.append(r, ` ${label}`);
				baseBox.appendChild(lbl);
			}
			// Share same radio group name
			const baseGroupName = `w32-calc-base-${Date.now()}`;
			baseBox.querySelectorAll('input').forEach((el) => {
				el.name = baseGroupName;
			});

			const angleBox = document.createElement('div');
			angleBox.className = 'w32-calc-radio-box';
			const angleGroupName = `w32-calc-angle-${Date.now()}`;
			for (const [label, unit] of [
				['Degrees', 'deg'],
				['Radians', 'rad'],
				['Grads', 'grad'],
			] as Array<[string, AngleUnit]>) {
				const lbl = document.createElement('label');
				const r = document.createElement('input');
				r.type = 'radio';
				r.name = angleGroupName;
				r.checked = unit === 'deg';
				r.addEventListener('change', () => {
					angleUnit = unit;
				});
				lbl.append(r, ` ${label}`);
				angleBox.appendChild(lbl);
			}

			const modBox = document.createElement('div');
			modBox.className = 'w32-calc-radio-box';
			const invLbl = document.createElement('label');
			const invCheckbox = document.createElement('input');
			invCheckbox.type = 'checkbox';
			invCheckbox.addEventListener('change', () => {
				invMode = invCheckbox.checked;
			});
			invLbl.append(invCheckbox, ' Inv');
			const hypLbl = document.createElement('label');
			const hypCheckbox = document.createElement('input');
			hypCheckbox.type = 'checkbox';
			hypCheckbox.addEventListener('change', () => {
				hypMode = hypCheckbox.checked;
			});
			hypLbl.append(hypCheckbox, ' Hyp');
			modBox.append(invLbl, hypLbl);

			sciBar.append(baseBox, angleBox, modBox);

			// Memory column
			memCol.append(
				makeBtn('MC', 'red', () => {
					memory = 0;
					hasMemory = false;
					updateDisplay();
				}),
				makeBtn('MR', 'red', () => {
					if (errorState) doClearAll();
					setResult(memory);
				}),
				makeBtn('MS', 'red', () => {
					if (errorState) return;
					memory = getCurrentValue();
					hasMemory = true;
					waitingForOperand = true;
					updateDisplay();
				}),
				makeBtn('M+', 'red', () => {
					if (errorState) return;
					memory += getCurrentValue();
					hasMemory = true;
					waitingForOperand = true;
					updateDisplay();
				}),
			);

			// Scientific left grid (5x4)
			const sciButtons: Array<[string, 'purple' | 'red' | 'blue' | 'maroon', () => void, boolean?]> = [
				['(', 'purple', () => {
					parenStack.push({ acc: accumulator, op: pendingOp });
					accumulator = null;
					pendingOp = null;
					waitingForOperand = true;
					updateDisplay();
				}],
				[')', 'purple', () => {
					if (parenStack.length === 0) return;
					handleEquals();
					const saved = parenStack.pop()!;
					accumulator = saved.acc;
					pendingOp = saved.op;
					updateDisplay();
				}],
				['sin', 'purple', () => applyUnary('sin')],
				['x^y', 'purple', () => handleOperator('pow')],
				['Mod', 'red', () => handleOperator('mod')],

				['pi', 'blue', () => applyUnary('pi')],
				['ln', 'purple', () => applyUnary('ln')],
				['cos', 'purple', () => applyUnary('cos')],
				['x^3', 'purple', () => applyUnary('cube')],
				['And', 'red', () => handleOperator('and')],

				['Int', 'red', () => applyUnary('int')],
				['log', 'purple', () => applyUnary('log')],
				['tan', 'purple', () => applyUnary('tan')],
				['x^2', 'purple', () => applyUnary('sq')],
				['Or', 'red', () => handleOperator('or')],

				['n!', 'purple', () => applyUnary('fact')],
				['Lsh', 'red', () => handleOperator('lsh')],
				['Not', 'red', () => applyUnary('not')],
				['Xor', 'red', () => handleOperator('xor')],
				['A', 'blue', () => inputDigit('A'), true],
			];
			for (const [label, color, action, isHex] of sciButtons) {
				const btn = makeBtn(label, color, action);
				if (isHex) hexDigitButtons.push(btn);
				sciGrid.appendChild(btn);
			}
			// Add B-F hex row in scientific mode
			for (const hexCh of ['B', 'C', 'D', 'E', 'F']) {
				const btn = makeBtn(hexCh, 'blue', () => inputDigit(hexCh));
				hexDigitButtons.push(btn);
				sciGrid.appendChild(btn);
			}

			// Standard right grid (5x4)
			const stdSpec: Array<[string, 'blue' | 'red', () => void, number | 'dot' | null]> = [
				['7', 'blue', () => inputDigit('7'), 7],
				['8', 'blue', () => inputDigit('8'), 8],
				['9', 'blue', () => inputDigit('9'), 9],
				['/', 'red', () => handleOperator('/'), null],
				['sqrt', 'blue', () => applyUnary('sqrt'), null],

				['4', 'blue', () => inputDigit('4'), 4],
				['5', 'blue', () => inputDigit('5'), 5],
				['6', 'blue', () => inputDigit('6'), 6],
				['*', 'red', () => handleOperator('*'), null],
				['%', 'blue', () => applyUnary('pct'), null],

				['1', 'blue', () => inputDigit('1'), 1],
				['2', 'blue', () => inputDigit('2'), 2],
				['3', 'blue', () => inputDigit('3'), 3],
				['-', 'red', () => handleOperator('-'), null],
				['1/x', 'blue', () => applyUnary('recip'), null],

				['0', 'blue', () => inputDigit('0'), 0],
				['+/-', 'blue', () => applyUnary('neg'), null],
				['.', 'blue', () => inputDecimal(), 'dot'],
				['+', 'red', () => handleOperator('+'), null],
				['=', 'red', () => handleEquals(), null],
			];
			for (const [label, color, action, tag] of stdSpec) {
				const btn = makeBtn(label, color, action);
				if (typeof tag === 'number') digitButtons.set(tag, btn);
				if (tag === 'dot') dotBtn = btn;
				stdGrid.appendChild(btn);
			}

			const applyMode = (nextMode: CalcMode, resize = true): void => {
				mode = nextMode;
				sciBar.style.display = mode === 'scientific' ? 'flex' : 'none';
				sciGrid.style.display = mode === 'scientific' ? 'grid' : 'none';
				if (mode === 'standard' && base !== 10) {
					const val = getCurrentValue();
					base = 10;
					displayText = String(val);
				}
				updateBaseButtonStates();
				updateDisplay();
				if (resize) {
					const sz = calcWindowSize(mode);
					w.setSize(sz.width, sz.height);
				}
			};

			const doCopy = (): void => {
				if (navigator.clipboard) {
					void navigator.clipboard.writeText(display.value.replace(/\.$/, '')).catch(() => {});
				}
			};

			const doPaste = (): void => {
				if (!navigator.clipboard) return;
				void navigator.clipboard
					.readText()
					.then((text) => {
						const cleaned = text.trim().replace(/,/g, '');
						const n = base === 10 ? parseFloat(cleaned) : parseInt(cleaned, base);
						if (Number.isFinite(n)) {
							errorState = null;
							setResult(n);
						}
					})
					.catch(() => {});
			};

			const menuBar = createWin32MenuBar(
				[
					{
						label: '&Edit',
						items: [
							{ label: '&Copy', accel: 'Ctrl+C', action: doCopy },
							{ label: '&Paste', accel: 'Ctrl+V', action: doPaste },
						],
					},
					{
						label: '&View',
						items: [
							{ label: 'S&tandard', checked: () => mode === 'standard', action: () => applyMode('standard') },
							{ label: '&Scientific', checked: () => mode === 'scientific', action: () => applyMode('scientific') },
							{ separator: true },
							{
								label: '&Digit grouping',
								checked: () => digitGrouping,
								action: () => {
									digitGrouping = !digitGrouping;
									updateDisplay();
								},
							},
						],
					},
					{
						label: '&Help',
						items: [
							{
								label: '&About Calculator',
								action: () => {
									showWin32MessageBox(
										root,
										'About Calculator',
										'LiberNT / ReactOS Calculator (calc)\nPorted to TypeScript for vibeOS\n\nSupports Standard & Scientific modes, Hex/Dec/Oct/Bin bases, Deg/Rad/Grad angles, and memory registers.',
									);
								},
							},
						],
					},
				],
				root,
			);

			const onKeyDown = (ev: KeyboardEvent): void => {
				if (ev.ctrlKey && ev.key.toLowerCase() === 'c') {
					ev.preventDefault();
					doCopy();
					return;
				}
				if (ev.ctrlKey && ev.key.toLowerCase() === 'v') {
					ev.preventDefault();
					doPaste();
					return;
				}
				if (/^[0-9]$/.test(ev.key)) {
					ev.preventDefault();
					inputDigit(ev.key);
				} else if (base === 16 && /^[a-fA-F]$/.test(ev.key)) {
					ev.preventDefault();
					inputDigit(ev.key.toUpperCase());
				} else if (ev.key === '.') {
					ev.preventDefault();
					inputDecimal();
				} else if (ev.key === '+' || ev.key === '-' || ev.key === '*' || ev.key === '/') {
					ev.preventDefault();
					handleOperator(ev.key);
				} else if (ev.key === 'Enter' || ev.key === '=') {
					ev.preventDefault();
					handleEquals();
				} else if (ev.key === 'Backspace') {
					ev.preventDefault();
					doBackspace();
				} else if (ev.key === 'Escape') {
					ev.preventDefault();
					doClearAll();
				} else if (ev.key === 'Delete') {
					ev.preventDefault();
					doClearEntry();
				} else if (ev.key === '%') {
					ev.preventDefault();
					applyUnary('pct');
				}
			};
			root.addEventListener('keydown', onKeyDown);

			body.append(display, sciBar, topRow, mainRow);
			root.append(menuBar.element, body);
			w.content.appendChild(root);

			applyMode('standard', false);
			root.focus();

			return () => {
				menuBar.destroy();
				root.removeEventListener('keydown', onKeyDown);
			};
		},
	});
}
