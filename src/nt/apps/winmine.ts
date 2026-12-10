// Faithful TypeScript port of ReactOS / LiberOS Minesweeper (base/applications/games/winmine/).
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import { RegValueType } from '../types';
import {
	WIN32_ICONS,
	createWin32MenuBar,
	loadNtRuntime,
	saveNtRegistry,
	showWin32Dialog,
	showWin32MessageBox,
} from './win32Chrome';

type DifficultyKey = 'beginner' | 'intermediate' | 'expert' | 'custom';
type GameStatus = 'ready' | 'playing' | 'won' | 'lost';
type CellMark = 'none' | 'flag' | 'question';

interface CellState {
	mine: boolean;
	revealed: boolean;
	mark: CellMark;
	adjacent: number;
	exploded: boolean;
	wrongFlag: boolean;
}

interface BestTimeEntry {
	time: number;
	name: string;
}

interface BestTimes {
	beginner: BestTimeEntry;
	intermediate: BestTimeEntry;
	expert: BestTimeEntry;
}

const BEST_TIMES_STORAGE_KEY = 'vibeos.winmine.bestTimes.v1';

const DEFAULT_BEST_TIMES: BestTimes = {
	beginner: { time: 999, name: 'Anonymous' },
	intermediate: { time: 999, name: 'Anonymous' },
	expert: { time: 999, name: 'Anonymous' },
};

const PRESETS: Record<Exclude<DifficultyKey, 'custom'>, { cols: number; rows: number; mines: number }> = {
	beginner: { cols: 9, rows: 9, mines: 10 },
	intermediate: { cols: 16, rows: 16, mines: 40 },
	expert: { cols: 30, rows: 16, mines: 99 },
};

// Classic 7-segment digit map: [a(top), b(tr), c(br), d(bot), e(bl), f(tl), g(mid)]
const SEGMENTS: Record<string, [number, number, number, number, number, number, number]> = {
	'0': [1, 1, 1, 1, 1, 1, 0],
	'1': [0, 1, 1, 0, 0, 0, 0],
	'2': [1, 1, 0, 1, 1, 0, 1],
	'3': [1, 1, 1, 1, 0, 0, 1],
	'4': [0, 1, 1, 0, 0, 1, 1],
	'5': [1, 0, 1, 1, 0, 1, 1],
	'6': [1, 0, 1, 1, 1, 1, 1],
	'7': [1, 1, 1, 0, 0, 0, 0],
	'8': [1, 1, 1, 1, 1, 1, 1],
	'9': [1, 1, 1, 1, 0, 1, 1],
	'-': [0, 0, 0, 0, 0, 0, 1],
};

function renderLedDigit(ch: string): string {
	const seg = SEGMENTS[ch] ?? [0, 0, 0, 0, 0, 0, 0];
	const on = '#ff1a1a';
	const off = '#3d0000';
	return (
		'<svg width="13" height="23" viewBox="0 0 13 23" xmlns="http://www.w3.org/2000/svg">' +
		`<polygon points="2,1 11,1 9,3 4,3" fill="${seg[0] ? on : off}"/>` +
		`<polygon points="11,2 11,11 9,9 9,4" fill="${seg[1] ? on : off}"/>` +
		`<polygon points="11,12 11,21 9,19 9,14" fill="${seg[2] ? on : off}"/>` +
		`<polygon points="2,22 11,22 9,20 4,20" fill="${seg[3] ? on : off}"/>` +
		`<polygon points="2,12 4,14 4,19 2,21" fill="${seg[4] ? on : off}"/>` +
		`<polygon points="2,2 4,4 4,9 2,11" fill="${seg[5] ? on : off}"/>` +
		`<polygon points="2.5,11.5 4,10 9,10 10.5,11.5 9,13 4,13" fill="${seg[6] ? on : off}"/>` +
		'</svg>'
	);
}

