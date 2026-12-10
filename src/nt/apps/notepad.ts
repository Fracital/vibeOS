// Faithful TypeScript port of ReactOS / LiberOS Notepad (base/applications/notepad/).
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import { NtObjectManager } from '../objectManager';
import type { NtFsLike } from '../types';
import {
	WIN32_ICONS,
	createWin32MenuBar,
	loadNtRuntime,
	showWin32Dialog,
	showWin32MessageBox,
} from './win32Chrome';

interface NotepadState {
	posixPath: string | null;
	dirty: boolean;
	wordWrap: boolean;
	showStatusBar: boolean;
	fontFamily: string;
	fontSize: number;
	lastFindQuery: string;
	lastFindMatchCase: boolean;
	lastFindDirection: 'down' | 'up';
	undoStack: string[];
	savedSnapshot: string;
}

function formatNotepadTimeDate(now = new Date()): string {
	const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	const date = now.toLocaleDateString();
	return `${time} ${date}`;
}

function basenameOf(path: string): string {
	const clean = path.replace(/\\/g, '/').replace(/\/+$/, '');
	const idx = clean.lastIndexOf('/');
	return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function dirnameOf(path: string): string {
	const clean = path.replace(/\\/g, '/').replace(/\/+$/, '');
	const idx = clean.lastIndexOf('/');
	return idx <= 0 ? '/' : clean.slice(0, idx);
}

export function openNotepad(desktop: DesktopAPI, initialPath?: string): DesktopWindow {
	let fsRef: NtFsLike | null = null;
	let objectManager = new NtObjectManager();
	let forceClosing = false;

	const state: NotepadState = {
		posixPath: null,
		dirty: false,
		wordWrap: false,
		showStatusBar: true,
		fontFamily: "'Lucida Console', 'DejaVu Sans Mono', 'Courier New', monospace",
		fontSize: 13,
		lastFindQuery: '',
		lastFindMatchCase: false,
		lastFindDirection: 'down',
		undoStack: [''],
		savedSnapshot: '',
	};

	const win = desktop.openWindow({
		title: 'Untitled - Notepad',
		appId: 'wine-notepad',
		icon: WIN32_ICONS.notepad,
		width: 640,
		height: 460,
		minWidth: 320,
		minHeight: 220,
		beforeClose: () => {
			if (forceClosing || !state.dirty) return true;
			promptUnsavedChanges(() => {
				forceClosing = true;
				win.close();
			});
			return false;
		},
		render: (w) => {
			const root = document.createElement('div');
			root.className = 'w32-root w32-notepad';

			const editor = document.createElement('textarea');
			editor.className = 'w32-notepad-editor nowrap';
			editor.spellcheck = false;

			const statusBar = document.createElement('div');
			statusBar.className = 'w32-statusbar';
			const statusPos = document.createElement('div');
			statusPos.className = 'w32-status-pane';
			statusPos.style.minWidth = '95px';
			statusPos.textContent = 'Ln 1, Col 1';
			const statusPath = document.createElement('div');
			statusPath.className = 'w32-status-pane grow';
			statusPath.textContent = '';
			const statusEnc = document.createElement('div');
			statusEnc.className = 'w32-status-pane';
			statusEnc.style.minWidth = '54px';
			statusEnc.textContent = 'UTF-8';
			statusBar.append(statusPos, statusPath, statusEnc);

			const updateTitle = (): void => {
				const name = state.posixPath ? basenameOf(state.posixPath) : 'Untitled';
				w.setTitle(`${state.dirty ? '*' : ''}${name} - Notepad`);
				statusPath.textContent = state.posixPath
					? objectManager.posixToWindows(state.posixPath)
					: 'Untitled';
			};

			const updateCursorStatus = (): void => {
				const pos = editor.selectionStart ?? 0;
				const before = editor.value.slice(0, pos);
				const lines = before.split('\n');
				const ln = lines.length;
				const col = lines[lines.length - 1].length + 1;
				statusPos.textContent = `Ln ${ln}, Col ${col}`;
			};

			const applyEditorPrefs = (): void => {
				editor.className = `w32-notepad-editor ${state.wordWrap ? 'wrap' : 'nowrap'}`;
				editor.style.fontFamily = state.fontFamily;
				editor.style.fontSize = `${state.fontSize}px`;
				statusBar.style.display = state.showStatusBar ? 'flex' : 'none';
			};

			const pushUndo = (value: string): void => {
				const last = state.undoStack[state.undoStack.length - 1];
				if (last !== value) {
					state.undoStack.push(value);
					if (state.undoStack.length > 64) state.undoStack.shift();
				}
			};

			const setDirty = (dirty: boolean): void => {
				if (state.dirty !== dirty) {
					state.dirty = dirty;
					updateTitle();
				}
			};

			const loadPosixFile = async (inputPath: string): Promise<void> => {
				if (!fsRef) {
					showWin32MessageBox(root, 'Notepad', 'Virtual filesystem is not ready yet.');
					return;
				}
				const posix = objectManager.windowsToPosix(inputPath);
				try {
					const exists = await fsRef.exists(posix);
					if (!exists) {
						showWin32MessageBox(
							root,
							'Notepad',
							`Cannot find the ${objectManager.posixToWindows(posix)} file.`,
						);
						return;
					}
					let content = await fsRef.readFile(posix);
					let autoLogged = false;
					// Authentic Windows/ReactOS Notepad .LOG header behavior
					if (content.startsWith('.LOG\n') || content.startsWith('.LOG\r\n') || content === '.LOG') {
						const sep = content.endsWith('\n') || content.length === 0 ? '' : '\n';
						content = `${content}${sep}${formatNotepadTimeDate()}\n`;
						autoLogged = true;
					}
					editor.value = content;
					state.posixPath = posix;
					state.savedSnapshot = autoLogged ? '' : content;
					state.dirty = autoLogged;
					state.undoStack = [content];
					updateTitle();
					if (autoLogged) {
						editor.selectionStart = editor.selectionEnd = content.length;
					} else {
						editor.selectionStart = editor.selectionEnd = 0;
					}
					updateCursorStatus();
					editor.focus();
				} catch (err) {
					showWin32MessageBox(
						root,
						'Notepad',
						`Unable to open file:\n${err instanceof Error ? err.message : String(err)}`,
					);
				}
			};

			const saveToPosixPath = async (targetPath: string): Promise<boolean> => {
				if (!fsRef) {
					showWin32MessageBox(root, 'Notepad', 'Virtual filesystem is not ready yet.');
					return false;
				}
				const posix = objectManager.windowsToPosix(targetPath);
				try {
					const parent = dirnameOf(posix);
					if (parent && parent !== '/' && !(await fsRef.exists(parent))) {
						await fsRef.mkdir(parent, { recursive: true });
					}
					await fsRef.writeFile(posix, editor.value);
					state.posixPath = posix;
					state.savedSnapshot = editor.value;
					state.dirty = false;
					updateTitle();
					statusPath.textContent = `Saved ${objectManager.posixToWindows(posix)}`;
					return true;
				} catch (err) {
					showWin32MessageBox(
						root,
						'Notepad',
						`Unable to save file:\n${err instanceof Error ? err.message : String(err)}`,
					);
					return false;
				}
			};

			const showFileDialog = (mode: 'open' | 'save', afterSave?: () => void): void => {
				const body = document.createElement('div');
				body.style.display = 'flex';
				body.style.flexDirection = 'column';
				body.style.gap = '6px';

				let currentDir = state.posixPath
					? dirnameOf(state.posixPath)
					: `${objectManager.prefix}/drive_c/Users/user/Documents`;

				const dirRow = document.createElement('div');
				dirRow.className = 'w32-row';
				const dirLabel = document.createElement('span');
				dirLabel.textContent = 'Look in:';
				const dirInput = document.createElement('input');
				dirInput.type = 'text';
				dirInput.className = 'w32-input';
				dirInput.style.flex = '1';
				dirInput.value = objectManager.posixToWindows(currentDir);
				const upBtn = document.createElement('button');
				upBtn.type = 'button';
				upBtn.className = 'w32-btn';
				upBtn.style.minWidth = '42px';
				upBtn.textContent = 'Up';
				dirRow.append(dirLabel, dirInput, upBtn);

				const list = document.createElement('div');
				list.className = 'w32-file-list w32-sunken';

				const fileRow = document.createElement('div');
				fileRow.className = 'w32-row';
				const fileLabel = document.createElement('span');
				fileLabel.textContent = 'File name:';
				const fileInput = document.createElement('input');
				fileInput.type = 'text';
				fileInput.className = 'w32-input';
				fileInput.style.flex = '1';
				fileInput.value =
					mode === 'save'
						? state.posixPath
							? basenameOf(state.posixPath)
							: 'Untitled.txt'
						: '';
				fileRow.append(fileLabel, fileInput);

				body.append(dirRow, list, fileRow);

				const refreshDir = async (dirPosix: string): Promise<void> => {
					currentDir = dirPosix;
					dirInput.value = objectManager.posixToWindows(currentDir);
					list.innerHTML = '';
					if (!fsRef) {
						const empty = document.createElement('div');
						empty.style.padding = '6px';
						empty.textContent = '(Filesystem unavailable)';
						list.appendChild(empty);
						return;
					}
					try {
						if (!(await fsRef.exists(currentDir))) {
							await fsRef.mkdir(currentDir, { recursive: true });
						}
						const names = await fsRef.readdir(currentDir);
						const entries: Array<{ name: string; isDir: boolean }> = [];
						for (const name of names) {
							const child = currentDir === '/' ? `/${name}` : `${currentDir}/${name}`;
							let isDir = false;
							try {
								const st = await fsRef.stat(child);
								isDir = st.isDirectory;
							} catch {
								isDir = false;
							}
							entries.push({ name, isDir });
						}
						entries.sort((a, b) => {
							if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
							return a.name.localeCompare(b.name);
						});
						for (const entry of entries) {
							const row = document.createElement('div');
							row.className = 'w32-file-row';
							row.textContent = `${entry.isDir ? '[DIR] ' : '      '}${entry.name}`;
							row.addEventListener('click', () => {
								list.querySelectorAll('.w32-file-row').forEach((el) => el.classList.remove('selected'));
								row.classList.add('selected');
								if (!entry.isDir) {
									fileInput.value = entry.name;
								}
							});
							row.addEventListener('dblclick', () => {
								if (entry.isDir) {
									const next = currentDir === '/' ? `/${entry.name}` : `${currentDir}/${entry.name}`;
									void refreshDir(next);
								} else {
									fileInput.value = entry.name;
									void submit();
								}
							});
							list.appendChild(row);
						}
						if (entries.length === 0) {
							const empty = document.createElement('div');
							empty.style.padding = '6px';
							empty.style.color = '#666666';
							empty.textContent = '(Empty folder)';
							list.appendChild(empty);
						}
					} catch {
						const errDiv = document.createElement('div');
						errDiv.style.padding = '6px';
						errDiv.textContent = '(Unable to read directory)';
						list.appendChild(errDiv);
					}
				};

				upBtn.addEventListener('click', () => {
					void refreshDir(dirnameOf(currentDir));
				});

				dirInput.addEventListener('keydown', (ev) => {
					if (ev.key === 'Enter') {
						ev.preventDefault();
						ev.stopPropagation();
						void refreshDir(objectManager.windowsToPosix(dirInput.value, currentDir));
					}
				});

				let closeDialog: () => void = () => {};
				const submit = async (): Promise<void> => {
					const raw = fileInput.value.trim();
					if (!raw) return;
					const resolved =
						/^[A-Za-z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')
							? objectManager.windowsToPosix(raw, currentDir)
							: currentDir === '/'
								? `/${raw}`
								: `${currentDir}/${raw}`;
					closeDialog();
					if (mode === 'open') {
						await loadPosixFile(resolved);
					} else {
						const ok = await saveToPosixPath(resolved);
						if (ok) afterSave?.();
					}
				};

				closeDialog = showWin32Dialog(root, {
					title: mode === 'open' ? 'Open' : 'Save As',
					width: 400,
					body,
					buttons: [
						{
							label: mode === 'open' ? 'Open' : 'Save',
							isDefault: true,
							action: () => {
								void submit();
							},
						},
						{
							label: 'Cancel',
							action: (close) => close(),
						},
					],
				});

				void refreshDir(currentDir);
			};

			const saveCurrent = (afterSave?: () => void): void => {
				if (state.posixPath) {
					void saveToPosixPath(state.posixPath).then((ok) => {
						if (ok) afterSave?.();
					});
				} else {
					showFileDialog('save', afterSave);
				}
			};

			const doNew = (): void => {
				const reset = (): void => {
					editor.value = '';
					state.posixPath = null;
					state.savedSnapshot = '';
					state.dirty = false;
					state.undoStack = [''];
					updateTitle();
					updateCursorStatus();
					editor.focus();
				};
				if (state.dirty) {
					promptUnsavedChanges(reset);
				} else {
					reset();
				}
			};

			const doOpen = (): void => {
				const proceed = (): void => showFileDialog('open');
				if (state.dirty) {
					promptUnsavedChanges(proceed);
				} else {
					proceed();
				}
			};

			const findNext = (query = state.lastFindQuery, matchCase = state.lastFindMatchCase, dir = state.lastFindDirection): boolean => {
				if (!query) {
					showFindDialog();
					return false;
				}
				state.lastFindQuery = query;
				state.lastFindMatchCase = matchCase;
				state.lastFindDirection = dir;

				const hay = matchCase ? editor.value : editor.value.toLowerCase();
				const needle = matchCase ? query : query.toLowerCase();
				let idx = -1;
				if (dir === 'down') {
					const start = editor.selectionEnd ?? 0;
					idx = hay.indexOf(needle, start);
					if (idx < 0) idx = hay.indexOf(needle, 0);
				} else {
					const start = Math.max(0, (editor.selectionStart ?? 0) - 1);
					idx = hay.lastIndexOf(needle, start);
					if (idx < 0) idx = hay.lastIndexOf(needle);
				}
				if (idx < 0) {
					showWin32MessageBox(root, 'Notepad', `Cannot find "${query}"`);
					return false;
				}
				editor.focus();
				editor.setSelectionRange(idx, idx + query.length);
				updateCursorStatus();
				return true;
			};

			const showFindDialog = (): void => {
				const body = document.createElement('div');
				body.style.display = 'flex';
				body.style.flexDirection = 'column';
				body.style.gap = '8px';

				const row = document.createElement('div');
				row.className = 'w32-row';
				const lbl = document.createElement('label');
				lbl.className = 'w32-field-label';
				lbl.textContent = 'Find what:';
				const input = document.createElement('input');
				input.type = 'text';
				input.className = 'w32-input';
				input.style.flex = '1';
				input.value = state.lastFindQuery;
				row.append(lbl, input);

				const opts = document.createElement('div');
				opts.className = 'w32-row';
				const caseLbl = document.createElement('label');
				const caseCb = document.createElement('input');
				caseCb.type = 'checkbox';
				caseCb.checked = state.lastFindMatchCase;
				caseLbl.append(caseCb, ' Match case');

				const dirLbl = document.createElement('label');
				dirLbl.style.marginLeft = 'auto';
				const dirSelect = document.createElement('select');
				dirSelect.className = 'w32-select';
				dirSelect.innerHTML = '<option value="down">Down</option><option value="up">Up</option>';
				dirSelect.value = state.lastFindDirection;
				dirLbl.append('Direction: ', dirSelect);
				opts.append(caseLbl, dirLbl);

				body.append(row, opts);

				showWin32Dialog(root, {
					title: 'Find',
					width: 340,
					body,
					buttons: [
						{
							label: 'Find Next',
							isDefault: true,
							action: () => {
								findNext(input.value, caseCb.checked, dirSelect.value as 'down' | 'up');
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const showReplaceDialog = (): void => {
				const body = document.createElement('div');
				body.style.display = 'flex';
				body.style.flexDirection = 'column';
				body.style.gap = '8px';

				const findRow = document.createElement('div');
				findRow.className = 'w32-row';
				const findLbl = document.createElement('label');
				findLbl.className = 'w32-field-label';
				findLbl.textContent = 'Find what:';
				const findInput = document.createElement('input');
				findInput.type = 'text';
				findInput.className = 'w32-input';
				findInput.style.flex = '1';
				findInput.value = state.lastFindQuery;
				findRow.append(findLbl, findInput);

				const repRow = document.createElement('div');
				repRow.className = 'w32-row';
				const repLbl = document.createElement('label');
				repLbl.className = 'w32-field-label';
				repLbl.textContent = 'Replace with:';
				const repInput = document.createElement('input');
				repInput.type = 'text';
				repInput.className = 'w32-input';
				repInput.style.flex = '1';
				repRow.append(repLbl, repInput);

				const caseLbl = document.createElement('label');
				const caseCb = document.createElement('input');
				caseCb.type = 'checkbox';
				caseCb.checked = state.lastFindMatchCase;
				caseLbl.append(caseCb, ' Match case');

				body.append(findRow, repRow, caseLbl);

				showWin32Dialog(root, {
					title: 'Replace',
					width: 360,
					body,
					buttons: [
						{
							label: 'Find Next',
							isDefault: true,
							action: () => {
								findNext(findInput.value, caseCb.checked, 'down');
							},
						},
						{
							label: 'Replace',
							action: () => {
								const query = findInput.value;
								if (!query) return;
								const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd);
								const matches = caseCb.checked
									? sel === query
									: sel.toLowerCase() === query.toLowerCase();
								if (matches) {
									pushUndo(editor.value);
									const start = editor.selectionStart;
									editor.setRangeText(repInput.value, start, editor.selectionEnd, 'end');
									setDirty(true);
									updateCursorStatus();
								}
								findNext(query, caseCb.checked, 'down');
							},
						},
						{
							label: 'Replace All',
							action: () => {
								const query = findInput.value;
								if (!query) return;
								pushUndo(editor.value);
								const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
								const re = new RegExp(escaped, caseCb.checked ? 'g' : 'gi');
								const nextVal = editor.value.replace(re, repInput.value);
								if (nextVal !== editor.value) {
									editor.value = nextVal;
									setDirty(true);
									updateCursorStatus();
								}
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const showGoToDialog = (): void => {
				const body = document.createElement('div');
				const row = document.createElement('div');
				row.className = 'w32-row';
				const lbl = document.createElement('label');
				lbl.textContent = 'Line number:';
				const input = document.createElement('input');
				input.type = 'number';
				input.min = '1';
				input.className = 'w32-input';
				input.style.flex = '1';
				input.value = '1';
				row.append(lbl, input);
				body.appendChild(row);

				showWin32Dialog(root, {
					title: 'Go To Line',
					width: 260,
					body,
					buttons: [
						{
							label: 'Go To',
							isDefault: true,
							action: (close) => {
								const targetLine = Math.max(1, parseInt(input.value, 10) || 1);
								const lines = editor.value.split('\n');
								if (targetLine > lines.length) {
									showWin32MessageBox(root, 'Notepad - Goto Line', 'The line number is beyond the total number of lines.');
									return;
								}
								let offset = 0;
								for (let i = 0; i < targetLine - 1; i++) {
									offset += lines[i].length + 1;
								}
								close();
								editor.focus();
								editor.setSelectionRange(offset, offset);
								updateCursorStatus();
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const showFontDialog = (): void => {
				const body = document.createElement('div');
				body.style.display = 'flex';
				body.style.flexDirection = 'column';
				body.style.gap = '8px';

				const famRow = document.createElement('div');
				famRow.className = 'w32-row';
				const famLbl = document.createElement('label');
				famLbl.className = 'w32-field-label';
				famLbl.textContent = 'Font:';
				const famSel = document.createElement('select');
				famSel.className = 'w32-select';
				famSel.style.flex = '1';
				const fonts: Array<[string, string]> = [
					['Lucida Console', "'Lucida Console', 'DejaVu Sans Mono', 'Courier New', monospace"],
					['Courier New', "'Courier New', monospace"],
					['Tahoma', "Tahoma, 'Noto Sans', sans-serif"],
					['Segoe UI', "'Segoe UI', Tahoma, sans-serif"],
				];
				for (const [label, value] of fonts) {
					const opt = document.createElement('option');
					opt.value = value;
					opt.textContent = label;
					famSel.appendChild(opt);
				}
				famSel.value = state.fontFamily;
				famRow.append(famLbl, famSel);

				const sizeRow = document.createElement('div');
				sizeRow.className = 'w32-row';
				const sizeLbl = document.createElement('label');
				sizeLbl.className = 'w32-field-label';
				sizeLbl.textContent = 'Size:';
				const sizeSel = document.createElement('select');
				sizeSel.className = 'w32-select';
				for (const sz of [10, 11, 12, 13, 14, 16, 18, 20, 24]) {
					const opt = document.createElement('option');
					opt.value = String(sz);
					opt.textContent = `${sz} px`;
					sizeSel.appendChild(opt);
				}
				sizeSel.value = String(state.fontSize);
				sizeRow.append(sizeLbl, sizeSel);

				body.append(famRow, sizeRow);

				showWin32Dialog(root, {
					title: 'Font',
					width: 300,
					body,
					buttons: [
						{
							label: 'OK',
							isDefault: true,
							action: (close) => {
								state.fontFamily = famSel.value;
								state.fontSize = parseInt(sizeSel.value, 10) || 13;
								applyEditorPrefs();
								close();
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const insertTimeDate = (): void => {
				pushUndo(editor.value);
				const stamp = formatNotepadTimeDate();
				editor.focus();
				editor.setRangeText(stamp, editor.selectionStart, editor.selectionEnd, 'end');
				setDirty(true);
				updateCursorStatus();
			};

			const doUndo = (): void => {
				if (state.undoStack.length > 1) {
					state.undoStack.pop();
					const prev = state.undoStack[state.undoStack.length - 1] ?? '';
					editor.value = prev;
					setDirty(prev !== state.savedSnapshot);
					updateCursorStatus();
				}
			};

			const doCopy = (): void => {
				const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd);
				if (sel && navigator.clipboard) {
					void navigator.clipboard.writeText(sel).catch(() => {});
				}
			};

			const doCut = (): void => {
				const start = editor.selectionStart;
				const end = editor.selectionEnd;
				if (start === end) return;
				doCopy();
				pushUndo(editor.value);
				editor.setRangeText('', start, end, 'start');
				setDirty(true);
				updateCursorStatus();
			};

			const doPaste = (): void => {
				if (!navigator.clipboard) return;
				void navigator.clipboard
					.readText()
					.then((text) => {
						if (!text) return;
						pushUndo(editor.value);
						editor.focus();
						editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, 'end');
						setDirty(true);
						updateCursorStatus();
					})
					.catch(() => {});
			};

			const doDelete = (): void => {
				const start = editor.selectionStart;
				const end = editor.selectionEnd;
				if (start === end) return;
				pushUndo(editor.value);
				editor.setRangeText('', start, end, 'start');
				setDirty(true);
				updateCursorStatus();
			};

			const promptUnsavedChanges = (onProceed: () => void): void => {
				const name = state.posixPath ? objectManager.posixToWindows(state.posixPath) : 'Untitled';
				const body = document.createElement('div');
				body.textContent = `Do you want to save changes to ${name}?`;
				showWin32Dialog(root, {
					title: 'Notepad',
					width: 340,
					body,
					buttons: [
						{
							label: 'Save',
							isDefault: true,
							action: (close) => {
								close();
								saveCurrent(onProceed);
							},
						},
						{
							label: "Don't Save",
							action: (close) => {
								close();
								onProceed();
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			// Bind promptUnsavedChanges for beforeClose closure
			promptUnsavedChangesRef = promptUnsavedChanges;

			const menuBar = createWin32MenuBar(
				[
					{
						label: '&File',
						items: [
							{ label: 'New', accel: 'Ctrl+N', action: doNew },
							{ label: 'Open...', accel: 'Ctrl+O', action: doOpen },
							{ label: 'Save', accel: 'Ctrl+S', action: () => saveCurrent() },
							{ label: 'Save As...', action: () => showFileDialog('save') },
							{ separator: true },
							{
								label: 'Exit',
								action: () => w.close(),
							},
						],
					},
					{
						label: '&Edit',
						items: [
							{ label: 'Undo', accel: 'Ctrl+Z', disabled: () => state.undoStack.length <= 1, action: doUndo },
							{ separator: true },
							{ label: 'Cut', accel: 'Ctrl+X', disabled: () => editor.selectionStart === editor.selectionEnd, action: doCut },
							{ label: 'Copy', accel: 'Ctrl+C', disabled: () => editor.selectionStart === editor.selectionEnd, action: doCopy },
							{ label: 'Paste', accel: 'Ctrl+V', action: doPaste },
							{ label: 'Delete', accel: 'Del', disabled: () => editor.selectionStart === editor.selectionEnd, action: doDelete },
							{ separator: true },
							{ label: 'Find...', accel: 'Ctrl+F', action: showFindDialog },
							{ label: 'Find Next', accel: 'F3', action: () => void findNext() },
							{ label: 'Replace...', accel: 'Ctrl+H', action: showReplaceDialog },
							{ label: 'Go To...', accel: 'Ctrl+G', action: showGoToDialog },
							{ separator: true },
							{
								label: 'Select All',
								accel: 'Ctrl+A',
								action: () => {
									editor.focus();
									editor.select();
									updateCursorStatus();
								},
							},
							{ label: 'Time/Date', accel: 'F5', action: insertTimeDate },
						],
					},
					{
						label: 'F&ormat',
						items: [
							{
								label: 'Word Wrap',
								checked: () => state.wordWrap,
								action: () => {
									state.wordWrap = !state.wordWrap;
									applyEditorPrefs();
								},
							},
							{ label: 'Font...', action: showFontDialog },
						],
					},
					{
						label: '&View',
						items: [
							{
								label: 'Status Bar',
								checked: () => state.showStatusBar,
								action: () => {
									state.showStatusBar = !state.showStatusBar;
									applyEditorPrefs();
								},
							},
						],
					},
					{
						label: '&Help',
						items: [
							{
								label: 'About Notepad',
								action: () => {
									showWin32MessageBox(
										root,
										'About Notepad',
										'LiberNT / ReactOS Notepad\nPorted to TypeScript for vibeOS\n\nSupports Windows (C:\\...) and POSIX VFS paths, .LOG auto-timestamps, Find/Replace, and Go To Line.',
									);
								},
							},
						],
					},
				],
				root,
			);

			editor.addEventListener('input', () => {
				pushUndo(editor.value);
				setDirty(editor.value !== state.savedSnapshot);
				updateCursorStatus();
			});
			editor.addEventListener('click', updateCursorStatus);
			editor.addEventListener('keyup', updateCursorStatus);
			editor.addEventListener('select', updateCursorStatus);

			const onKeyDown = (ev: KeyboardEvent): void => {
				if (ev.ctrlKey && !ev.altKey) {
					const k = ev.key.toLowerCase();
					if (k === 'n') {
						ev.preventDefault();
						doNew();
					} else if (k === 'o') {
						ev.preventDefault();
						doOpen();
					} else if (k === 's') {
						ev.preventDefault();
						saveCurrent();
					} else if (k === 'f') {
						ev.preventDefault();
						showFindDialog();
					} else if (k === 'h') {
						ev.preventDefault();
						showReplaceDialog();
					} else if (k === 'g') {
						ev.preventDefault();
						showGoToDialog();
					}
				} else if (ev.key === 'F3') {
					ev.preventDefault();
					void findNext();
				} else if (ev.key === 'F5') {
					ev.preventDefault();
					insertTimeDate();
				}
			};
			root.addEventListener('keydown', onKeyDown);

			root.append(menuBar.element, editor, statusBar);
			w.content.appendChild(root);
			applyEditorPrefs();
			updateTitle();

			void loadNtRuntime().then((rt) => {
				fsRef = rt.fs;
				objectManager = rt.objectManager;
				if (initialPath) {
					void loadPosixFile(initialPath);
				} else {
					updateTitle();
				}
			});

			return () => {
				menuBar.destroy();
				root.removeEventListener('keydown', onKeyDown);
			};
		},
	});

	let promptUnsavedChangesRef: ((onProceed: () => void) => void) | null = null;
	function promptUnsavedChanges(onProceed: () => void): void {
		if (promptUnsavedChangesRef) {
			promptUnsavedChangesRef(onProceed);
		} else {
			onProceed();
		}
	}

	return win;
}