function renderLedValue(container: HTMLElement, value: number): void {
	const clamped = Math.max(-99, Math.min(999, Math.trunc(value)));
	const text =
		clamped < 0
			? `-${String(Math.abs(clamped)).padStart(2, '0')}`
			: String(clamped).padStart(3, '0');
	container.innerHTML = text.split('').map(renderLedDigit).join('');
}

function renderSmileySvg(mood: 'normal' | 'ooh' | 'won' | 'lost'): string {
	let face = '';
	if (mood === 'normal') {
		face =
			'<circle cx="7.5" cy="8.5" r="1.3" fill="#000"/>' +
			'<circle cx="14.5" cy="8.5" r="1.3" fill="#000"/>' +
			'<path d="M6.8 13.5 Q11 17.5 15.2 13.5" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round"/>';
	} else if (mood === 'ooh') {
		face =
			'<circle cx="7.5" cy="8.2" r="1.4" fill="#000"/>' +
			'<circle cx="14.5" cy="8.2" r="1.4" fill="#000"/>' +
			'<circle cx="11" cy="14.2" r="2.2" fill="none" stroke="#000" stroke-width="1.4"/>';
	} else if (mood === 'won') {
		face =
			'<rect x="5" y="7" width="5" height="3.2" rx="0.8" fill="#000"/>' +
			'<rect x="12" y="7" width="5" height="3.2" rx="0.8" fill="#000"/>' +
			'<line x1="10" y1="8.2" x2="12" y2="8.2" stroke="#000" stroke-width="1.3"/>' +
			'<path d="M7 13.8 Q11 17 15 13.8" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round"/>';
	} else {
		face =
			'<path d="M6 7 L9 10 M9 7 L6 10 M13 7 L16 10 M16 7 L13 10" stroke="#000" stroke-width="1.4"/>' +
			'<path d="M7 15.8 Q11 12.2 15 15.8" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round"/>';
	}
	return (
		'<svg width="20" height="20" viewBox="0 0 22 22" xmlns="http://www.w3.org/2000/svg">' +
		'<circle cx="11" cy="11" r="9.5" fill="#ffeb3b" stroke="#000" stroke-width="1.3"/>' +
		face +
		'</svg>'
	);
}

const FLAG_SVG =
	'<svg width="14" height="14" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">' +
	'<polygon points="8,2 3,5.5 8,9" fill="#ff0000"/>' +
	'<line x1="8" y1="2" x2="8" y2="12" stroke="#000" stroke-width="1.5"/>' +
	'<rect x="4" y="12" width="8" height="2" fill="#000"/>' +
	'</svg>';

const MINE_SVG =
	'<svg width="14" height="14" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">' +
	'<circle cx="8" cy="8" r="4.2" fill="#000"/>' +
	'<line x1="8" y1="1.5" x2="8" y2="14.5" stroke="#000" stroke-width="1.6"/>' +
	'<line x1="1.5" y1="8" x2="14.5" y2="8" stroke="#000" stroke-width="1.6"/>' +
	'<line x1="3.3" y1="3.3" x2="12.7" y2="12.7" stroke="#000" stroke-width="1.4"/>' +
	'<line x1="12.7" y1="3.3" x2="3.3" y2="12.7" stroke="#000" stroke-width="1.4"/>' +
	'<circle cx="6.5" cy="6.5" r="1.2" fill="#fff"/>' +
	'</svg>';

const WRONG_FLAG_SVG =
	'<svg width="14" height="14" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">' +
	'<circle cx="8" cy="8" r="4" fill="#000"/>' +
	'<line x1="2" y1="2" x2="14" y2="14" stroke="#ff0000" stroke-width="2"/>' +
	'<line x1="14" y1="2" x2="2" y2="14" stroke="#ff0000" stroke-width="2"/>' +
	'</svg>';

function loadBestTimes(): BestTimes {
	try {
		const raw = localStorage.getItem(BEST_TIMES_STORAGE_KEY);
		if (!raw) return structuredClone(DEFAULT_BEST_TIMES);
		const parsed = JSON.parse(raw) as Partial<BestTimes>;
		return {
			beginner: parsed.beginner ?? { ...DEFAULT_BEST_TIMES.beginner },
			intermediate: parsed.intermediate ?? { ...DEFAULT_BEST_TIMES.intermediate },
			expert: parsed.expert ?? { ...DEFAULT_BEST_TIMES.expert },
		};
	} catch {
		return structuredClone(DEFAULT_BEST_TIMES);
	}
}

function saveBestTimesLocal(times: BestTimes): void {
	try {
		localStorage.setItem(BEST_TIMES_STORAGE_KEY, JSON.stringify(times));
	} catch {
		// Ignore quota errors
	}
}

export function openMinesweeper(desktop: DesktopAPI): DesktopWindow {
	let difficulty: DifficultyKey = 'beginner';
	let cols = PRESETS.beginner.cols;
	let rows = PRESETS.beginner.rows;
	let mineCount = PRESETS.beginner.mines;
	let marksEnabled = true;
	let status: GameStatus = 'ready';
	let elapsed = 0;
	let timerId: number | null = null;
	let board: CellState[] = [];
	let cellEls: HTMLButtonElement[] = [];
	let bestTimes = loadBestTimes();
	let pressedButtons = 0;
	let chordOrigin: number | null = null;

	const calcWindowSize = (c: number, r: number): { width: number; height: number } => ({
		width: Math.max(230, c * 20 + 38),
		height: Math.max(290, r * 20 + 132),
	});

	const initialSize = calcWindowSize(cols, rows);

	return desktop.openWindow({
		title: 'Minesweeper',
		appId: 'wine-winmine',
		icon: WIN32_ICONS.winmine,
		width: initialSize.width,
		height: initialSize.height,
		minWidth: 220,
		minHeight: 270,
		render: (w) => {
			const root = document.createElement('div');
			root.className = 'w32-root w32-winmine';

			const body = document.createElement('div');
			body.className = 'w32-winmine-body';

			const frame = document.createElement('div');
			frame.className = 'w32-winmine-frame';

			const header = document.createElement('div');
			header.className = 'w32-winmine-header';

			const mineLed = document.createElement('div');
			mineLed.className = 'w32-led';

			const smileyBtn = document.createElement('button');
			smileyBtn.type = 'button';
			smileyBtn.className = 'w32-smiley';
			smileyBtn.title = 'New Game (F2)';

			const timeLed = document.createElement('div');
			timeLed.className = 'w32-led';

			header.append(mineLed, smileyBtn, timeLed);

			const grid = document.createElement('div');
			grid.className = 'w32-mine-grid';

			frame.append(header, grid);
			body.appendChild(frame);

			const syncBestTimesToRegistry = async (): Promise<void> => {
				const rt = await loadNtRuntime();
				const key = 'HKCU\\Software\\Microsoft\\Winmine';
				rt.registry.setValue(key, 'Time1', { type: RegValueType.REG_DWORD, data: bestTimes.beginner.time });
				rt.registry.setValue(key, 'Name1', { type: RegValueType.REG_SZ, data: bestTimes.beginner.name });
				rt.registry.setValue(key, 'Time2', { type: RegValueType.REG_DWORD, data: bestTimes.intermediate.time });
				rt.registry.setValue(key, 'Name2', { type: RegValueType.REG_SZ, data: bestTimes.intermediate.name });
				rt.registry.setValue(key, 'Time3', { type: RegValueType.REG_DWORD, data: bestTimes.expert.time });
				rt.registry.setValue(key, 'Name3', { type: RegValueType.REG_SZ, data: bestTimes.expert.name });
				await saveNtRegistry(rt.registry, rt.fs);
			};

			const stopTimer = (): void => {
				if (timerId !== null) {
					window.clearInterval(timerId);
					timerId = null;
				}
			};

			const startTimer = (): void => {
				stopTimer();
				timerId = window.setInterval(() => {
					if (status !== 'playing') {
						stopTimer();
						return;
					}
					if (elapsed < 999) {
						elapsed += 1;
						renderLedValue(timeLed, elapsed);
					}
				}, 1000);
			};

			const updateSmiley = (ooh = false): void => {
				if (status === 'won') smileyBtn.innerHTML = renderSmileySvg('won');
				else if (status === 'lost') smileyBtn.innerHTML = renderSmileySvg('lost');
				else if (ooh) smileyBtn.innerHTML = renderSmileySvg('ooh');
				else smileyBtn.innerHTML = renderSmileySvg('normal');
			};

			const updateMineCounter = (): void => {
				let flags = 0;
				for (const c of board) {
					if (c.mark === 'flag') flags++;
				}
				renderLedValue(mineLed, mineCount - flags);
			};

			const neighborsOf = (index: number): number[] => {
				const r = Math.floor(index / cols);
				const c = index % cols;
				const out: number[] = [];
				for (let dr = -1; dr <= 1; dr++) {
					for (let dc = -1; dc <= 1; dc++) {
						if (dr === 0 && dc === 0) continue;
						const nr = r + dr;
						const nc = c + dc;
						if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
							out.push(nr * cols + nc);
						}
					}
				}
				return out;
			};

			const placeMines = (safeIndex: number): void => {
				const total = cols * rows;
				const pool: number[] = [];
				for (let i = 0; i < total; i++) {
					if (i !== safeIndex) pool.push(i);
				}
				const count = Math.min(mineCount, pool.length);
				for (let i = 0; i < count; i++) {
					const pick = i + Math.floor(Math.random() * (pool.length - i));
					const tmp = pool[i];
					pool[i] = pool[pick];
					pool[pick] = tmp;
					board[pool[i]].mine = true;
				}
				for (let i = 0; i < total; i++) {
					if (board[i].mine) continue;
					let adj = 0;
					for (const n of neighborsOf(i)) {
						if (board[n].mine) adj++;
					}
					board[i].adjacent = adj;
				}
			};

			const renderCell = (index: number): void => {
				const cell = board[index];
				const el = cellEls[index];
				if (!el) return;
				el.className = 'w32-mine-cell';
				el.innerHTML = '';
				if (cell.revealed) {
					el.classList.add('revealed');
					if (cell.exploded) {
						el.classList.add('mine-hit');
						el.innerHTML = MINE_SVG;
					} else if (cell.wrongFlag) {
						el.innerHTML = WRONG_FLAG_SVG;
					} else if (cell.mine) {
						el.innerHTML = MINE_SVG;
					} else if (cell.adjacent > 0) {
						el.classList.add(`w32-mine-n${cell.adjacent}`);
						el.textContent = String(cell.adjacent);
					}
				} else if (cell.mark === 'flag') {
					el.innerHTML = FLAG_SVG;
				} else if (cell.mark === 'question') {
					el.textContent = '?';
					el.style.color = '#000000';
				}
			};

			const clearPressedPreview = (): void => {
				for (const el of cellEls) {
					el.classList.remove('pressed');
				}
			};

			const checkWin = (): void => {
				let unrevealedSafe = 0;
				for (const c of board) {
					if (!c.mine && !c.revealed) unrevealedSafe++;
				}
				if (unrevealedSafe === 0 && status === 'playing') {
					status = 'won';
					stopTimer();
					for (let i = 0; i < board.length; i++) {
						if (board[i].mine && board[i].mark !== 'flag') {
							board[i].mark = 'flag';
							renderCell(i);
						}
					}
					updateMineCounter();
					updateSmiley(false);
					maybeRecordBestTime();
				}
			};

			const loseGame = (hitIndex: number): void => {
				status = 'lost';
				stopTimer();
				board[hitIndex].exploded = true;
				for (let i = 0; i < board.length; i++) {
					const c = board[i];
					if (c.mine && c.mark !== 'flag') {
						c.revealed = true;
					} else if (!c.mine && c.mark === 'flag') {
						c.revealed = true;
						c.wrongFlag = true;
					}
					renderCell(i);
				}
				updateSmiley(false);
			};

			const revealCell = (startIndex: number): void => {
				if (status === 'won' || status === 'lost') return;
				const first = board[startIndex];
				if (first.revealed || first.mark === 'flag') return;

				if (status === 'ready') {
					placeMines(startIndex);
					status = 'playing';
					elapsed = 1;
					renderLedValue(timeLed, elapsed);
					startTimer();
				}

				if (first.mine) {
					loseGame(startIndex);
					return;
				}

				// Iterative BFS flood-fill for zero-adjacent cells
				const queue: number[] = [startIndex];
				const visited = new Set<number>([startIndex]);
				while (queue.length > 0) {
					const cur = queue.shift()!;
					const cell = board[cur];
					if (cell.revealed || cell.mark === 'flag') continue;
					cell.revealed = true;
					cell.mark = 'none';
					renderCell(cur);
					if (cell.adjacent === 0) {
						for (const n of neighborsOf(cur)) {
							if (!visited.has(n) && !board[n].revealed && !board[n].mine && board[n].mark !== 'flag') {
								visited.add(n);
								queue.push(n);
							}
						}
					}
				}
				checkWin();
			};

			const isGameOver = (): boolean => status === 'won' || status === 'lost';

			const chordReveal = (index: number): void => {
				if (status !== 'playing') return;
				const cell = board[index];
				if (!cell.revealed || cell.adjacent <= 0) return;
				const nbrs = neighborsOf(index);
				let flags = 0;
				for (const n of nbrs) {
					if (board[n].mark === 'flag') flags++;
				}
				if (flags !== cell.adjacent) return;
				for (const n of nbrs) {
					if (!board[n].revealed && board[n].mark !== 'flag') {
						revealCell(n);
						if (isGameOver()) break;
					}
				}
			};

			const cycleMark = (index: number): void => {
				if (status === 'won' || status === 'lost') return;
				const cell = board[index];
				if (cell.revealed) return;
				if (cell.mark === 'none') cell.mark = 'flag';
				else if (cell.mark === 'flag') cell.mark = marksEnabled ? 'question' : 'none';
				else cell.mark = 'none';
				renderCell(index);
				updateMineCounter();
			};

			const maybeRecordBestTime = (): void => {
				if (difficulty === 'custom') return;
				const currentBest = bestTimes[difficulty];
				if (elapsed >= currentBest.time) return;

				const dlgBody = document.createElement('div');
				dlgBody.style.display = 'flex';
				dlgBody.style.flexDirection = 'column';
				dlgBody.style.gap = '8px';
				const msg = document.createElement('div');
				msg.textContent = `You have the fastest time for ${difficulty} level (${elapsed} seconds). Please enter your name.`;
				const input = document.createElement('input');
				input.type = 'text';
				input.className = 'w32-input';
				input.value = currentBest.name === 'Anonymous' ? 'user' : currentBest.name;
				dlgBody.append(msg, input);

				showWin32Dialog(root, {
					title: 'Fastest Mine Sweeper',
					width: 300,
					body: dlgBody,
					buttons: [
						{
							label: 'OK',
							isDefault: true,
							action: (close) => {
								bestTimes[difficulty as Exclude<DifficultyKey, 'custom'>] = {
									time: elapsed,
									name: input.value.trim() || 'Anonymous',
								};
								saveBestTimesLocal(bestTimes);
								void syncBestTimesToRegistry();
								close();
								showBestTimesDialog();
							},
						},
					],
				});
			};

			const showBestTimesDialog = (): void => {
				const dlgBody = document.createElement('div');
				dlgBody.style.display = 'flex';
				dlgBody.style.flexDirection = 'column';
				dlgBody.style.gap = '6px';

				const rowsData: Array<[string, BestTimeEntry]> = [
					['Beginner:', bestTimes.beginner],
					['Intermediate:', bestTimes.intermediate],
					['Expert:', bestTimes.expert],
				];
				for (const [label, entry] of rowsData) {
					const row = document.createElement('div');
					row.className = 'w32-row';
					row.style.justifyContent = 'space-between';
					const a = document.createElement('span');
					a.style.minWidth = '85px';
					a.textContent = label;
					const b = document.createElement('span');
					b.style.minWidth = '75px';
					b.textContent = `${entry.time} seconds`;
					const c = document.createElement('span');
					c.style.flex = '1';
					c.style.textAlign = 'right';
					c.textContent = entry.name;
					row.append(a, b, c);
					dlgBody.appendChild(row);
				}

				showWin32Dialog(root, {
					title: 'Fastest Mine Sweepers',
					width: 310,
					body: dlgBody,
					buttons: [
						{
							label: 'Reset Scores',
							action: (close) => {
								bestTimes = structuredClone(DEFAULT_BEST_TIMES);
								saveBestTimesLocal(bestTimes);
								void syncBestTimesToRegistry();
								close();
								showBestTimesDialog();
							},
						},
						{ label: 'OK', isDefault: true, action: (close) => close() },
					],
				});
			};

			const showCustomDialog = (): void => {
				const dlgBody = document.createElement('div');
				dlgBody.style.display = 'flex';
				dlgBody.style.flexDirection = 'column';
				dlgBody.style.gap = '6px';

				const makeNumRow = (label: string, val: number, min: number, max: number): HTMLInputElement => {
					const r = document.createElement('div');
					r.className = 'w32-row';
					const l = document.createElement('label');
					l.className = 'w32-field-label';
					l.textContent = label;
					const inp = document.createElement('input');
					inp.type = 'number';
					inp.className = 'w32-input';
					inp.style.width = '76px';
					inp.min = String(min);
					inp.max = String(max);
					inp.value = String(val);
					r.append(l, inp);
					dlgBody.appendChild(r);
					return inp;
				};

				const hInput = makeNumRow('Height:', rows, 9, 24);
				const wInput = makeNumRow('Width:', cols, 9, 30);
				const mInput = makeNumRow('Mines:', mineCount, 10, 668);

				showWin32Dialog(root, {
					title: 'Custom Field',
					width: 240,
					body: dlgBody,
					buttons: [
						{
							label: 'OK',
							isDefault: true,
							action: (close) => {
								const nextR = Math.max(9, Math.min(24, parseInt(hInput.value, 10) || 9));
								const nextC = Math.max(9, Math.min(30, parseInt(wInput.value, 10) || 9));
								const maxMines = Math.max(10, (nextR - 1) * (nextC - 1));
								const nextM = Math.max(10, Math.min(maxMines, parseInt(mInput.value, 10) || 10));
								difficulty = 'custom';
								rows = nextR;
								cols = nextC;
								mineCount = nextM;
								close();
								resetGame(true);
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const resetGame = (resizeWindow = false): void => {
				stopTimer();
				status = 'ready';
				elapsed = 0;
				pressedButtons = 0;
				chordOrigin = null;
				board = Array.from({ length: cols * rows }, () => ({
					mine: false,
					revealed: false,
					mark: 'none',
					adjacent: 0,
					exploded: false,
					wrongFlag: false,
				}));

				grid.style.gridTemplateColumns = `repeat(${cols}, 20px)`;
				grid.innerHTML = '';
				cellEls = [];

				for (let i = 0; i < board.length; i++) {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'w32-mine-cell';
					btn.addEventListener('contextmenu', (ev) => ev.preventDefault());

					btn.addEventListener('mousedown', (ev) => {
						if (status === 'won' || status === 'lost') return;
						pressedButtons = ev.buttons;
						const isChord = ev.button === 1 || (ev.buttons & 3) === 3;
						if (isChord) {
							chordOrigin = i;
							clearPressedPreview();
							for (const n of [i, ...neighborsOf(i)]) {
								if (!board[n].revealed && board[n].mark !== 'flag') {
									cellEls[n]?.classList.add('pressed');
								}
							}
							updateSmiley(true);
						} else if (ev.button === 0) {
							if (!board[i].revealed && board[i].mark !== 'flag') {
								btn.classList.add('pressed');
							}
							updateSmiley(true);
						} else if (ev.button === 2) {
							cycleMark(i);
						}
					});

					btn.addEventListener('mouseup', (ev) => {
						if (status === 'won' || status === 'lost') return;
						clearPressedPreview();
						if (chordOrigin !== null) {
							const target = chordOrigin;
							chordOrigin = null;
							chordReveal(target);
						} else if (ev.button === 0 && (pressedButtons & 2) === 0) {
							revealCell(i);
						}
						pressedButtons = ev.buttons;
						updateSmiley(false);
					});

					cellEls.push(btn);
					grid.appendChild(btn);
				}

				renderLedValue(mineLed, mineCount);
				renderLedValue(timeLed, 0);
				updateSmiley(false);

				if (resizeWindow) {
					const sz = calcWindowSize(cols, rows);
					w.setSize(sz.width, sz.height);
				}
			};

			const selectPreset = (key: Exclude<DifficultyKey, 'custom'>): void => {
				difficulty = key;
				cols = PRESETS[key].cols;
				rows = PRESETS[key].rows;
				mineCount = PRESETS[key].mines;
				resetGame(true);
			};

			smileyBtn.addEventListener('click', () => resetGame(false));

			const onGlobalMouseUp = (): void => {
				if (pressedButtons !== 0 || chordOrigin !== null) {
					pressedButtons = 0;
					chordOrigin = null;
					clearPressedPreview();
					updateSmiley(false);
				}
			};
			window.addEventListener('mouseup', onGlobalMouseUp);

			const onKeyDown = (ev: KeyboardEvent): void => {
				if (ev.key === 'F2') {
					ev.preventDefault();
					resetGame(false);
				}
			};
			root.addEventListener('keydown', onKeyDown);

			const menuBar = createWin32MenuBar(
				[
					{
						label: '&Game',
						items: [
							{ label: 'New', accel: 'F2', action: () => resetGame(false) },
							{ separator: true },
							{ label: 'Beginner', checked: () => difficulty === 'beginner', action: () => selectPreset('beginner') },
							{ label: 'Intermediate', checked: () => difficulty === 'intermediate', action: () => selectPreset('intermediate') },
							{ label: 'Expert', checked: () => difficulty === 'expert', action: () => selectPreset('expert') },
							{ label: 'Custom...', checked: () => difficulty === 'custom', action: showCustomDialog },
							{ separator: true },
							{
								label: 'Marks (?)',
								checked: () => marksEnabled,
								action: () => {
									marksEnabled = !marksEnabled;
								},
							},
							{ separator: true },
							{ label: 'Best Times...', action: showBestTimesDialog },
							{ separator: true },
							{ label: 'Exit', action: () => w.close() },
						],
					},
					{
						label: '&Help',
						items: [
							{
								label: 'About Minesweeper',
								action: () => {
									showWin32MessageBox(
										root,
										'About Minesweeper',
										'LiberNT / ReactOS Minesweeper (winmine)\nPorted to TypeScript for vibeOS\n\nLeft click: reveal\nRight click: flag / question mark\nMiddle click or Left+Right: chord reveal',
									);
								},
							},
						],
					},
				],
				root,
			);

			root.append(menuBar.element, body);
			w.content.appendChild(root);
			resetGame(false);

			return () => {
				stopTimer();
				menuBar.destroy();
				window.removeEventListener('mouseup', onGlobalMouseUp);
				root.removeEventListener('keydown', onKeyDown);
			};
		},
	});
}
