// Windows XP HTML Help Viewer (hh.exe / hhctrl.ocx) for vibeOS Win32 HLE apps.
// Provides a 1:1 Windows XP HTML Help window (Hide/Show, Back, Forward, Print toolbar,
// Contents/Index/Search navigation pane with resizable splitter, and XP-styled topic viewport)
// backed by a catalog of Windows XP Help documentation books.

import type { DesktopAPI, DesktopWindow } from '../../dom/types';

export interface HelpTopic {
	id: string;
	title: string;
	html: string;
	keywords?: readonly string[];
}

export interface HelpTocNode {
	title: string;
	topicId?: string;
	children?: readonly HelpTocNode[];
}

export interface HelpIndexEntry {
	keyword: string;
	topicId: string;
}

export interface HelpBook {
	id: string;
	windowTitle: string;
	defaultTopicId: string;
	toc: readonly HelpTocNode[];
	topics: Readonly<Record<string, HelpTopic>>;
	index: readonly HelpIndexEntry[];
}

export interface HelpSearchResult {
	topicId: string;
	title: string;
	score: number;
}

const HH_CLOSE_ALL = 0x0012;
const HELP_QUIT = 0x0002;
const STYLE_ELEMENT_ID = 'vo-hh-viewer-styles';

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function stripHtml(html: string): string {
	return html
		.replace(/<[^>]+>/g, ' ')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/\s+/g, ' ')
		.trim();
}

export function normalizeHelpFileKey(helpFile: string): string {
	const cleaned = (helpFile || '')
		.trim()
		.replace(/::.*$/, '')
		.replace(/>.*$/, '');
	const base = (cleaned.split(/[\\/]/).pop() || '')
		.replace(/\.(chm|hlp)$/i, '')
		.toLowerCase();
	const aliases: Record<string, string> = {
		calculator: 'calc',
		minesweeper: 'winmine',
		solitaire: 'sol',
		hearts: 'mshearts',
		spacecadet: 'pinball',
		paint: 'mspaint',
		pbrush: 'mspaint',
		write: 'wordpad',
		taskmanager: 'taskmgr',
		registry: 'regedit',
		sndvol: 'sndvol32',
		clipbook: 'clipbrd',
		mplayer: 'mplay32',
		directx: 'dxdiag',
	};
	return aliases[base] ?? base;
}

// ---------------------------------------------------------------------------
// Authentic Windows XP Help Book Catalog
// ---------------------------------------------------------------------------

const HELP_BOOKS: Record<string, HelpBook> = {
	calc: {
		id: 'calc',
		windowTitle: 'Calculator',
		defaultTopicId: 'calc_overview',
		toc: [
			{
				title: 'Calculator',
				topicId: 'calc_overview',
				children: [
					{ title: 'Calculator overview', topicId: 'calc_overview' },
					{ title: 'Perform a simple calculation', topicId: 'calc_simple' },
					{ title: 'Perform a scientific calculation', topicId: 'calc_scientific' },
					{ title: 'Convert a value to another number system', topicId: 'calc_numsys' },
					{ title: 'Perform a statistical calculation', topicId: 'calc_stats' },
					{ title: 'Use memory in Calculator', topicId: 'calc_memory' },
					{ title: 'Copy and paste numbers', topicId: 'calc_clipboard' },
					{ title: 'Keyboard shortcuts for Calculator', topicId: 'calc_shortcuts' },
				],
			},
		],
		topics: {
			calc_overview: {
				id: 'calc_overview',
				title: 'Calculator overview',
				keywords: ['overview', 'standard', 'scientific', 'arithmetic', 'view'],
				html: `
					<h1>Calculator overview</h1>
					<p>You can use Calculator to perform any of the standard operations for which you would normally use a handheld calculator. Calculator performs basic arithmetic, such as addition and subtraction, as well as functions found on a scientific calculator, such as logarithms and factorials.</p>
					<h2>Choosing a view</h2>
					<ul>
						<li>To perform basic arithmetic, on the <b>View</b> menu, click <b>Standard</b>. See <a href="#calc_simple">Perform a simple calculation</a>.</li>
						<li>To perform trigonometric, logarithmic, statistical, or number-system calculations, on the <b>View</b> menu, click <b>Scientific</b>. See <a href="#calc_scientific">Perform a scientific calculation</a>.</li>
						<li>To display commas or decimal grouping in long numbers, on the <b>View</b> menu, click <b>Digit grouping</b>.</li>
					</ul>
					<div class="hh-note"><b>Note</b><br>You can use your keyboard or mouse to enter numbers and operators. For a full list of keys, see <a href="#calc_shortcuts">Keyboard shortcuts for Calculator</a>.</div>
				`,
			},
			calc_simple: {
				id: 'calc_simple',
				title: 'Perform a simple calculation',
				keywords: ['addition', 'subtraction', 'multiplication', 'division', 'square root', 'percent'],
				html: `
					<h1>Perform a simple calculation</h1>
					<ol>
						<li>Enter the first number in the calculation.</li>
						<li>Click <b>+</b> to add, <b>-</b> to subtract, <b>*</b> to multiply, or <b>/</b> to divide.</li>
						<li>Enter the next number in the calculation.</li>
						<li>Enter any remaining operators and numbers.</li>
						<li>Click <b>=</b> (or press <kbd>Enter</kbd>).</li>
					</ol>
					<h2>Other Standard buttons</h2>
					<ul>
						<li><b>sqrt</b> calculates the square root of the displayed number.</li>
						<li><b>%</b> displays the result of multiplication as a percentage.</li>
						<li><b>1/x</b> calculates the reciprocal of the displayed number.</li>
						<li><b>+/-</b> changes the sign of the displayed number.</li>
						<li><b>CE</b> clears the current entry; <b>C</b> clears the entire calculation; <b>Back</b> removes the last digit entered.</li>
					</ul>
					<p>Related topics: <a href="#calc_memory">Use memory in Calculator</a>, <a href="#calc_clipboard">Copy and paste numbers</a>.</p>
				`,
			},
			calc_scientific: {
				id: 'calc_scientific',
				title: 'Perform a scientific calculation',
				keywords: ['scientific', 'trigonometry', 'sin', 'cos', 'tan', 'log', 'ln', 'factorial', 'pi', 'inv', 'hyp'],
				html: `
					<h1>Perform a scientific calculation</h1>
					<ol>
						<li>On the <b>View</b> menu, click <b>Scientific</b>.</li>
						<li>Select the number system (<b>Hex</b>, <b>Dec</b>, <b>Oct</b>, or <b>Bin</b>) and, in Decimal mode, the angle unit (<b>Degrees</b>, <b>Radians</b>, or <b>Grads</b>).</li>
						<li>Enter the first number and click the operator or function button you want to apply.</li>
						<li>Click <b>=</b> to complete the calculation.</li>
					</ol>
					<h2>Modifier check boxes</h2>
					<ul>
						<li>Select <b>Inv</b> to set the inverse function for <b>sin</b>, <b>cos</b>, <b>tan</b>, <b>PI</b>, <b>x^y</b>, <b>x^2</b>, <b>x^3</b>, <b>ln</b>, <b>log</b>, <b>Ave</b>, <b>Sum</b>, and <b>s</b>.</li>
						<li>Select <b>Hyp</b> to set the hyperbolic function for <b>sin</b>, <b>cos</b>, and <b>tan</b>.</li>
					</ul>
					<div class="hh-note"><b>Note</b><br>Scientific Calculator evaluates expressions using standard operator precedence. Use parentheses <b>(</b> and <b>)</b> to group subexpressions up to 25 levels deep.</div>
					<p>Related topics: <a href="#calc_numsys">Convert a value to another number system</a>, <a href="#calc_stats">Perform a statistical calculation</a>.</p>
				`,
			},
			calc_numsys: {
				id: 'calc_numsys',
				title: 'Convert a value to another number system',
				keywords: ['hexadecimal', 'decimal', 'octal', 'binary', 'qword', 'dword', 'word', 'byte', 'bitwise'],
				html: `
					<h1>Convert a value to another number system</h1>
					<ol>
						<li>On the <b>View</b> menu, click <b>Scientific</b>.</li>
						<li>Click the number system you are converting from: <b>Hex</b> (base 16), <b>Dec</b> (base 10), <b>Oct</b> (base 8), or <b>Bin</b> (base 2).</li>
						<li>Enter the number you want to convert.</li>
						<li>Click the number system you want to convert to.</li>
					</ol>
					<h2>Word size in non-decimal modes</h2>
					<p>When working in Hex, Oct, or Bin mode, you can choose the display width: <b>Qword</b> (64-bit), <b>Dword</b> (32-bit), <b>Word</b> (16-bit), or <b>Byte</b> (8-bit). Bitwise operators <b>And</b>, <b>Or</b>, <b>Xor</b>, <b>Not</b>, and <b>Lsh</b> are also available.</p>
				`,
			},
			calc_stats: {
				id: 'calc_stats',
				title: 'Perform a statistical calculation',
				keywords: ['statistics', 'sta', 'ave', 'sum', 'standard deviation', 'dat'],
				html: `
					<h1>Perform a statistical calculation</h1>
					<ol>
						<li>On the <b>View</b> menu, click <b>Scientific</b>.</li>
						<li>Enter your first piece of data, and then click <b>Sta</b> to open the Statistics Box.</li>
						<li>Click <b>Dat</b> to enter the first value into the list.</li>
						<li>Enter the rest of the data, clicking <b>Dat</b> after each entry.</li>
						<li>Click <b>Ave</b> (mean), <b>Sum</b> (sum of values), or <b>s</b> (standard deviation with n-1 weighting; select <b>Inv</b> first for population weighting n).</li>
					</ol>
				`,
			},
			calc_memory: {
				id: 'calc_memory',
				title: 'Use memory in Calculator',
				keywords: ['memory', 'mc', 'mr', 'ms', 'm+'],
				html: `
					<h1>Use memory in Calculator</h1>
					<p>Calculator provides a single memory register that stores one number at a time. When a number is stored in memory, an <b>M</b> appears in the box above the memory buttons.</p>
					<table class="hh-table">
						<tr><th>Button</th><th>Action</th></tr>
						<tr><td><b>MS</b></td><td>Stores the displayed number in memory, replacing any previous value.</td></tr>
						<tr><td><b>MR</b></td><td>Recalls the number stored in memory to the display.</td></tr>
						<tr><td><b>M+</b></td><td>Adds the displayed number to the value already in memory.</td></tr>
						<tr><td><b>MC</b></td><td>Clears the number stored in memory.</td></tr>
					</table>
				`,
			},
			calc_clipboard: {
				id: 'calc_clipboard',
				title: 'Copy and paste numbers',
				keywords: ['copy', 'paste', 'clipboard'],
				html: `
					<h1>Copy and paste numbers</h1>
					<ul>
						<li>To copy the displayed number to the Clipboard, on the <b>Edit</b> menu, click <b>Copy</b> (or press <kbd>Ctrl+C</kbd>).</li>
						<li>To paste a number or sequence of keystrokes from the Clipboard into Calculator, on the <b>Edit</b> menu, click <b>Paste</b> (or press <kbd>Ctrl+V</kbd>).</li>
					</ul>
					<div class="hh-note"><b>Note</b><br>When pasting text into Calculator, certain characters are interpreted as commands: for example, <b>:c</b> clears memory and <b>:p</b> adds to memory.</div>
				`,
			},
			calc_shortcuts: {
				id: 'calc_shortcuts',
				title: 'Keyboard shortcuts for Calculator',
				keywords: ['shortcuts', 'keys', 'hotkeys', 'keyboard'],
				html: `
					<h1>Keyboard shortcuts for Calculator</h1>
					<table class="hh-table">
						<tr><th>Key</th><th>Function</th></tr>
						<tr><td><kbd>0</kbd>-<kbd>9</kbd>, <kbd>.</kbd></td><td>Enter digits and decimal point</td></tr>
						<tr><td><kbd>+</kbd>, <kbd>-</kbd>, <kbd>*</kbd>, <kbd>/</kbd></td><td>Add, subtract, multiply, divide</td></tr>
						<tr><td><kbd>Enter</kbd> or <kbd>=</kbd></td><td>Calculate result</td></tr>
						<tr><td><kbd>Esc</kbd></td><td>Clear current calculation (C)</td></tr>
						<tr><td><kbd>Delete</kbd></td><td>Clear current entry (CE)</td></tr>
						<tr><td><kbd>Backspace</kbd></td><td>Delete last digit</td></tr>
						<tr><td><kbd>F5</kbd> / <kbd>F6</kbd> / <kbd>F7</kbd> / <kbd>F8</kbd></td><td>Hex / Decimal / Octal / Binary (Scientific)</td></tr>
						<tr><td><kbd>F2</kbd> / <kbd>F3</kbd> / <kbd>F4</kbd></td><td>Degrees / Radians / Grads (Scientific)</td></tr>
						<tr><td><kbd>Ctrl+M</kbd> / <kbd>Ctrl+R</kbd> / <kbd>Ctrl+P</kbd> / <kbd>Ctrl+L</kbd></td><td>Memory Store / Recall / Add / Clear</td></tr>
						<tr><td><kbd>Ctrl+C</kbd> / <kbd>Ctrl+V</kbd></td><td>Copy / Paste</td></tr>
					</table>
				`,
			},
		},
		index: [
			{ keyword: 'arithmetic, basic', topicId: 'calc_simple' },
			{ keyword: 'binary conversions', topicId: 'calc_numsys' },
			{ keyword: 'Calculator overview', topicId: 'calc_overview' },
			{ keyword: 'copying numbers', topicId: 'calc_clipboard' },
			{ keyword: 'hexadecimal conversions', topicId: 'calc_numsys' },
			{ keyword: 'keyboard shortcuts', topicId: 'calc_shortcuts' },
			{ keyword: 'logarithms and trigonometry', topicId: 'calc_scientific' },
			{ keyword: 'memory buttons (MC, MR, MS, M+)', topicId: 'calc_memory' },
			{ keyword: 'number systems', topicId: 'calc_numsys' },
			{ keyword: 'octal conversions', topicId: 'calc_numsys' },
			{ keyword: 'pasting numbers', topicId: 'calc_clipboard' },
			{ keyword: 'Scientific view', topicId: 'calc_scientific' },
			{ keyword: 'Standard view', topicId: 'calc_simple' },
			{ keyword: 'statistical calculations', topicId: 'calc_stats' },
		],
	},

	notepad: {
		id: 'notepad',
		windowTitle: 'Notepad',
		defaultTopicId: 'np_overview',
		toc: [
			{
				title: 'Notepad',
				topicId: 'np_overview',
				children: [
					{ title: 'Notepad overview', topicId: 'np_overview' },
					{ title: 'Create, open, and save documents', topicId: 'np_files' },
					{ title: 'Find and replace text', topicId: 'np_find' },
					{ title: 'Wrap text and change the font', topicId: 'np_format' },
					{ title: 'Print a document and change page setup', topicId: 'np_print' },
					{ title: 'Insert time and date or create a log file', topicId: 'np_log' },
					{ title: 'Keyboard shortcuts for Notepad', topicId: 'np_shortcuts' },
				],
			},
		],
		topics: {
			np_overview: {
				id: 'np_overview',
				title: 'Notepad overview',
				keywords: ['overview', 'text editor', 'plain text', 'txt'],
				html: `
					<h1>Notepad overview</h1>
					<p>Notepad is a basic text editor that you can use to create simple documents. The most common use for Notepad is to view or edit text (.txt) files, but many users find Notepad a simple tool for creating Web pages and configuration files.</p>
					<p>Because Notepad supports only very basic formatting, you cannot accidentally save special formatting in documents that need to remain pure text. This is especially useful when creating HTML documents or scripts.</p>
					<p>Related topics: <a href="#np_files">Create, open, and save documents</a>, <a href="#np_find">Find and replace text</a>, <a href="#np_shortcuts">Keyboard shortcuts for Notepad</a>.</p>
				`,
			},
			np_files: {
				id: 'np_files',
				title: 'Create, open, and save documents',
				keywords: ['new', 'open', 'save', 'save as', 'encoding', 'ansi', 'unicode', 'utf-8'],
				html: `
					<h1>Create, open, and save documents</h1>
					<ul>
						<li>To create a new document, on the <b>File</b> menu, click <b>New</b> (<kbd>Ctrl+N</kbd>).</li>
						<li>To open an existing document, on the <b>File</b> menu, click <b>Open</b> (<kbd>Ctrl+O</kbd>).</li>
						<li>To save changes to the current document, on the <b>File</b> menu, click <b>Save</b> (<kbd>Ctrl+S</kbd>).</li>
						<li>To save a copy with a different file name or encoding (ANSI, Unicode, Unicode big endian, or UTF-8), on the <b>File</b> menu, click <b>Save As</b>.</li>
					</ul>
				`,
			},
			np_find: {
				id: 'np_find',
				title: 'Find and replace text',
				keywords: ['find', 'replace', 'go to', 'line number', 'match case'],
				html: `
					<h1>Find and replace text</h1>
					<h2>Find specific text</h2>
					<ol>
						<li>On the <b>Edit</b> menu, click <b>Find</b> (<kbd>Ctrl+F</kbd>).</li>
						<li>In <b>Find what</b>, type the characters or words you want to find.</li>
						<li>Under <b>Direction</b>, click <b>Up</b> or <b>Down</b>, then click <b>Find Next</b> (or press <kbd>F3</kbd> later to repeat the search).</li>
					</ol>
					<h2>Replace text</h2>
					<ol>
						<li>On the <b>Edit</b> menu, click <b>Replace</b> (<kbd>Ctrl+H</kbd>).</li>
						<li>Type the text to search for in <b>Find what</b> and the replacement in <b>Replace with</b>.</li>
						<li>Click <b>Find Next</b>, then <b>Replace</b> or <b>Replace All</b>.</li>
					</ol>
					<div class="hh-note"><b>Note</b><br>To jump to a specific line number, turn off <b>Word Wrap</b>, then on the <b>Edit</b> menu click <b>Go To</b> (<kbd>Ctrl+G</kbd>).</div>
				`,
			},
			np_format: {
				id: 'np_format',
				title: 'Wrap text and change the font',
				keywords: ['word wrap', 'font', 'status bar'],
				html: `
					<h1>Wrap text and change the font</h1>
					<ul>
						<li>To wrap long lines so they fit inside the Notepad window without horizontal scrolling, on the <b>Format</b> menu, click <b>Word Wrap</b>.</li>
						<li>To change the display and print font, on the <b>Format</b> menu, click <b>Font</b>, choose the font name, style, and size, and then click <b>OK</b>.</li>
						<li>To view the current line and column number, turn off <b>Word Wrap</b>, and then on the <b>View</b> menu, click <b>Status Bar</b>.</li>
					</ul>
				`,
			},
			np_print: {
				id: 'np_print',
				title: 'Print a document and change page setup',
				keywords: ['print', 'page setup', 'header', 'footer', 'margins'],
				html: `
					<h1>Print a document and change page setup</h1>
					<p>To print the current document, on the <b>File</b> menu, click <b>Print</b> (<kbd>Ctrl+P</kbd>). To change margins, paper orientation, headers, or footers, click <b>Page Setup</b>.</p>
					<h2>Header and footer codes</h2>
					<table class="hh-table">
						<tr><th>Code</th><th>Inserts</th></tr>
						<tr><td><code>&amp;f</code></td><td>Name of the current file (or Untitled)</td></tr>
						<tr><td><code>&amp;p</code></td><td>Page number</td></tr>
						<tr><td><code>&amp;d</code></td><td>Current date</td></tr>
						<tr><td><code>&amp;t</code></td><td>Current time</td></tr>
						<tr><td><code>&amp;l</code> / <code>&amp;c</code> / <code>&amp;r</code></td><td>Aligns following text left, center, or right</td></tr>
						<tr><td><code>&amp;&amp;</code></td><td>A single ampersand (&amp;) character</td></tr>
					</table>
				`,
			},
			np_log: {
				id: 'np_log',
				title: 'Insert time and date or create a log file',
				keywords: ['time', 'date', 'f5', 'log', '.log'],
				html: `
					<h1>Insert time and date or create a log file</h1>
					<p>To insert the current time and date at the cursor position, on the <b>Edit</b> menu, click <b>Time/Date</b> (or press <kbd>F5</kbd>).</p>
					<h2>Create an automatic log file</h2>
					<ol>
						<li>On the first line of a Notepad document, type <code>.LOG</code> in uppercase letters at the left margin and press <kbd>Enter</kbd>.</li>
						<li>Save the file.</li>
						<li>Every time you open the file in Notepad, the current time and date are automatically appended to the end of the document.</li>
					</ol>
				`,
			},
			np_shortcuts: {
				id: 'np_shortcuts',
				title: 'Keyboard shortcuts for Notepad',
				keywords: ['shortcuts', 'keyboard', 'hotkeys'],
				html: `
					<h1>Keyboard shortcuts for Notepad</h1>
					<table class="hh-table">
						<tr><th>Key</th><th>Command</th></tr>
						<tr><td><kbd>Ctrl+N</kbd> / <kbd>Ctrl+O</kbd> / <kbd>Ctrl+S</kbd></td><td>New / Open / Save</td></tr>
						<tr><td><kbd>Ctrl+P</kbd></td><td>Print</td></tr>
						<tr><td><kbd>Ctrl+Z</kbd></td><td>Undo</td></tr>
						<tr><td><kbd>Ctrl+X</kbd> / <kbd>Ctrl+C</kbd> / <kbd>Ctrl+V</kbd></td><td>Cut / Copy / Paste</td></tr>
						<tr><td><kbd>Ctrl+A</kbd></td><td>Select All</td></tr>
						<tr><td><kbd>Ctrl+F</kbd> / <kbd>F3</kbd></td><td>Find / Find Next</td></tr>
						<tr><td><kbd>Ctrl+H</kbd> / <kbd>Ctrl+G</kbd></td><td>Replace / Go To line</td></tr>
						<tr><td><kbd>F5</kbd></td><td>Insert Time/Date</td></tr>
					</table>
				`,
			},
		},
		index: [
			{ keyword: '.LOG files', topicId: 'np_log' },
			{ keyword: 'date and time, inserting', topicId: 'np_log' },
			{ keyword: 'finding text', topicId: 'np_find' },
			{ keyword: 'font, changing', topicId: 'np_format' },
			{ keyword: 'headers and footers', topicId: 'np_print' },
			{ keyword: 'keyboard shortcuts', topicId: 'np_shortcuts' },
			{ keyword: 'Notepad overview', topicId: 'np_overview' },
			{ keyword: 'opening files', topicId: 'np_files' },
			{ keyword: 'printing documents', topicId: 'np_print' },
			{ keyword: 'replacing text', topicId: 'np_find' },
			{ keyword: 'saving files', topicId: 'np_files' },
			{ keyword: 'word wrap', topicId: 'np_format' },
		],
	},

	winmine: {
		id: 'winmine',
		windowTitle: 'Minesweeper',
		defaultTopicId: 'wm_overview',
		toc: [
			{
				title: 'Minesweeper',
				topicId: 'wm_overview',
				children: [
					{ title: 'Minesweeper overview', topicId: 'wm_overview' },
					{ title: 'Play Minesweeper', topicId: 'wm_play' },
					{ title: 'Mark mines and question marks', topicId: 'wm_marks' },
					{ title: 'Skill levels and custom boards', topicId: 'wm_levels' },
					{ title: 'Strategies and tips', topicId: 'wm_tips' },
				],
			},
		],
		topics: {
			wm_overview: {
				id: 'wm_overview',
				title: 'Minesweeper overview',
				keywords: ['overview', 'mines', 'object of the game'],
				html: `
					<h1>Minesweeper overview</h1>
					<p>The object of Minesweeper is to locate all the mines on the board as quickly as possible without uncovering any of them. If you uncover a mine, you lose the game.</p>
					<p>The counter in the upper-left corner shows the number of mines remaining to be marked. The timer in the upper-right corner counts elapsed seconds up to 999.</p>
					<p>Related topics: <a href="#wm_play">Play Minesweeper</a>, <a href="#wm_levels">Skill levels and custom boards</a>, <a href="#wm_tips">Strategies and tips</a>.</p>
				`,
			},
			wm_play: {
				id: 'wm_play',
				title: 'Play Minesweeper',
				keywords: ['play', 'uncover', 'new game', 'chord'],
				html: `
					<h1>Play Minesweeper</h1>
					<ol>
						<li>On the <b>Game</b> menu, click <b>New</b> (or press <kbd>F2</kbd>, or click the yellow smiley face).</li>
						<li>Click any square on the playing field to start the game and the timer.</li>
						<li>If a number appears in a square, it tells you how many mines are hidden in the eight squares surrounding it.</li>
						<li>Continue uncovering safe squares and marking mines until every safe square is uncovered.</li>
					</ol>
					<div class="hh-note"><b>Tip</b><br>If you have marked all the mines around a numbered square, click both mouse buttons (left and right) together on that number to uncover all remaining neighboring squares at once.</div>
				`,
			},
			wm_marks: {
				id: 'wm_marks',
				title: 'Mark mines and question marks',
				keywords: ['flag', 'right-click', 'question mark', 'marks'],
				html: `
					<h1>Mark mines and question marks</h1>
					<ul>
						<li>To mark a square that you suspect contains a mine, right-click the square to place a red flag.</li>
						<li>If <b>Marks (?)</b> is enabled on the <b>Game</b> menu, right-clicking a flagged square changes it to a question mark (<b>?</b>). Right-click again to clear the square.</li>
					</ul>
				`,
			},
			wm_levels: {
				id: 'wm_levels',
				title: 'Skill levels and custom boards',
				keywords: ['beginner', 'intermediate', 'expert', 'custom', 'best times'],
				html: `
					<h1>Skill levels and custom boards</h1>
					<p>You can choose a skill level on the <b>Game</b> menu:</p>
					<table class="hh-table">
						<tr><th>Level</th><th>Board Size</th><th>Mines</th></tr>
						<tr><td><b>Beginner</b></td><td>9 x 9 squares</td><td>10 mines</td></tr>
						<tr><td><b>Intermediate</b></td><td>16 x 16 squares</td><td>40 mines</td></tr>
						<tr><td><b>Expert</b></td><td>16 x 30 squares</td><td>99 mines</td></tr>
						<tr><td><b>Custom</b></td><td>9 to 24 high, 9 to 30 wide</td><td>10 to 667 mines</td></tr>
					</table>
					<p>To view fastest winning times for Beginner, Intermediate, and Expert, on the <b>Game</b> menu, click <b>Best Times</b>.</p>
				`,
			},
			wm_tips: {
				id: 'wm_tips',
				title: 'Strategies and tips',
				keywords: ['tips', 'strategy', 'patterns'],
				html: `
					<h1>Strategies and tips</h1>
					<ul>
						<li>When a <b>1</b> touches only one covered square, that square must be a mine.</li>
						<li>Look for common edge patterns such as <b>1-2-1</b> (mines are directly adjacent to the two 1s) and <b>1-2-2-1</b> (mines are directly adjacent to the two 2s).</li>
						<li>If you get stuck in one area, move to another edge of the uncovered region where deductions are easier.</li>
					</ul>
				`,
			},
		},
		index: [
			{ keyword: 'Beginner level', topicId: 'wm_levels' },
			{ keyword: 'Best Times', topicId: 'wm_levels' },
			{ keyword: 'custom playing field', topicId: 'wm_levels' },
			{ keyword: 'Expert level', topicId: 'wm_levels' },
			{ keyword: 'flagging mines', topicId: 'wm_marks' },
			{ keyword: 'Intermediate level', topicId: 'wm_levels' },
			{ keyword: 'Minesweeper overview', topicId: 'wm_overview' },
			{ keyword: 'playing Minesweeper', topicId: 'wm_play' },
			{ keyword: 'question marks', topicId: 'wm_marks' },
			{ keyword: 'tips and strategies', topicId: 'wm_tips' },
		],
	},

	sol: {
		id: 'sol',
		windowTitle: 'Solitaire',
		defaultTopicId: 'sol_overview',
		toc: [
			{
				title: 'Solitaire',
				topicId: 'sol_overview',
				children: [
					{ title: 'Solitaire overview', topicId: 'sol_overview' },
					{ title: 'Play Solitaire', topicId: 'sol_play' },
					{ title: 'Scoring in Solitaire', topicId: 'sol_scoring' },
					{ title: 'Change game options and deck', topicId: 'sol_options' },
				],
			},
		],
		topics: {
			sol_overview: {
				id: 'sol_overview',
				title: 'Solitaire overview',
				keywords: ['overview', 'klondike', 'cards', 'suits'],
				html: `
					<h1>Solitaire overview</h1>
					<p>The object of Solitaire is to use all the cards in the deck to build up the four suit stacks (foundations) in the upper-right corner in ascending order, beginning with the Aces and ending with the Kings.</p>
					<p>Related topics: <a href="#sol_play">Play Solitaire</a>, <a href="#sol_scoring">Scoring in Solitaire</a>, <a href="#sol_options">Change game options and deck</a>.</p>
				`,
			},
			sol_play: {
				id: 'sol_play',
				title: 'Play Solitaire',
				keywords: ['play', 'drag', 'double-click', 'deck', 'tableau'],
				html: `
					<h1>Play Solitaire</h1>
					<ul>
						<li>Click the deck in the upper-left corner to turn over one or three cards, depending on your game options.</li>
						<li>Drag cards on the seven row stacks in descending order and alternating colors (for example, a red 6 on a black 7).</li>
						<li>Only a King (or a stack beginning with a King) can be moved into an empty column.</li>
						<li>Double-click a card to send it automatically to its suit stack when it is eligible.</li>
						<li>To reverse your last move, on the <b>Game</b> menu, click <b>Undo</b>.</li>
					</ul>
				`,
			},
			sol_scoring: {
				id: 'sol_scoring',
				title: 'Scoring in Solitaire',
				keywords: ['scoring', 'standard', 'vegas', 'points', 'timed'],
				html: `
					<h1>Scoring in Solitaire</h1>
					<h2>Standard scoring</h2>
					<table class="hh-table">
						<tr><th>Move</th><th>Points</th></tr>
						<tr><td>Waste pile to tableau</td><td>+5</td></tr>
						<tr><td>Waste pile or tableau to suit stack</td><td>+10</td></tr>
						<tr><td>Turn over a face-down tableau card</td><td>+5</td></tr>
						<tr><td>Suit stack back to tableau</td><td>-15</td></tr>
						<tr><td>Recycle waste pile (Draw One)</td><td>-100 (after 1 pass)</td></tr>
						<tr><td>Recycle waste pile (Draw Three)</td><td>-20 (after 3 passes)</td></tr>
					</table>
					<h2>Vegas scoring</h2>
					<p>You begin each game with a $52 wager (-$52) and win $5 for every card placed on a suit stack.</p>
				`,
			},
			sol_options: {
				id: 'sol_options',
				title: 'Change game options and deck',
				keywords: ['deck', 'draw one', 'draw three', 'options', 'outline dragging'],
				html: `
					<h1>Change game options and deck</h1>
					<ul>
						<li>To change the card back design, on the <b>Game</b> menu, click <b>Deck</b>, select a design, and click <b>OK</b>.</li>
						<li>To switch between <b>Draw one</b> and <b>Draw three</b>, change scoring (<b>Standard</b>, <b>Vegas</b>, or <b>None</b>), or toggle <b>Timed game</b> and <b>Status bar</b>, on the <b>Game</b> menu, click <b>Options</b>.</li>
					</ul>
				`,
			},
		},
		index: [
			{ keyword: 'card backs, changing', topicId: 'sol_options' },
			{ keyword: 'Draw one / Draw three', topicId: 'sol_options' },
			{ keyword: 'playing Solitaire', topicId: 'sol_play' },
			{ keyword: 'scoring rules', topicId: 'sol_scoring' },
			{ keyword: 'Solitaire overview', topicId: 'sol_overview' },
			{ keyword: 'Vegas scoring', topicId: 'sol_scoring' },
		],
	},

	freecell: {
		id: 'freecell',
		windowTitle: 'FreeCell',
		defaultTopicId: 'fc_overview',
		toc: [
			{
				title: 'FreeCell',
				topicId: 'fc_overview',
				children: [
					{ title: 'FreeCell overview', topicId: 'fc_overview' },
					{ title: 'Play FreeCell', topicId: 'fc_play' },
					{ title: 'Select a game and view statistics', topicId: 'fc_games' },
					{ title: 'Keyboard shortcuts for FreeCell', topicId: 'fc_shortcuts' },
				],
			},
		],
		topics: {
			fc_overview: {
				id: 'fc_overview',
				title: 'FreeCell overview',
				keywords: ['overview', 'free cells', 'home cells'],
				html: `
					<h1>FreeCell overview</h1>
					<p>The object of FreeCell is to move all 52 cards to the four home cells in the upper-right corner, building each suit in ascending order from Ace to King. Unlike Solitaire, all cards are dealt face up at the start of the game.</p>
					<p>The four free cells in the upper-left corner serve as temporary holding spots for one card each while you uncover cards buried in the eight columns.</p>
					<p>Related topics: <a href="#fc_play">Play FreeCell</a>, <a href="#fc_games">Select a game and view statistics</a>.</p>
				`,
			},
			fc_play: {
				id: 'fc_play',
				title: 'Play FreeCell',
				keywords: ['move', 'cards', 'sequence', 'supermove'],
				html: `
					<h1>Play FreeCell</h1>
					<ol>
						<li>Click a card to select it, then click the destination column, free cell, or home cell.</li>
						<li>Build cascades on the eight columns in descending order and alternating colors.</li>
						<li>Double-click a card to send it to an open free cell.</li>
						<li>You can move an ordered stack of cards at once if enough free cells and empty columns are available to move them one by one.</li>
					</ol>
					<div class="hh-note"><b>Note</b><br>Cards that can no longer be needed on the tableau are automatically moved to the home cells.</div>
				`,
			},
			fc_games: {
				id: 'fc_games',
				title: 'Select a game and view statistics',
				keywords: ['select game', 'statistics', 'restart', 'undo'],
				html: `
					<h1>Select a game and view statistics</h1>
					<ul>
						<li>To deal a new random game, on the <b>Game</b> menu, click <b>New Game</b> (<kbd>F2</kbd>).</li>
						<li>To play a specific deal (1 to 1,000,000), on the <b>Game</b> menu, click <b>Select Game</b> (<kbd>F3</kbd>).</li>
						<li>To replay the current deal from the start, click <b>Restart Game</b>.</li>
						<li>To see your win/loss record and streaks, click <b>Statistics</b> (<kbd>F4</kbd>).</li>
					</ul>
				`,
			},
			fc_shortcuts: {
				id: 'fc_shortcuts',
				title: 'Keyboard shortcuts for FreeCell',
				keywords: ['shortcuts', 'keys'],
				html: `
					<h1>Keyboard shortcuts for FreeCell</h1>
					<table class="hh-table">
						<tr><th>Key</th><th>Action</th></tr>
						<tr><td><kbd>F2</kbd></td><td>Start a new game</td></tr>
						<tr><td><kbd>F3</kbd></td><td>Select a game by number</td></tr>
						<tr><td><kbd>F4</kbd></td><td>View game statistics</td></tr>
						<tr><td><kbd>F5</kbd></td><td>Change game options</td></tr>
						<tr><td><kbd>F10</kbd></td><td>Undo last move</td></tr>
					</table>
				`,
			},
		},
		index: [
			{ keyword: 'FreeCell overview', topicId: 'fc_overview' },
			{ keyword: 'keyboard shortcuts', topicId: 'fc_shortcuts' },
			{ keyword: 'moving cards', topicId: 'fc_play' },
			{ keyword: 'selecting a game number', topicId: 'fc_games' },
			{ keyword: 'statistics', topicId: 'fc_games' },
		],
	},

	spider: {
		id: 'spider',
		windowTitle: 'Spider Solitaire',
		defaultTopicId: 'sp_overview',
		toc: [
			{
				title: 'Spider Solitaire',
				topicId: 'sp_overview',
				children: [
					{ title: 'Spider Solitaire overview', topicId: 'sp_overview' },
					{ title: 'Play Spider Solitaire', topicId: 'sp_play' },
					{ title: 'Difficulty levels and scoring', topicId: 'sp_scoring' },
					{ title: 'Keyboard shortcuts for Spider Solitaire', topicId: 'sp_shortcuts' },
				],
			},
		],
		topics: {
			sp_overview: {
				id: 'sp_overview',
				title: 'Spider Solitaire overview',
				keywords: ['overview', 'spider', 'two decks'],
				html: `
					<h1>Spider Solitaire overview</h1>
					<p>The object of Spider Solitaire is to remove all cards from the table by assembling complete sequences of 13 cards of the same suit in descending order, from King down to Ace.</p>
					<p>Related topics: <a href="#sp_play">Play Spider Solitaire</a>, <a href="#sp_scoring">Difficulty levels and scoring</a>.</p>
				`,
			},
			sp_play: {
				id: 'sp_play',
				title: 'Play Spider Solitaire',
				keywords: ['play', 'deal', 'hint', 'sequences'],
				html: `
					<h1>Play Spider Solitaire</h1>
					<ul>
						<li>Drag any face-up card onto another card that is one rank higher, regardless of suit.</li>
						<li>You can move a group of cards together only if they are in descending order and all of the same suit.</li>
						<li>When you complete a King-to-Ace run of the same suit, those 13 cards are automatically cleared from the board.</li>
						<li>Click the stock pile in the bottom-right corner (or press <kbd>D</kbd>) to deal a new row of 10 cards. Every column must contain at least one card before you can deal.</li>
					</ul>
				`,
			},
			sp_scoring: {
				id: 'sp_scoring',
				title: 'Difficulty levels and scoring',
				keywords: ['easy', 'medium', 'difficult', 'one suit', 'two suits', 'four suits', 'score'],
				html: `
					<h1>Difficulty levels and scoring</h1>
					<ul>
						<li><b>Easy: One Suit</b> uses only Spades.</li>
						<li><b>Medium: Two Suits</b> uses Spades and Hearts.</li>
						<li><b>Difficult: Four Suits</b> uses all four suits.</li>
					</ul>
					<p>You begin each game with <b>500 points</b>. Each move or undo deducts 1 point, and each completed King-to-Ace suit awards <b>100 points</b>.</p>
				`,
			},
			sp_shortcuts: {
				id: 'sp_shortcuts',
				title: 'Keyboard shortcuts for Spider Solitaire',
				keywords: ['shortcuts', 'hint', 'deal', 'undo'],
				html: `
					<h1>Keyboard shortcuts for Spider Solitaire</h1>
					<table class="hh-table">
						<tr><th>Key</th><th>Action</th></tr>
						<tr><td><kbd>F2</kbd></td><td>New Game</td></tr>
						<tr><td><kbd>F3</kbd></td><td>Select Difficulty</td></tr>
						<tr><td><kbd>D</kbd></td><td>Deal next row of cards</td></tr>
						<tr><td><kbd>M</kbd></td><td>Show an available move (Hint)</td></tr>
						<tr><td><kbd>Ctrl+Z</kbd></td><td>Undo last move</td></tr>
					</table>
				`,
			},
		},
		index: [
			{ keyword: 'dealing cards', topicId: 'sp_play' },
			{ keyword: 'difficulty levels', topicId: 'sp_scoring' },
			{ keyword: 'keyboard shortcuts', topicId: 'sp_shortcuts' },
			{ keyword: 'playing Spider Solitaire', topicId: 'sp_play' },
			{ keyword: 'scoring', topicId: 'sp_scoring' },
			{ keyword: 'Spider Solitaire overview', topicId: 'sp_overview' },
		],
	},

	mshearts: {
		id: 'mshearts',
		windowTitle: 'Hearts',
		defaultTopicId: 'ht_overview',
		toc: [
			{
				title: 'Hearts',
				topicId: 'ht_overview',
				children: [
					{ title: 'Hearts overview', topicId: 'ht_overview' },
					{ title: 'Play Hearts', topicId: 'ht_play' },
					{ title: 'Scoring and Shooting the Moon', topicId: 'ht_scoring' },
				],
			},
		],
		topics: {
			ht_overview: {
				id: 'ht_overview',
				title: 'Hearts overview',
				keywords: ['overview', 'queen of spades', 'hearts', 'tricks'],
				html: `
					<h1>Hearts overview</h1>
					<p>The object of Hearts is to have the lowest score at the end of the game. Each Heart taken in a trick counts as 1 penalty point, and the Queen of Spades counts as 13 penalty points. The game ends when any player reaches 100 points.</p>
					<p>Related topics: <a href="#ht_play">Play Hearts</a>, <a href="#ht_scoring">Scoring and Shooting the Moon</a>.</p>
				`,
			},
			ht_play: {
				id: 'ht_play',
				title: 'Play Hearts',
				keywords: ['passing cards', 'two of clubs', 'breaking hearts', 'follow suit'],
				html: `
					<h1>Play Hearts</h1>
					<ol>
						<li>At the start of each hand, select three cards to pass to another player (left on hand 1, right on hand 2, across on hand 3, and no pass on hand 4).</li>
						<li>The player holding the <b>Two of Clubs</b> leads the first trick.</li>
						<li>Each player must follow the suit led if possible. If you have no cards of that suit, you may discard any card (except a Heart or the Queen of Spades on the very first trick).</li>
						<li>You cannot lead a Heart until Hearts have been broken (discarded on an earlier trick) or you hold only Hearts.</li>
					</ol>
				`,
			},
			ht_scoring: {
				id: 'ht_scoring',
				title: 'Scoring and Shooting the Moon',
				keywords: ['shooting the moon', 'score', 'penalty points'],
				html: `
					<h1>Scoring and Shooting the Moon</h1>
					<ul>
						<li>Each Heart = 1 point.</li>
						<li>Queen of Spades = 13 points.</li>
						<li><b>Shooting the Moon</b>: If you capture all 13 Hearts and the Queen of Spades in a single hand, you score 0 points and every other player receives 26 penalty points.</li>
					</ul>
				`,
			},
		},
		index: [
			{ keyword: 'breaking Hearts', topicId: 'ht_play' },
			{ keyword: 'Hearts overview', topicId: 'ht_overview' },
			{ keyword: 'passing cards', topicId: 'ht_play' },
			{ keyword: 'Queen of Spades', topicId: 'ht_scoring' },
			{ keyword: 'Shooting the Moon', topicId: 'ht_scoring' },
		],
	},

	pinball: {
		id: 'pinball',
		windowTitle: '3D Pinball',
		defaultTopicId: 'pb_overview',
		toc: [
			{
				title: '3D Pinball for Windows - Space Cadet',
				topicId: 'pb_overview',
				children: [
					{ title: '3D Pinball overview', topicId: 'pb_overview' },
					{ title: 'Missions and ranks', topicId: 'pb_missions' },
					{ title: 'Table targets and bonuses', topicId: 'pb_targets' },
					{ title: 'Controls and keyboard shortcuts', topicId: 'pb_controls' },
				],
			},
		],
		topics: {
			pb_overview: {
				id: 'pb_overview',
				title: '3D Pinball overview',
				keywords: ['overview', 'space cadet', 'pinball'],
				html: `
					<h1>3D Pinball overview</h1>
					<p>In 3D Pinball for Windows - Space Cadet, you launch balls onto an interstellar pinball table, complete space missions, earn promotions through nine ranks, and rack up high scores.</p>
					<p>Related topics: <a href="#pb_missions">Missions and ranks</a>, <a href="#pb_targets">Table targets and bonuses</a>, <a href="#pb_controls">Controls and keyboard shortcuts</a>.</p>
				`,
			},
			pb_missions: {
				id: 'pb_missions',
				title: 'Missions and ranks',
				keywords: ['missions', 'ranks', 'cadet', 'ensign', 'lieutenant', 'captain', 'admiral'],
				html: `
					<h1>Missions and ranks</h1>
					<p>Shoot the ball up the Mission Select ramp to choose a mission, then hit the flashing mission targets to complete it and light the promotion lights in the center circle.</p>
					<p>Ranks in ascending order: <b>Space Cadet</b>, <b>Ensign</b>, <b>Lieutenant</b>, <b>Captain</b>, <b>Lt. Commander</b>, <b>Commander</b>, <b>Commodore</b>, <b>Admiral</b>, and <b>Fleet Admiral</b>.</p>
				`,
			},
			pb_targets: {
				id: 'pb_targets',
				title: 'Table targets and bonuses',
				keywords: ['hyperspace', 'wormhole', 'fuel', 'bumpers', 'multiplier', 'tilt'],
				html: `
					<h1>Table targets and bonuses</h1>
					<ul>
						<li><b>Fuel Chute</b>: Roll over the yellow fuel lights to refill your ship fuel before it runs out during a mission.</li>
						<li><b>Hyperspace Chute</b>: Increases Hyperspace bonuses, including Extra Ball, Gravity Well, and Score Multipliers.</li>
						<li><b>Wormhole</b>: Locks balls and awards bonus points or opens a temporary replay portal.</li>
						<li><b>Attack Bumpers</b>: Upgrade in color as you hit the upper rollover lanes.</li>
					</ul>
					<div class="hh-note"><b>Note</b><br>Nudging the table too many times in a row triggers a <b>TILT</b>, locking the flippers until the current ball drains.</div>
				`,
			},
			pb_controls: {
				id: 'pb_controls',
				title: 'Controls and keyboard shortcuts',
				keywords: ['controls', 'flippers', 'plunger', 'nudge', 'keys'],
				html: `
					<h1>Controls and keyboard shortcuts</h1>
					<table class="hh-table">
						<tr><th>Key</th><th>Action</th></tr>
						<tr><td><kbd>Z</kbd></td><td>Left flipper</td></tr>
						<tr><td><kbd>/</kbd></td><td>Right flipper</td></tr>
						<tr><td><kbd>Spacebar</kbd></td><td>Pull and release plunger (launch ball)</td></tr>
						<tr><td><kbd>X</kbd> / <kbd>.</kbd> / <kbd>Up Arrow</kbd></td><td>Bump table left / right / up</td></tr>
						<tr><td><kbd>F2</kbd></td><td>New Game</td></tr>
						<tr><td><kbd>F3</kbd></td><td>Pause / Resume Game</td></tr>
						<tr><td><kbd>F4</kbd></td><td>Toggle Full Screen</td></tr>
					</table>
				`,
			},
		},
		index: [
			{ keyword: 'bumpers and bonuses', topicId: 'pb_targets' },
			{ keyword: 'controls and keys', topicId: 'pb_controls' },
			{ keyword: 'flippers', topicId: 'pb_controls' },
			{ keyword: 'missions', topicId: 'pb_missions' },
			{ keyword: 'Pinball overview', topicId: 'pb_overview' },
			{ keyword: 'ranks', topicId: 'pb_missions' },
			{ keyword: 'TILT warning', topicId: 'pb_targets' },
		],
	},

	mspaint: {
		id: 'mspaint',
		windowTitle: 'Paint',
		defaultTopicId: 'mp_overview',
		toc: [
			{
				title: 'Paint',
				topicId: 'mp_overview',
				children: [
					{ title: 'Paint overview', topicId: 'mp_overview' },
					{ title: 'Draw lines and shapes', topicId: 'mp_draw' },
					{ title: 'Work with color', topicId: 'mp_color' },
					{ title: 'Select, flip, and stretch images', topicId: 'mp_transform' },
					{ title: 'Add text and zoom in', topicId: 'mp_text_zoom' },
					{ title: 'Save pictures in different formats', topicId: 'mp_formats' },
					{ title: 'Keyboard shortcuts for Paint', topicId: 'mp_shortcuts' },
				],
			},
		],
		topics: {
			mp_overview: {
				id: 'mp_overview',
				title: 'Paint overview',
				keywords: ['overview', 'bitmap', 'drawing', 'toolbox'],
				html: `
					<h1>Paint overview</h1>
					<p>Paint is a drawing tool you can use to create simple or elaborate drawings. These drawings can be either black-and-white or color, and can be saved as bitmap (.bmp), JPEG, GIF, TIFF, or PNG files.</p>
					<p>You can print your drawing, use it for your desktop background, or paste it into another document.</p>
					<p>Related topics: <a href="#mp_draw">Draw lines and shapes</a>, <a href="#mp_color">Work with color</a>, <a href="#mp_shortcuts">Keyboard shortcuts for Paint</a>.</p>
				`,
			},
			mp_draw: {
				id: 'mp_draw',
				title: 'Draw lines and shapes',
				keywords: ['pencil', 'brush', 'airbrush', 'line', 'curve', 'rectangle', 'ellipse', 'polygon'],
				html: `
					<h1>Draw lines and shapes</h1>
					<ul>
						<li>Use <b>Pencil</b> for 1-pixel freehand lines, <b>Brush</b> for variable stroke shapes, and <b>Airbrush</b> for spray effects.</li>
						<li>Use <b>Line</b>, <b>Curve</b>, <b>Rectangle</b>, <b>Rounded Rectangle</b>, <b>Ellipse</b>, and <b>Polygon</b> to draw geometric shapes.</li>
						<li>Hold <kbd>Shift</kbd> while dragging to constrain lines to 45-degree increments, rectangles to squares, and ellipses to circles.</li>
					</ul>
				`,
			},
			mp_color: {
				id: 'mp_color',
				title: 'Work with color',
				keywords: ['foreground', 'background', 'fill', 'eyedropper', 'color box'],
				html: `
					<h1>Work with color</h1>
					<ul>
						<li>Click a swatch in the <b>Color Box</b> with the left mouse button to set the <b>foreground color</b>; right-click a swatch to set the <b>background color</b>.</li>
						<li>Use <b>Fill With Color</b> (paint bucket) to flood-fill an enclosed area.</li>
						<li>Use <b>Pick Color</b> (eyedropper) to sample a color directly from your image.</li>
						<li>To define custom RGB colors, on the <b>Colors</b> menu, click <b>Edit Colors</b>.</li>
					</ul>
				`,
			},
			mp_transform: {
				id: 'mp_transform',
				title: 'Select, flip, and stretch images',
				keywords: ['select', 'free-form', 'flip', 'rotate', 'stretch', 'skew', 'invert', 'attributes'],
				html: `
					<h1>Select, flip, and stretch images</h1>
					<ul>
						<li>Use <b>Select</b> (rectangular) or <b>Free-Form Select</b> to outline part of the image to move, copy, or crop.</li>
						<li>On the <b>Image</b> menu, click <b>Flip/Rotate</b> (<kbd>Ctrl+R</kbd>) to flip horizontally/vertically or rotate by 90, 180, or 270 degrees.</li>
						<li>Click <b>Stretch/Skew</b> (<kbd>Ctrl+W</kbd>) to resize by percentage or slant the image.</li>
						<li>Click <b>Attributes</b> (<kbd>Ctrl+E</kbd>) to set exact canvas width and height in pixels, inches, or centimeters.</li>
					</ul>
				`,
			},
			mp_text_zoom: {
				id: 'mp_text_zoom',
				title: 'Add text and zoom in',
				keywords: ['text', 'magnifier', 'zoom', 'grid'],
				html: `
					<h1>Add text and zoom in</h1>
					<ul>
						<li>Click the <b>Text</b> tool (<b>A</b>) and drag a text frame on the canvas. On the <b>View</b> menu, enable <b>Text Toolbar</b> to change font, size, and style.</li>
						<li>Use the <b>Magnifier</b> tool or <b>View -&gt; Zoom</b> to magnify up to 800%. When zoomed in to 400% or higher, you can show pixel gridlines via <b>View -&gt; Zoom -&gt; Show Grid</b> (<kbd>Ctrl+G</kbd>).</li>
					</ul>
				`,
			},
			mp_formats: {
				id: 'mp_formats',
				title: 'Save pictures in different formats',
				keywords: ['bmp', 'jpeg', 'gif', 'png', 'save as'],
				html: `
					<h1>Save pictures in different formats</h1>
					<p>On the <b>File</b> menu, click <b>Save As</b>, then choose a format in <b>Save as type</b>: Monochrome, 16-color, 256-color, or 24-bit Bitmap (.bmp), JPEG (.jpg), GIF (.gif), TIFF (.tif), or PNG (.png).</p>
				`,
			},
			mp_shortcuts: {
				id: 'mp_shortcuts',
				title: 'Keyboard shortcuts for Paint',
				keywords: ['shortcuts', 'undo', 'keys'],
				html: `
					<h1>Keyboard shortcuts for Paint</h1>
					<table class="hh-table">
						<tr><th>Key</th><th>Action</th></tr>
						<tr><td><kbd>Ctrl+N</kbd> / <kbd>Ctrl+O</kbd> / <kbd>Ctrl+S</kbd></td><td>New / Open / Save</td></tr>
						<tr><td><kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Y</kbd></td><td>Undo (up to 3 levels) / Repeat</td></tr>
						<tr><td><kbd>Ctrl+R</kbd> / <kbd>Ctrl+W</kbd></td><td>Flip/Rotate / Stretch/Skew</td></tr>
						<tr><td><kbd>Ctrl+E</kbd></td><td>Image Attributes</td></tr>
						<tr><td><kbd>Ctrl+I</kbd></td><td>Invert Colors</td></tr>
						<tr><td><kbd>Ctrl+T</kbd> / <kbd>Ctrl+L</kbd></td><td>Toggle Tool Box / Color Box</td></tr>
						<tr><td><kbd>Ctrl+G</kbd></td><td>Show Grid (when zoomed in)</td></tr>
					</table>
				`,
			},
		},
		index: [
			{ keyword: 'canvas size (Attributes)', topicId: 'mp_transform' },
			{ keyword: 'colors, foreground and background', topicId: 'mp_color' },
			{ keyword: 'drawing tools', topicId: 'mp_draw' },
			{ keyword: 'flipping and rotating', topicId: 'mp_transform' },
			{ keyword: 'keyboard shortcuts', topicId: 'mp_shortcuts' },
			{ keyword: 'Paint overview', topicId: 'mp_overview' },
			{ keyword: 'saving as PNG or JPEG', topicId: 'mp_formats' },
			{ keyword: 'text tool', topicId: 'mp_text_zoom' },
			{ keyword: 'zooming and gridlines', topicId: 'mp_text_zoom' },
		],
	},

	wordpad: {
		id: 'wordpad',
		windowTitle: 'WordPad',
		defaultTopicId: 'wp_overview',
		toc: [
			{
				title: 'WordPad',
				topicId: 'wp_overview',
				children: [
					{ title: 'WordPad overview', topicId: 'wp_overview' },
					{ title: 'Create and save documents', topicId: 'wp_files' },
					{ title: 'Format text and paragraphs', topicId: 'wp_format' },
					{ title: 'Insert dates, objects, and pictures', topicId: 'wp_insert' },
					{ title: 'Print and preview documents', topicId: 'wp_print' },
					{ title: 'Keyboard shortcuts for WordPad', topicId: 'wp_shortcuts' },
				],
			},
		],
		topics: {
			wp_overview: {
				id: 'wp_overview',
				title: 'WordPad overview',
				keywords: ['overview', 'rtf', 'rich text', 'word processor'],
				html: `
					<h1>WordPad overview</h1>
					<p>WordPad is a text editor for short documents that require richer formatting than Notepad supports. With WordPad you can change fonts, apply bold/italic/underline styles, align paragraphs, create bulleted lists, and embed objects.</p>
					<p>Related topics: <a href="#wp_files">Create and save documents</a>, <a href="#wp_format">Format text and paragraphs</a>, <a href="#wp_shortcuts">Keyboard shortcuts for WordPad</a>.</p>
				`,
			},
			wp_files: {
				id: 'wp_files',
				title: 'Create and save documents',
				keywords: ['rtf', 'txt', 'unicode', 'save', 'open'],
				html: `
					<h1>Create and save documents</h1>
					<p>WordPad opens and saves Rich Text Format (.rtf), plain Text (.txt), MS-DOS Text, and Unicode Text documents, and can also read Word 6.0 (.doc) files.</p>
				`,
			},
			wp_format: {
				id: 'wp_format',
				title: 'Format text and paragraphs',
				keywords: ['bold', 'italic', 'underline', 'bullets', 'alignment', 'tabs', 'ruler'],
				html: `
					<h1>Format text and paragraphs</h1>
					<ul>
						<li>Use the Format Bar or <b>Format -&gt; Font</b> to change typeface, size, color, and style.</li>
						<li>Use <b>Format -&gt; Paragraph</b> to adjust left, right, and first-line indentation and alignment (Left, Center, Right).</li>
						<li>Click <b>Format -&gt; Bullet Style</b> to turn selected paragraphs into a bulleted list.</li>
						<li>Click the ruler or use <b>Format -&gt; Tabs</b> to set custom tab stops.</li>
					</ul>
				`,
			},
			wp_insert: {
				id: 'wp_insert',
				title: 'Insert dates, objects, and pictures',
				keywords: ['date', 'time', 'ole', 'object'],
				html: `
					<h1>Insert dates, objects, and pictures</h1>
					<ul>
						<li>To insert the current date or time in a chosen format, on the <b>Insert</b> menu, click <b>Date and Time</b>.</li>
						<li>To embed a Paint drawing or other OLE object, on the <b>Insert</b> menu, click <b>Object</b>.</li>
					</ul>
				`,
			},
			wp_print: {
				id: 'wp_print',
				title: 'Print and preview documents',
				keywords: ['print', 'print preview', 'page setup'],
				html: `
					<h1>Print and preview documents</h1>
					<p>On the <b>File</b> menu, click <b>Print Preview</b> to inspect pagination before printing, <b>Page Setup</b> to configure paper size and margins, or <b>Print</b> (<kbd>Ctrl+P</kbd>) to print.</p>
				`,
			},
			wp_shortcuts: {
				id: 'wp_shortcuts',
				title: 'Keyboard shortcuts for WordPad',
				keywords: ['shortcuts', 'bold', 'italic', 'underline'],
				html: `
					<h1>Keyboard shortcuts for WordPad</h1>
					<table class="hh-table">
						<tr><th>Key</th><th>Action</th></tr>
						<tr><td><kbd>Ctrl+B</kbd> / <kbd>Ctrl+I</kbd> / <kbd>Ctrl+U</kbd></td><td>Bold / Italic / Underline</td></tr>
						<tr><td><kbd>Ctrl+L</kbd> / <kbd>Ctrl+E</kbd> / <kbd>Ctrl+R</kbd></td><td>Align Left / Center / Right</td></tr>
						<tr><td><kbd>Ctrl+F</kbd> / <kbd>Ctrl+H</kbd></td><td>Find / Replace</td></tr>
						<tr><td><kbd>Ctrl+Z</kbd></td><td>Undo</td></tr>
					</table>
				`,
			},
		},
		index: [
			{ keyword: 'bulleted lists', topicId: 'wp_format' },
			{ keyword: 'formatting text', topicId: 'wp_format' },
			{ keyword: 'inserting dates and objects', topicId: 'wp_insert' },
			{ keyword: 'keyboard shortcuts', topicId: 'wp_shortcuts' },
			{ keyword: 'printing', topicId: 'wp_print' },
			{ keyword: 'Rich Text Format (.rtf)', topicId: 'wp_files' },
			{ keyword: 'WordPad overview', topicId: 'wp_overview' },
		],
	},

	taskmgr: {
		id: 'taskmgr',
		windowTitle: 'Windows Task Manager',
		defaultTopicId: 'tm_overview',
		toc: [
			{
				title: 'Windows Task Manager',
				topicId: 'tm_overview',
				children: [
					{ title: 'Task Manager overview', topicId: 'tm_overview' },
					{ title: 'Manage running applications', topicId: 'tm_apps' },
					{ title: 'Monitor and end processes', topicId: 'tm_processes' },
					{ title: 'View CPU and memory performance', topicId: 'tm_perf' },
					{ title: 'Networking and Users tabs', topicId: 'tm_net_users' },
					{ title: 'Keyboard shortcuts for Task Manager', topicId: 'tm_shortcuts' },
				],
			},
		],
		topics: {
			tm_overview: {
				id: 'tm_overview',
				title: 'Task Manager overview',
				keywords: ['overview', 'performance', 'processes', 'applications'],
				html: `
					<h1>Task Manager overview</h1>
					<p>Windows Task Manager provides information about the programs and processes running on your computer, as well as real-time CPU, memory, and network performance graphs. You can use Task Manager to end unresponsive programs, inspect process resource usage, and launch new tasks.</p>
					<p>Related topics: <a href="#tm_apps">Manage running applications</a>, <a href="#tm_processes">Monitor and end processes</a>, <a href="#tm_perf">View CPU and memory performance</a>.</p>
				`,
			},
			tm_apps: {
				id: 'tm_apps',
				title: 'Manage running applications',
				keywords: ['applications', 'end task', 'switch to', 'new task'],
				html: `
					<h1>Manage running applications</h1>
					<ul>
						<li><b>End Task</b> closes a selected program that has stopped responding.</li>
						<li><b>Switch To</b> brings the selected application window to the foreground.</li>
						<li><b>New Task</b> (or <b>File -&gt; New Task (Run...)</b>) starts a program, folder, or command.</li>
					</ul>
				`,
			},
			tm_processes: {
				id: 'tm_processes',
				title: 'Monitor and end processes',
				keywords: ['processes', 'pid', 'cpu', 'mem usage', 'end process', 'priority'],
				html: `
					<h1>Monitor and end processes</h1>
					<p>The <b>Processes</b> tab lists every running process with its Image Name, User Name, CPU percentage, and Memory Usage. On the <b>View</b> menu, click <b>Select Columns</b> to add PID, Thread Count, Handle Count, or Virtual Memory Size.</p>
					<div class="hh-note"><b>Caution</b><br>Ending a critical system process can cause Windows to become unstable or shut down immediately. Save open work before ending processes.</div>
				`,
			},
			tm_perf: {
				id: 'tm_perf',
				title: 'View CPU and memory performance',
				keywords: ['cpu', 'pf usage', 'commit charge', 'kernel memory', 'update speed'],
				html: `
					<h1>View CPU and memory performance</h1>
					<p>The <b>Performance</b> tab displays real-time graphs for <b>CPU Usage</b> and <b>Page File (PF) Usage</b>, along with totals for Handles, Threads, Processes, Physical Memory, Commit Charge, and Kernel Memory.</p>
					<p>You can adjust the refresh rate under <b>View -&gt; Update Speed</b> (High, Normal, Low, or Paused).</p>
				`,
			},
			tm_net_users: {
				id: 'tm_net_users',
				title: 'Networking and Users tabs',
				keywords: ['networking', 'adapter', 'users', 'logoff', 'disconnect'],
				html: `
					<h1>Networking and Users tabs</h1>
					<ul>
						<li><b>Networking</b> shows link speed, operational status, and utilization graphs for active network adapters.</li>
						<li><b>Users</b> lists users currently logged on to the computer and allows administrators to disconnect or log off sessions.</li>
					</ul>
				`,
			},
			tm_shortcuts: {
				id: 'tm_shortcuts',
				title: 'Keyboard shortcuts for Task Manager',
				keywords: ['shortcuts', 'ctrl+shift+esc'],
				html: `
					<h1>Keyboard shortcuts for Task Manager</h1>
					<table class="hh-table">
						<tr><th>Key</th><th>Action</th></tr>
						<tr><td><kbd>Ctrl+Shift+Esc</kbd></td><td>Open Task Manager directly</td></tr>
						<tr><td><kbd>F5</kbd></td><td>Refresh Now (when Update Speed is Paused)</td></tr>
						<tr><td><kbd>Delete</kbd></td><td>End selected task or process</td></tr>
					</table>
				`,
			},
		},
		index: [
			{ keyword: 'Applications tab', topicId: 'tm_apps' },
			{ keyword: 'CPU usage graph', topicId: 'tm_perf' },
			{ keyword: 'ending unresponsive programs', topicId: 'tm_apps' },
			{ keyword: 'memory usage', topicId: 'tm_perf' },
			{ keyword: 'Networking tab', topicId: 'tm_net_users' },
			{ keyword: 'Processes tab', topicId: 'tm_processes' },
			{ keyword: 'Task Manager overview', topicId: 'tm_overview' },
		],
	},

	regedit: {
		id: 'regedit',
		windowTitle: 'Registry Editor',
		defaultTopicId: 're_overview',
		toc: [
			{
				title: 'Registry Editor',
				topicId: 're_overview',
				children: [
					{ title: 'Registry Editor overview', topicId: 're_overview' },
					{ title: 'Structure of the registry', topicId: 're_structure' },
					{ title: 'View, add, and modify keys and values', topicId: 're_edit' },
					{ title: 'Find keys and values', topicId: 're_find' },
					{ title: 'Import and export registry files', topicId: 're_export' },
				],
			},
		],
		topics: {
			re_overview: {
				id: 're_overview',
				title: 'Registry Editor overview',
				keywords: ['overview', 'registry', 'regedit'],
				html: `
					<h1>Registry Editor overview</h1>
					<p>Registry Editor (Regedit.exe) lets you view, search, and modify settings in the Windows system registry, which stores configuration information for the operating system, hardware, and installed programs.</p>
					<div class="hh-note"><b>Warning</b><br>Incorrectly editing the registry may severely damage your system. Before making changes, export any branch you plan to modify.</div>
					<p>Related topics: <a href="#re_structure">Structure of the registry</a>, <a href="#re_edit">View, add, and modify keys and values</a>, <a href="#re_export">Import and export registry files</a>.</p>
				`,
			},
			re_structure: {
				id: 're_structure',
				title: 'Structure of the registry',
				keywords: ['hkey_classes_root', 'hkey_current_user', 'hkey_local_machine', 'hkey_users', 'hkey_current_config', 'hives'],
				html: `
					<h1>Structure of the registry</h1>
					<table class="hh-table">
						<tr><th>Subtree</th><th>Description</th></tr>
						<tr><td><b>HKEY_CLASSES_ROOT</b></td><td>File name extensions, COM class registrations, and shell associations.</td></tr>
						<tr><td><b>HKEY_CURRENT_USER</b></td><td>Configuration profile for the user currently logged on.</td></tr>
						<tr><td><b>HKEY_LOCAL_MACHINE</b></td><td>Hardware, software, and system configuration shared by all users.</td></tr>
						<tr><td><b>HKEY_USERS</b></td><td>All actively loaded user profiles and the default profile.</td></tr>
						<tr><td><b>HKEY_CURRENT_CONFIG</b></td><td>Current hardware profile used at startup.</td></tr>
					</table>
				`,
			},
			re_edit: {
				id: 're_edit',
				title: 'View, add, and modify keys and values',
				keywords: ['reg_sz', 'reg_dword', 'reg_binary', 'reg_multi_sz', 'reg_expand_sz', 'modify'],
				html: `
					<h1>View, add, and modify keys and values</h1>
					<p>Keys appear as folders in the left pane; values appear in the right pane. Common value data types include:</p>
					<ul>
						<li><b>REG_SZ</b>: Fixed-length text string.</li>
						<li><b>REG_DWORD</b>: 32-bit integer (displayed in hexadecimal or decimal).</li>
						<li><b>REG_BINARY</b>: Raw binary byte data.</li>
						<li><b>REG_MULTI_SZ</b>: Multiple strings separated by null characters.</li>
						<li><b>REG_EXPAND_SZ</b>: String containing environment variables such as <code>%SystemRoot%</code>.</li>
					</ul>
					<p>Double-click any value to modify its data, or use <b>Edit -&gt; New</b> to create a new key or value.</p>
				`,
			},
			re_find: {
				id: 're_find',
				title: 'Find keys and values',
				keywords: ['find', 'search', 'f3', 'favorites'],
				html: `
					<h1>Find keys and values</h1>
					<p>On the <b>Edit</b> menu, click <b>Find</b> (<kbd>Ctrl+F</kbd>), type the text to locate, choose whether to search <b>Keys</b>, <b>Values</b>, and <b>Data</b>, and click <b>Find Next</b>. Press <kbd>F3</kbd> to continue searching.</p>
					<p>You can bookmark frequently visited keys using the <b>Favorites</b> menu.</p>
				`,
			},
			re_export: {
				id: 're_export',
				title: 'Import and export registry files',
				keywords: ['import', 'export', 'reg file', 'backup'],
				html: `
					<h1>Import and export registry files</h1>
					<ul>
						<li>To back up a key or the entire registry, select the key and click <b>File -&gt; Export</b> to save a <code>.reg</code> file.</li>
						<li>To restore or merge settings from a <code>.reg</code> file, click <b>File -&gt; Import</b>.</li>
					</ul>
				`,
			},
		},
		index: [
			{ keyword: 'backing up the registry', topicId: 're_export' },
			{ keyword: 'data types (REG_SZ, REG_DWORD)', topicId: 're_edit' },
			{ keyword: 'exporting .reg files', topicId: 're_export' },
			{ keyword: 'finding keys and values', topicId: 're_find' },
			{ keyword: 'HKEY root keys', topicId: 're_structure' },
			{ keyword: 'Registry Editor overview', topicId: 're_overview' },
		],
	},

	charmap: {
		id: 'charmap',
		windowTitle: 'Character Map',
		defaultTopicId: 'cm_overview',
		toc: [
			{
				title: 'Character Map',
				topicId: 'cm_overview',
				children: [
					{ title: 'Character Map overview', topicId: 'cm_overview' },
					{ title: 'Copy special characters into a document', topicId: 'cm_copy' },
					{ title: 'Use Advanced view and Unicode search', topicId: 'cm_advanced' },
				],
			},
		],
		topics: {
			cm_overview: {
				id: 'cm_overview',
				title: 'Character Map overview',
				keywords: ['overview', 'unicode', 'symbols', 'fonts'],
				html: `
					<h1>Character Map overview</h1>
					<p>You can use Character Map to view the characters available in any installed font, copy individual symbols or accented letters to the Clipboard, and paste them into documents.</p>
					<p>Related topics: <a href="#cm_copy">Copy special characters into a document</a>, <a href="#cm_advanced">Use Advanced view and Unicode search</a>.</p>
				`,
			},
			cm_copy: {
				id: 'cm_copy',
				title: 'Copy special characters into a document',
				keywords: ['select', 'copy', 'paste', 'alt code'],
				html: `
					<h1>Copy special characters into a document</h1>
					<ol>
						<li>In the <b>Font</b> list, click the font you want to use.</li>
						<li>Click a character to inspect it, then click <b>Select</b> (or double-click the character) to add it to <b>Characters to copy</b>.</li>
						<li>Click <b>Copy</b>, switch to your document, and press <kbd>Ctrl+V</kbd> to paste.</li>
					</ol>
					<div class="hh-note"><b>Tip</b><br>For common characters, the status bar at the bottom-right shows the direct <kbd>Alt</kbd>+numeric keypad shortcut (for example, <b>Alt+0169</b> for the copyright symbol).</div>
				`,
			},
			cm_advanced: {
				id: 'cm_advanced',
				title: 'Use Advanced view and Unicode search',
				keywords: ['advanced view', 'unicode', 'search', 'character set'],
				html: `
					<h1>Use Advanced view and Unicode search</h1>
					<p>Select the <b>Advanced view</b> check box to filter by Character set (Unicode, Windows: Western, DOS), group by Unicode Subrange, jump directly to a hexadecimal code point in <b>Go to Unicode</b>, or search by character name.</p>
				`,
			},
		},
		index: [
			{ keyword: 'Advanced view', topicId: 'cm_advanced' },
			{ keyword: 'Alt+number keystrokes', topicId: 'cm_copy' },
			{ keyword: 'Character Map overview', topicId: 'cm_overview' },
			{ keyword: 'copying characters', topicId: 'cm_copy' },
			{ keyword: 'Unicode search', topicId: 'cm_advanced' },
		],
	},

	sndvol32: {
		id: 'sndvol32',
		windowTitle: 'Volume Control',
		defaultTopicId: 'sv_overview',
		toc: [
			{
				title: 'Volume Control',
				topicId: 'sv_overview',
				children: [
					{ title: 'Volume Control overview', topicId: 'sv_overview' },
					{ title: 'Adjust playback volume and mute', topicId: 'sv_playback' },
					{ title: 'Adjust recording levels and properties', topicId: 'sv_recording' },
				],
			},
		],
		topics: {
			sv_overview: {
				id: 'sv_overview',
				title: 'Volume Control overview',
				keywords: ['overview', 'audio', 'mixer', 'sound'],
				html: `
					<h1>Volume Control overview</h1>
					<p>Volume Control (Sndvol32.exe) lets you adjust the master playback volume, left/right speaker balance, and individual channel levels such as Wave, SW Synth, and CD Player.</p>
					<p>Related topics: <a href="#sv_playback">Adjust playback volume and mute</a>, <a href="#sv_recording">Adjust recording levels and properties</a>.</p>
				`,
			},
			sv_playback: {
				id: 'sv_playback',
				title: 'Adjust playback volume and mute',
				keywords: ['volume', 'balance', 'mute', 'wave', 'synth'],
				html: `
					<h1>Adjust playback volume and mute</h1>
					<ul>
						<li>Drag the vertical <b>Volume</b> slider up or down for Master Volume or any individual audio source.</li>
						<li>Drag the horizontal <b>Balance</b> slider to adjust left and right speaker output.</li>
						<li>Select <b>Mute all</b> (or a channel's <b>Mute</b> check box) to silence audio without changing slider positions.</li>
					</ul>
				`,
			},
			sv_recording: {
				id: 'sv_recording',
				title: 'Adjust recording levels and properties',
				keywords: ['recording', 'microphone', 'properties', 'advanced'],
				html: `
					<h1>Adjust recording levels and properties</h1>
					<ol>
						<li>On the <b>Options</b> menu, click <b>Properties</b>.</li>
						<li>Select <b>Playback</b> or <b>Recording</b>, check the volume controls you want to display, and click <b>OK</b>.</li>
						<li>To adjust bass and treble when supported by your sound card, on the <b>Options</b> menu, click <b>Advanced Controls</b>.</li>
					</ol>
				`,
			},
		},
		index: [
			{ keyword: 'balance, speaker', topicId: 'sv_playback' },
			{ keyword: 'muting audio', topicId: 'sv_playback' },
			{ keyword: 'recording controls', topicId: 'sv_recording' },
			{ keyword: 'Volume Control overview', topicId: 'sv_overview' },
		],
	},

	clipbrd: {
		id: 'clipbrd',
		windowTitle: 'ClipBook Viewer',
		defaultTopicId: 'cb_overview',
		toc: [
			{
				title: 'ClipBook Viewer',
				topicId: 'cb_overview',
				children: [
					{ title: 'ClipBook Viewer overview', topicId: 'cb_overview' },
					{ title: 'View, save, and clear Clipboard contents', topicId: 'cb_clipboard' },
				],
			},
		],
		topics: {
			cb_overview: {
				id: 'cb_overview',
				title: 'ClipBook Viewer overview',
				keywords: ['overview', 'clipboard', 'clipbook'],
				html: `
					<h1>ClipBook Viewer overview</h1>
					<p>ClipBook Viewer displays the current contents of the Windows Clipboard and lets you save snippets to your Local ClipBook or to <code>.clp</code> files for later reuse.</p>
					<p>Related topics: <a href="#cb_clipboard">View, save, and clear Clipboard contents</a>.</p>
				`,
			},
			cb_clipboard: {
				id: 'cb_clipboard',
				title: 'View, save, and clear Clipboard contents',
				keywords: ['clp', 'delete', 'save', 'view format'],
				html: `
					<h1>View, save, and clear Clipboard contents</h1>
					<ul>
						<li>To clear the Clipboard, on the <b>Edit</b> menu, click <b>Delete</b> (<kbd>Delete</kbd>).</li>
						<li>To save the current Clipboard contents to disk, on the <b>File</b> menu, click <b>Save As</b> to create a <code>.clp</code> file.</li>
						<li>Use the <b>View</b> menu to inspect alternative Clipboard formats (Text, Unicode Text, Bitmap, or Owner Display).</li>
					</ul>
				`,
			},
		},
		index: [
			{ keyword: 'clearing the Clipboard', topicId: 'cb_clipboard' },
			{ keyword: 'ClipBook Viewer overview', topicId: 'cb_overview' },
			{ keyword: 'saving .clp files', topicId: 'cb_clipboard' },
		],
	},

	mplay32: {
		id: 'mplay32',
		windowTitle: 'Media Player',
		defaultTopicId: 'mplay_overview',
		toc: [
			{
				title: 'Media Player',
				topicId: 'mplay_overview',
				children: [
					{ title: 'Media Player overview', topicId: 'mplay_overview' },
					{ title: 'Play and control media files', topicId: 'mplay_play' },
				],
			},
		],
		topics: {
			mplay_overview: {
				id: 'mplay_overview',
				title: 'Media Player overview',
				keywords: ['overview', 'wav', 'midi', 'avi', 'media'],
				html: `
					<h1>Media Player overview</h1>
					<p>Media Player (Mplay32.exe) plays multimedia files such as sound (.wav), MIDI (.mid), and video (.avi) clips, and lets you select clip ranges or copy media objects into other documents.</p>
					<p>Related topics: <a href="#mplay_play">Play and control media files</a>.</p>
				`,
			},
			mplay_play: {
				id: 'mplay_play',
				title: 'Play and control media files',
				keywords: ['open', 'play', 'pause', 'stop', 'auto repeat', 'selection'],
				html: `
					<h1>Play and control media files</h1>
					<ol>
						<li>On the <b>File</b> menu, click <b>Open</b> (<kbd>Ctrl+O</kbd>) and select a media file.</li>
						<li>Use the transport buttons along the bottom to <b>Play</b>, <b>Pause</b>, <b>Stop</b>, or step through the track.</li>
						<li>To loop playback automatically, on the <b>Edit</b> menu, click <b>Options</b> and select <b>Auto Repeat</b>.</li>
					</ol>
				`,
			},
		},
		index: [
			{ keyword: 'Auto Repeat', topicId: 'mplay_play' },
			{ keyword: 'Media Player overview', topicId: 'mplay_overview' },
			{ keyword: 'playing audio and video', topicId: 'mplay_play' },
		],
	},

	dxdiag: {
		id: 'dxdiag',
		windowTitle: 'DirectX Diagnostic Tool',
		defaultTopicId: 'dx_overview',
		toc: [
			{
				title: 'DirectX Diagnostic Tool',
				topicId: 'dx_overview',
				children: [
					{ title: 'DirectX Diagnostic Tool overview', topicId: 'dx_overview' },
					{ title: 'Test Display, Sound, and Input', topicId: 'dx_tests' },
					{ title: 'Save diagnostic information', topicId: 'dx_save' },
				],
			},
		],
		topics: {
			dx_overview: {
				id: 'dx_overview',
				title: 'DirectX Diagnostic Tool overview',
				keywords: ['overview', 'directx', 'dxdiag', 'troubleshoot'],
				html: `
					<h1>DirectX Diagnostic Tool overview</h1>
					<p>The DirectX Diagnostic Tool (DxDiag.exe) reports detailed information about the DirectX components and drivers installed on your system and lets you test video, sound, and input functionality.</p>
					<p>Related topics: <a href="#dx_tests">Test Display, Sound, and Input</a>, <a href="#dx_save">Save diagnostic information</a>.</p>
				`,
			},
			dx_tests: {
				id: 'dx_tests',
				title: 'Test Display, Sound, and Input',
				keywords: ['directdraw', 'direct3d', 'directsound', 'directinput'],
				html: `
					<h1>Test Display, Sound, and Input</h1>
					<ul>
						<li><b>System</b>: Displays OS version, processor, memory, and DirectX version.</li>
						<li><b>Display</b>: Shows video adapter details and provides <b>Test DirectDraw</b> and <b>Test Direct3D</b> buttons.</li>
						<li><b>Sound / Music</b>: Tests DirectSound audio playback and DirectMusic synthesizers.</li>
						<li><b>Input</b>: Lists DirectInput keyboard, mouse, and game controller devices.</li>
					</ul>
				`,
			},
			dx_save: {
				id: 'dx_save',
				title: 'Save diagnostic information',
				keywords: ['save all information', 'dxdiag.txt'],
				html: `
					<h1>Save diagnostic information</h1>
					<p>Click <b>Save All Information</b> at the bottom of the window to export a plain-text report (<code>DxDiag.txt</code>) that you can share with technical support.</p>
				`,
			},
		},
		index: [
			{ keyword: 'Direct3D and DirectDraw tests', topicId: 'dx_tests' },
			{ keyword: 'DirectX Diagnostic Tool overview', topicId: 'dx_overview' },
			{ keyword: 'DxDiag.txt report', topicId: 'dx_save' },
		],
	},

	osk: {
		id: 'osk',
		windowTitle: 'On-Screen Keyboard',
		defaultTopicId: 'osk_overview',
		toc: [
			{
				title: 'On-Screen Keyboard',
				topicId: 'osk_overview',
				children: [
					{ title: 'On-Screen Keyboard overview', topicId: 'osk_overview' },
					{ title: 'Typing modes and keyboard layouts', topicId: 'osk_modes' },
				],
			},
		],
		topics: {
			osk_overview: {
				id: 'osk_overview',
				title: 'On-Screen Keyboard overview',
				keywords: ['overview', 'accessibility', 'keyboard'],
				html: `
					<h1>On-Screen Keyboard overview</h1>
					<p>On-Screen Keyboard displays a visual keyboard on the screen so you can type into any active application using a mouse, switch, or other pointing device.</p>
					<p>Related topics: <a href="#osk_modes">Typing modes and keyboard layouts</a>.</p>
				`,
			},
			osk_modes: {
				id: 'osk_modes',
				title: 'Typing modes and keyboard layouts',
				keywords: ['click to select', 'hover to select', 'scanning', 'layout'],
				html: `
					<h1>Typing modes and keyboard layouts</h1>
					<ul>
						<li><b>Click to select</b>: Click individual on-screen keys with the mouse.</li>
						<li><b>Hover to select</b>: Pause the pointer over a key for a configurable duration to type it automatically.</li>
						<li><b>Joystick or key to select (Scanning)</b>: Highlights rows and keys sequentially for switch input.</li>
						<li>Use the <b>Keyboard</b> menu to switch between <b>Enhanced Keyboard</b>, <b>Standard Keyboard</b>, and 101/102/106-key layouts.</li>
					</ul>
				`,
			},
		},
		index: [
			{ keyword: 'hover typing mode', topicId: 'osk_modes' },
			{ keyword: 'keyboard layouts', topicId: 'osk_modes' },
			{ keyword: 'On-Screen Keyboard overview', topicId: 'osk_overview' },
		],
	},
};

export function resolveHelpBook(helpFile: string): HelpBook {
	const key = normalizeHelpFileKey(helpFile);
	if (key && HELP_BOOKS[key]) {
		return HELP_BOOKS[key];
	}
	const displayName = key
		? key[0].toUpperCase() + key.slice(1)
		: 'Windows';
	return {
		id: key || 'windows',
		windowTitle: `${displayName} Help`,
		defaultTopicId: 'generic_overview',
		toc: [
			{
				title: `${displayName} Help`,
				topicId: 'generic_overview',
				children: [
					{ title: `${displayName} overview`, topicId: 'generic_overview' },
					{ title: 'Using menus and keyboard shortcuts', topicId: 'generic_usage' },
				],
			},
		],
		topics: {
			generic_overview: {
				id: 'generic_overview',
				title: `${displayName} overview`,
				keywords: ['overview', 'help', key || 'windows'],
				html: `
					<h1>${escapeHtml(displayName)} overview</h1>
					<p>Welcome to HTML Help for <b>${escapeHtml(displayName)}</b>.</p>
					<p>Help file requested: <code>${escapeHtml(helpFile || '(default)')}</code>.</p>
					<p>Use the <b>Contents</b>, <b>Index</b>, and <b>Search</b> tabs on the left to browse topics. See also <a href="#generic_usage">Using menus and keyboard shortcuts</a>.</p>
				`,
			},
			generic_usage: {
				id: 'generic_usage',
				title: 'Using menus and keyboard shortcuts',
				keywords: ['menus', 'shortcuts', 'alt', 'f1'],
				html: `
					<h1>Using menus and keyboard shortcuts</h1>
					<ul>
						<li>Press <kbd>Alt</kbd> to activate the menu bar, then use arrow keys or underlined access keys to open menus.</li>
						<li>Press <kbd>F1</kbd> in most Windows applications to open Help Topics.</li>
						<li>Use <kbd>Ctrl+C</kbd>, <kbd>Ctrl+X</kbd>, and <kbd>Ctrl+V</kbd> to copy, cut, and paste text.</li>
					</ul>
				`,
			},
		},
		index: [
			{ keyword: `${displayName} overview`, topicId: 'generic_overview' },
			{ keyword: 'keyboard shortcuts', topicId: 'generic_usage' },
			{ keyword: 'menus', topicId: 'generic_usage' },
		],
	};
}

export function listBuiltinHelpBookIds(): string[] {
	return Object.keys(HELP_BOOKS);
}

export function searchHelpBook(book: HelpBook, query: string): HelpSearchResult[] {
	const terms = query
		.trim()
		.toLowerCase()
		.split(/\s+/)
		.filter((t) => t.length > 0);
	if (terms.length === 0) return [];

	const results: HelpSearchResult[] = [];
	for (const topic of Object.values(book.topics)) {
		const titleLower = topic.title.toLowerCase();
		const kwLower = (topic.keywords ?? []).join(' ').toLowerCase();
		const bodyLower = stripHtml(topic.html).toLowerCase();
		const haystack = `${titleLower} ${kwLower} ${bodyLower}`;
		if (!terms.every((t) => haystack.includes(t))) {
			continue;
		}
		let score = 0;
		for (const t of terms) {
			if (titleLower.includes(t)) score += 10;
			if (kwLower.includes(t)) score += 5;
			let idx = 0;
			while ((idx = bodyLower.indexOf(t, idx)) !== -1) {
				score += 1;
				idx += t.length;
			}
		}
		results.push({ topicId: topic.id, title: topic.title, score });
	}
	results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
	return results;
}

// ---------------------------------------------------------------------------
// Scoped CSS & Classic XP Icons for hh.exe
// ---------------------------------------------------------------------------

const ICON_HIDE = `<svg width="20" height="20" viewBox="0 0 20 20" shape-rendering="crispEdges" aria-hidden="true">
	<rect x="2" y="3" width="16" height="14" fill="#FFFFFF" stroke="#4B627D" stroke-width="1"/>
	<rect x="2" y="3" width="16" height="3" fill="#2A65C2" stroke="#1E4A93" stroke-width="1"/>
	<rect x="2" y="6" width="6" height="11" fill="#E3ECF8" stroke="#4B627D" stroke-width="1"/>
	<rect x="3" y="8" width="4" height="1" fill="#7D96B5"/>
	<rect x="3" y="10" width="3" height="1" fill="#7D96B5"/>
	<rect x="3" y="12" width="4" height="1" fill="#7D96B5"/>
	<path d="M15 11.5 L10 11.5 M12.5 9 L10 11.5 L12.5 14" fill="none" stroke="#1C6B28" stroke-width="1.6" stroke-linecap="square" stroke-linejoin="miter"/>
</svg>`;

const ICON_SHOW = `<svg width="20" height="20" viewBox="0 0 20 20" shape-rendering="crispEdges" aria-hidden="true">
	<rect x="2" y="3" width="16" height="14" fill="#FFFFFF" stroke="#4B627D" stroke-width="1"/>
	<rect x="2" y="3" width="16" height="3" fill="#2A65C2" stroke="#1E4A93" stroke-width="1"/>
	<rect x="2" y="6" width="6" height="11" fill="#E3ECF8" stroke="#4B627D" stroke-width="1"/>
	<rect x="3" y="8" width="4" height="1" fill="#7D96B5"/>
	<rect x="3" y="10" width="3" height="1" fill="#7D96B5"/>
	<rect x="3" y="12" width="4" height="1" fill="#7D96B5"/>
	<path d="M10 11.5 L15 11.5 M12.5 9 L15 11.5 L12.5 14" fill="none" stroke="#1C6B28" stroke-width="1.6" stroke-linecap="square" stroke-linejoin="miter"/>
</svg>`;

const ICON_BACK = `<img class="vo-hh-tb-img" src="/icons/windows-xp/go-previous.png" alt="" draggable="false">`;
const ICON_FORWARD = `<img class="vo-hh-tb-img" src="/icons/windows-xp/go-next.png" alt="" draggable="false">`;
const ICON_PRINT = `<img class="vo-hh-tb-img" src="/icons/windows-xp/document-print.png" alt="" draggable="false">`;
const ICON_OPTIONS = `<img class="vo-hh-tb-img" src="/icons/windows-xp/preferences-system.png" alt="" draggable="false">`;

const SVG_CHEVRON_DOWN = `<svg class="vo-hh-tb-caret" width="5" height="3" viewBox="0 0 5 3" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 0 L5 0 L2.5 3 Z" fill="#000000"/></svg>`;

const SVG_BOOK_CLOSED = `<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">
	<rect x="2" y="2" width="12" height="11" fill="#F4CE52" stroke="#6E4E12" stroke-width="1"/>
	<rect x="2" y="2" width="3" height="11" fill="#7C4D96" stroke="#4D2A63" stroke-width="1"/>
	<rect x="3" y="3" width="1" height="9" fill="#A676C2"/>
	<rect x="6" y="4" width="6" height="1" fill="#FFF3B8"/>
	<rect x="6" y="6" width="6" height="2" fill="#D9A826"/>
	<rect x="3" y="12" width="11" height="2" fill="#FFFFFF" stroke="#6E4E12" stroke-width="1"/>
</svg>`;

const SVG_BOOK_OPEN = `<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">
	<path d="M1 4 L8 5 L15 4 L15 13 L8 14 L1 13 Z" fill="#7C4D96" stroke="#4D2A63" stroke-width="1"/>
	<path d="M2 3 L8 4.5 L8 12.5 L2 11.5 Z" fill="#FFFFFF" stroke="#6E7D90" stroke-width="1"/>
	<path d="M14 3 L8 4.5 L8 12.5 L14 11.5 Z" fill="#F7FAFD" stroke="#6E7D90" stroke-width="1"/>
	<rect x="3" y="5" width="4" height="1" fill="#9BB0C7"/>
	<rect x="3" y="7" width="4" height="1" fill="#9BB0C7"/>
	<rect x="3" y="9" width="3" height="1" fill="#9BB0C7"/>
	<rect x="9" y="5" width="4" height="1" fill="#9BB0C7"/>
	<rect x="9" y="7" width="4" height="1" fill="#9BB0C7"/>
	<rect x="9" y="9" width="3" height="1" fill="#9BB0C7"/>
</svg>`;

const SVG_TOPIC_PAGE = `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
	<path d="M2.5 1.5 L9.5 1.5 L13.5 5.5 L13.5 14.5 L2.5 14.5 Z" fill="#FFFFFF" stroke="#6B7F97" stroke-width="1" shape-rendering="crispEdges"/>
	<path d="M9.5 1.5 L9.5 5.5 L13.5 5.5 Z" fill="#D6E4F5" stroke="#6B7F97" stroke-width="1" shape-rendering="crispEdges"/>
	<path d="M5.7 7.2 C5.7 6.0 6.5 5.2 7.8 5.2 C9.0 5.2 9.8 5.9 9.8 7.0 C9.8 7.8 9.3 8.3 8.5 8.8 C7.9 9.2 7.7 9.5 7.7 10.3" fill="none" stroke="#003399" stroke-width="1.6" stroke-linecap="square"/>
	<rect x="6.9" y="11.3" width="1.6" height="1.6" fill="#003399" shape-rendering="crispEdges"/>
</svg>`;

function ensureHelpViewerStyles(): void {
	if (typeof document === 'undefined') return;
	if (document.getElementById(STYLE_ELEMENT_ID)) return;

	const style = document.createElement('style');
	style.id = STYLE_ELEMENT_ID;
	style.textContent = `
.vo-hh-root {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	background: #ECE9D8;
	color: #000000;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	user-select: none;
	box-sizing: border-box;
	position: relative;
}
.vo-hh-root * {
	box-sizing: border-box;
}
.vo-hh-toolbar {
	display: flex;
	align-items: center;
	gap: 1px;
	padding: 2px 4px 3px 4px;
	background: #ECE9D8;
	border-bottom: 1px solid #ACA899;
	box-shadow: 0 1px 0 #FFFFFF;
	margin-bottom: 1px;
	flex-shrink: 0;
	position: relative;
	z-index: 4;
}
.vo-hh-tb-btn {
	display: inline-flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	min-width: 48px;
	height: 40px;
	padding: 2px 6px;
	border: 1px solid transparent;
	border-radius: 2px;
	background: transparent;
	color: #000000;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	line-height: 1.1;
	cursor: default;
	gap: 2px;
	position: relative;
}
.vo-hh-tb-btn:hover:not(:disabled),
.vo-hh-tb-btn.is-open {
	background: linear-gradient(180deg, #FBFBF8 0%, #ECE9D8 65%, #E3DFCE 100%);
	border-color: #B4B0A0;
	box-shadow: inset 1px 1px 0 #FFFFFF, inset -1px -1px 0 #D4D0C0;
}
.vo-hh-tb-btn:active:not(:disabled),
.vo-hh-tb-btn.is-open {
	background: #E0DCC8;
	border-color: #8F8B7C;
	box-shadow: inset 1px 1px 0 #ACA899, inset -1px -1px 0 #FFFFFF;
	padding-top: 3px;
	padding-bottom: 1px;
}
.vo-hh-tb-btn:disabled {
	color: #8D8B83;
	cursor: default;
}
.vo-hh-tb-btn:disabled .vo-hh-tb-icon {
	opacity: 0.42;
	filter: grayscale(1);
}
.vo-hh-tb-icon {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 20px;
	height: 20px;
	flex-shrink: 0;
}
.vo-hh-tb-img {
	width: 20px;
	height: 20px;
	display: block;
	image-rendering: auto;
	pointer-events: none;
}
.vo-hh-tb-label {
	display: inline-flex;
	align-items: center;
	gap: 3px;
	white-space: nowrap;
}
.vo-hh-tb-caret {
	display: inline-block;
	vertical-align: middle;
}
.vo-hh-tb-sep {
	width: 2px;
	height: 30px;
	margin: 0 3px;
	border-left: 1px solid #ACA899;
	border-right: 1px solid #FFFFFF;
	flex-shrink: 0;
}
.vo-hh-options-wrap {
	position: relative;
	display: inline-flex;
}
.vo-hh-options-menu {
	display: none;
	position: absolute;
	top: 100%;
	left: 0;
	min-width: 148px;
	padding: 2px;
	background: #FFFFFF;
	border: 1px solid #ACA899;
	box-shadow: 2px 2px 3px rgba(0, 0, 0, 0.25);
	z-index: 20;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vo-hh-options-menu.is-open {
	display: block;
}
.vo-hh-menu-item {
	display: flex;
	align-items: center;
	justify-content: space-between;
	width: 100%;
	padding: 3px 16px 3px 20px;
	border: 0;
	background: transparent;
	color: #000000;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	text-align: left;
	cursor: default;
	white-space: nowrap;
}
.vo-hh-menu-item:hover:not(:disabled) {
	background: #316AC5;
	color: #FFFFFF;
}
.vo-hh-menu-item:disabled {
	color: #ACA899;
}
.vo-hh-menu-sep {
	height: 1px;
	margin: 2px 2px;
	background: #ACA899;
}
.vo-hh-body {
	display: flex;
	flex: 1 1 auto;
	min-height: 0;
	overflow: hidden;
	background: #ECE9D8;
}
.vo-hh-nav {
	display: flex;
	flex-direction: column;
	width: 224px;
	min-width: 150px;
	max-width: 450px;
	flex-shrink: 0;
	padding: 4px 3px 4px 4px;
	background: #ECE9D8;
}
.vo-hh-nav.is-hidden {
	display: none;
}
.vo-hh-tabs {
	display: flex;
	align-items: flex-end;
	gap: 1px;
	padding-left: 2px;
	position: relative;
	z-index: 2;
}
.vo-hh-tab {
	padding: 3px 9px 2px 9px;
	margin-bottom: -1px;
	background: linear-gradient(180deg, #FFFFFF 0%, #F4F2EA 40%, #E3DFCE 100%);
	border: 1px solid #919B9C;
	border-bottom: 1px solid #919B9C;
	border-top-left-radius: 3px;
	border-top-right-radius: 3px;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	color: #000000;
	cursor: default;
}
.vo-hh-tab:hover:not(.is-active) {
	background: linear-gradient(180deg, #FFFDF5 0%, #F4F0E0 100%);
	border-top-color: #E68B2C;
	box-shadow: inset 0 2px 0 #FFC73C;
}
.vo-hh-tab.is-active {
	padding-top: 4px;
	padding-bottom: 4px;
	background: #FCFCFE;
	border-top-color: #E68B2C;
	border-bottom-color: #FCFCFE;
	box-shadow: inset 0 2px 0 #E68B2C, inset 0 3px 0 #FFC73C;
	font-weight: normal;
}
.vo-hh-tabpanel {
	display: none;
	flex-direction: column;
	flex: 1 1 auto;
	min-height: 0;
	padding: 6px;
	background: #FCFCFE;
	border: 1px solid #919B9C;
	box-shadow: inset -1px -1px 0 #E3E1D6;
	gap: 5px;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vo-hh-tabpanel.is-active {
	display: flex;
}
.vo-hh-inset {
	flex: 1 1 auto;
	min-height: 0;
	overflow: auto;
	background: #FFFFFF;
	border: 1px solid #7F9DB9;
	padding: 2px;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vo-hh-tree-list {
	list-style: none;
	margin: 0;
	padding: 0;
}
.vo-hh-tree-children {
	list-style: none;
	margin: 0 0 0 7px;
	padding: 0 0 0 11px;
	border-left: 1px dotted #9E9E9E;
}
.vo-hh-tree-children > li {
	position: relative;
}
.vo-hh-tree-children > li::before {
	content: '';
	position: absolute;
	left: -11px;
	top: 9px;
	width: 10px;
	height: 0;
	border-top: 1px dotted #9E9E9E;
}
.vo-hh-tree-row {
	display: flex;
	align-items: center;
	gap: 3px;
	padding: 1px 3px;
	cursor: default;
	white-space: nowrap;
	line-height: 16px;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vo-hh-tree-row:hover {
	text-decoration: underline;
}
.vo-hh-tree-row.is-selected {
	background: #316AC5;
	color: #FFFFFF;
	outline: 1px dotted #FFFF99;
	outline-offset: -1px;
}
.vo-hh-tree-row.is-selected:hover {
	text-decoration: none;
}
.vo-hh-tree-twisty {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 9px;
	height: 9px;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 9px;
	line-height: 7px;
	border: 1px solid #808080;
	background: #FFFFFF;
	color: #000000;
	flex-shrink: 0;
}
.vo-hh-tree-icon {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 16px;
	height: 16px;
	flex-shrink: 0;
}
.vo-hh-label {
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	color: #000000;
}
.vo-hh-input {
	width: 100%;
	height: 20px;
	padding: 1px 4px;
	border: 1px solid #7F9DB9;
	background: #FFFFFF;
	color: #000000;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	outline: none;
}
.vo-hh-input:focus {
	border-color: #316AC5;
}
.vo-hh-search-row {
	display: flex;
	gap: 4px;
	align-items: center;
}
.vo-hh-btn {
	padding: 2px 10px;
	height: 22px;
	background: linear-gradient(180deg, #FFFFFF 0%, #F3F2EC 55%, #E4E1D6 100%);
	border: 1px solid #003C74;
	border-radius: 3px;
	color: #000000;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	cursor: default;
	white-space: nowrap;
}
.vo-hh-btn:hover:not(:disabled) {
	box-shadow: inset 0 0 0 1px #F2B55A;
}
.vo-hh-btn:active:not(:disabled) {
	background: #DDD9CC;
	box-shadow: inset 1px 1px 1px rgba(0, 0, 0, 0.16);
}
.vo-hh-btn:disabled {
	color: #8D8B83;
	border-color: #C9C7BA;
	background: #F5F4EA;
	cursor: default;
}
.vo-hh-btn-row {
	display: flex;
	justify-content: flex-end;
	gap: 4px;
}
.vo-hh-list-item {
	padding: 1px 4px;
	cursor: default;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	line-height: 15px;
}
.vo-hh-list-item:hover {
	background: #EAF2FC;
}
.vo-hh-list-item.is-selected {
	background: #316AC5;
	color: #FFFFFF;
}
.vo-hh-empty {
	padding: 6px;
	color: #666666;
	font-style: italic;
}
.vo-hh-splitter {
	width: 4px;
	flex-shrink: 0;
	background: #ECE9D8;
	border-left: 1px solid #FFFFFF;
	border-right: 1px solid #ACA899;
	cursor: col-resize;
}
.vo-hh-splitter.is-hidden {
	display: none;
}
.vo-hh-viewer-wrap {
	flex: 1 1 auto;
	min-width: 0;
	display: flex;
	padding: 4px 4px 4px 2px;
	background: #ECE9D8;
}
.vo-hh-viewer {
	flex: 1 1 auto;
	min-width: 0;
	min-height: 0;
	overflow-y: auto;
	background: #FFFFFF;
	border: 1px solid #7F9DB9;
	box-shadow: inset 1px 1px 0 #ACA899;
	padding: 12px 16px 18px 16px;
	font-family: Verdana, Tahoma, sans-serif;
	font-size: 11px;
	line-height: 1.5;
	color: #000000;
	user-select: text;
}
.vo-hh-viewer h1 {
	margin: 0 0 9px 0;
	font-family: Verdana, Tahoma, sans-serif;
	font-size: 14px;
	font-weight: bold;
	color: #003399;
	border-bottom: 1px solid #D4DFEE;
	padding-bottom: 4px;
}
.vo-hh-viewer h2 {
	margin: 13px 0 5px 0;
	font-family: Verdana, Tahoma, sans-serif;
	font-size: 11px;
	font-weight: bold;
	color: #003399;
}
.vo-hh-viewer p {
	margin: 0 0 8px 0;
}
.vo-hh-viewer ul,
.vo-hh-viewer ol {
	margin: 4px 0 9px 0;
	padding-left: 20px;
}
.vo-hh-viewer li {
	margin: 2px 0;
}
.vo-hh-viewer a {
	color: #0000FF;
	text-decoration: underline;
	cursor: pointer;
}
.vo-hh-viewer a:visited {
	color: #800080;
}
.vo-hh-viewer a:hover {
	color: #0000FF;
}
.vo-hh-viewer .hh-note {
	margin: 10px 0;
	padding: 7px 10px;
	background: #F5F5E5;
	border: 1px solid #D6D2B8;
	border-left: 3px solid #003399;
}
.vo-hh-viewer .hh-table {
	width: 100%;
	border-collapse: collapse;
	margin: 8px 0 12px 0;
	font-size: 11px;
}
.vo-hh-viewer .hh-table th,
.vo-hh-viewer .hh-table td {
	border: 1px solid #CCCCCC;
	padding: 4px 7px;
	text-align: left;
	vertical-align: top;
}
.vo-hh-viewer .hh-table th {
	background: #ECE9D8;
	font-weight: bold;
	color: #000000;
}
.vo-hh-viewer kbd {
	display: inline-block;
	padding: 0 4px;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 10px;
	background: #F4F3EE;
	border: 1px solid #A8A699;
	border-radius: 2px;
	box-shadow: inset 0 -1px 0 #CCCCCC;
}
.vo-hh-viewer code {
	font-family: "Courier New", monospace;
	font-size: 11px;
	background: #F4F4F4;
	padding: 0 2px;
}
.vo-hh-statusbar {
	display: flex;
	align-items: center;
	gap: 2px;
	height: 20px;
	padding: 2px 4px;
	background: #ECE9D8;
	border-top: 1px solid #ACA899;
	box-shadow: inset 0 1px 0 #FFFFFF;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	color: #000000;
	flex-shrink: 0;
}
.vo-hh-status-pane {
	flex: 1 1 auto;
	min-width: 0;
	height: 16px;
	line-height: 14px;
	padding: 0 5px;
	border-top: 1px solid #ACA899;
	border-left: 1px solid #ACA899;
	border-right: 1px solid #FFFFFF;
	border-bottom: 1px solid #FFFFFF;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.vo-hh-status-pane.is-right {
	flex: 0 0 auto;
	min-width: 110px;
}
`;
	document.head.appendChild(style);
}

// ---------------------------------------------------------------------------
// Open / Manage HTML Help Windows in vibeOS
// ---------------------------------------------------------------------------

const openHelpWindows = new Map<string, DesktopWindow>();

function printTopicHtml(bookTitle: string, topic: HelpTopic): void {
	if (typeof document === 'undefined') return;
	const iframe = document.createElement('iframe');
	iframe.style.position = 'fixed';
	iframe.style.right = '0';
	iframe.style.bottom = '0';
	iframe.style.width = '0';
	iframe.style.height = '0';
	iframe.style.border = '0';
	document.body.appendChild(iframe);

	const doc = iframe.contentDocument;
	if (!doc) {
		iframe.remove();
		return;
	}
	doc.open();
	doc.write(`<!doctype html><html><head><title>${escapeHtml(bookTitle)} - ${escapeHtml(topic.title)}</title><style>
		body { font-family: Verdana, Tahoma, sans-serif; font-size: 11px; line-height: 1.5; color: #000; margin: 20px; }
		h1 { font-size: 14px; font-weight: bold; color: #003399; border-bottom: 1px solid #D4DFEE; padding-bottom: 4px; }
		h2 { font-size: 11px; font-weight: bold; color: #003399; }
		.hh-note { background: #F5F5E5; border: 1px solid #D6D2B8; border-left: 3px solid #003399; padding: 7px 10px; margin: 10px 0; }
		.hh-table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 11px; }
		.hh-table th, .hh-table td { border: 1px solid #CCC; padding: 4px 7px; text-align: left; }
		.hh-table th { background: #ECE9D8; }
		kbd { border: 1px solid #999; padding: 0 3px; font-size: 10px; }
	</style></head><body>${topic.html}</body></html>`);
	doc.close();
	try {
		iframe.contentWindow?.focus();
		iframe.contentWindow?.print();
	} catch {
		// Ignore print errors in restricted environments.
	}
	setTimeout(() => iframe.remove(), 1500);
}

export function openWin32HtmlHelp(
	api: DesktopAPI,
	helpFile: string,
	command = 0,
): DesktopWindow | null {
	if (command === HH_CLOSE_ALL || command === HELP_QUIT) {
		for (const win of Array.from(openHelpWindows.values())) {
			win.close();
		}
		openHelpWindows.clear();
		return null;
	}

	ensureHelpViewerStyles();
	const book = resolveHelpBook(helpFile);
	const existing = openHelpWindows.get(book.id);
	if (existing) {
		existing.focus();
		return existing;
	}

	const helpWin = api.openWindow({
		title: book.windowTitle,
		appId: `win32-hh-${book.id}`,
		icon: '/icons/windows-xp/help-browser.png',
		width: 720,
		height: 500,
		minWidth: 420,
		minHeight: 300,
		resizable: true,
		render: (win: DesktopWindow) => {
			const root = document.createElement('div');
			root.className = 'vo-hh-root';
			root.tabIndex = -1;

			// State
			const history: string[] = [];
			let historyIndex = -1;
			let currentTopicId = book.defaultTopicId;
			let navHidden = false;
			let optionsMenuOpen = false;
			let activeTab: 'contents' | 'index' | 'search' = 'contents';
			const expandedBooks = new Set<string>(book.toc.map((n) => n.title));
			let selectedIndexTopicId: string | null = book.index[0]?.topicId ?? null;
			let selectedSearchTopicId: string | null = null;
			let lastSearchResults: HelpSearchResult[] = [];

			// Toolbar
			const toolbar = document.createElement('div');
			toolbar.className = 'vo-hh-toolbar';

			const makeToolbarButton = (
				iconHtml: string,
				label: string,
				onClick: () => void,
				hasDropdown = false,
			) => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vo-hh-tb-btn';
				const iconSpan = document.createElement('span');
				iconSpan.className = 'vo-hh-tb-icon';
				iconSpan.innerHTML = iconHtml;
				const textSpan = document.createElement('span');
				textSpan.className = 'vo-hh-tb-label';
				if (hasDropdown) {
					textSpan.innerHTML = `${escapeHtml(label)}${SVG_CHEVRON_DOWN}`;
				} else {
					textSpan.textContent = label;
				}
				btn.append(iconSpan, textSpan);
				btn.addEventListener('click', onClick);
				return { btn, iconSpan, textSpan };
			};

			const toggleNavPane = () => {
				navHidden = !navHidden;
				navPane.classList.toggle('is-hidden', navHidden);
				splitter.classList.toggle('is-hidden', navHidden);
				hideBtn.iconSpan.innerHTML = navHidden ? ICON_SHOW : ICON_HIDE;
				hideBtn.textSpan.textContent = navHidden ? 'Show' : 'Hide';
				optToggleTabs.textContent = navHidden ? 'Show Tabs' : 'Hide Tabs';
			};

			const hideBtn = makeToolbarButton(ICON_HIDE, 'Hide', toggleNavPane);

			const goBack = () => {
				if (historyIndex > 0) {
					historyIndex -= 1;
					renderTopic(history[historyIndex], false);
				}
			};
			const goForward = () => {
				if (historyIndex < history.length - 1) {
					historyIndex += 1;
					renderTopic(history[historyIndex], false);
				}
			};
			const printCurrentTopic = () => {
				const topic = book.topics[currentTopicId] ?? book.topics[book.defaultTopicId];
				if (topic) printTopicHtml(book.windowTitle, topic);
			};

			const backBtn = makeToolbarButton(ICON_BACK, 'Back', goBack);
			const forwardBtn = makeToolbarButton(ICON_FORWARD, 'Forward', goForward);

			const sep = document.createElement('div');
			sep.className = 'vo-hh-tb-sep';

			const printBtn = makeToolbarButton(ICON_PRINT, 'Print', printCurrentTopic);

			// Options button + classic XP popup menu
			const optionsWrap = document.createElement('div');
			optionsWrap.className = 'vo-hh-options-wrap';

			const optionsMenu = document.createElement('div');
			optionsMenu.className = 'vo-hh-options-menu';

			const setOptionsOpen = (open: boolean) => {
				optionsMenuOpen = open;
				optionsMenu.classList.toggle('is-open', open);
				optionsBtn.btn.classList.toggle('is-open', open);
			};

			const optionsBtn = makeToolbarButton(
				ICON_OPTIONS,
				'Options',
				() => setOptionsOpen(!optionsMenuOpen),
				true,
			);

			const makeMenuItem = (label: string, onClick: () => void) => {
				const item = document.createElement('button');
				item.type = 'button';
				item.className = 'vo-hh-menu-item';
				item.textContent = label;
				item.addEventListener('click', () => {
					setOptionsOpen(false);
					onClick();
				});
				return item;
			};

			const makeMenuSep = () => {
				const el = document.createElement('div');
				el.className = 'vo-hh-menu-sep';
				return el;
			};

			const optToggleTabs = makeMenuItem('Hide Tabs', toggleNavPane);
			const optBack = makeMenuItem('Back', goBack);
			const optForward = makeMenuItem('Forward', goForward);
			const optHome = makeMenuItem('Home', () => renderTopic(book.defaultTopicId, true));
			const optRefresh = makeMenuItem('Refresh', () => renderTopic(currentTopicId, false));
			const optPrint = makeMenuItem('Print...', printCurrentTopic);

			optionsMenu.append(
				optToggleTabs,
				makeMenuSep(),
				optBack,
				optForward,
				optHome,
				makeMenuSep(),
				optRefresh,
				optPrint,
			);
			optionsWrap.append(optionsBtn.btn, optionsMenu);

			const onWindowMouseDown = (ev: MouseEvent) => {
				if (!optionsMenuOpen) return;
				const target = ev.target as Node | null;
				if (target && typeof optionsWrap.contains === 'function' && optionsWrap.contains(target)) {
					return;
				}
				setOptionsOpen(false);
			};
			window.addEventListener('mousedown', onWindowMouseDown);

			toolbar.append(hideBtn.btn, backBtn.btn, forwardBtn.btn, sep, printBtn.btn, optionsWrap);

			// Split body
			const body = document.createElement('div');
			body.className = 'vo-hh-body';

			// Left navigation pane
			const navPane = document.createElement('div');
			navPane.className = 'vo-hh-nav';

			const tabsBar = document.createElement('div');
			tabsBar.className = 'vo-hh-tabs';

			const tabContentsBtn = document.createElement('button');
			tabContentsBtn.type = 'button';
			tabContentsBtn.className = 'vo-hh-tab is-active';
			tabContentsBtn.textContent = 'Contents';

			const tabIndexBtn = document.createElement('button');
			tabIndexBtn.type = 'button';
			tabIndexBtn.className = 'vo-hh-tab';
			tabIndexBtn.textContent = 'Index';

			const tabSearchBtn = document.createElement('button');
			tabSearchBtn.type = 'button';
			tabSearchBtn.className = 'vo-hh-tab';
			tabSearchBtn.textContent = 'Search';

			tabsBar.append(tabContentsBtn, tabIndexBtn, tabSearchBtn);

			// Contents panel
			const contentsPanel = document.createElement('div');
			contentsPanel.className = 'vo-hh-tabpanel is-active';
			const tocInset = document.createElement('div');
			tocInset.className = 'vo-hh-inset';
			contentsPanel.appendChild(tocInset);

			// Index panel
			const indexPanel = document.createElement('div');
			indexPanel.className = 'vo-hh-tabpanel';
			const indexLabel = document.createElement('div');
			indexLabel.className = 'vo-hh-label';
			indexLabel.textContent = 'Type in the keyword to find:';
			const indexInput = document.createElement('input');
			indexInput.type = 'text';
			indexInput.className = 'vo-hh-input';
			const indexInset = document.createElement('div');
			indexInset.className = 'vo-hh-inset';
			const indexBtnRow = document.createElement('div');
			indexBtnRow.className = 'vo-hh-btn-row';
			const indexDisplayBtn = document.createElement('button');
			indexDisplayBtn.type = 'button';
			indexDisplayBtn.className = 'vo-hh-btn';
			indexDisplayBtn.textContent = 'Display';
			indexBtnRow.appendChild(indexDisplayBtn);
			indexPanel.append(indexLabel, indexInput, indexInset, indexBtnRow);

			// Search panel
			const searchPanel = document.createElement('div');
			searchPanel.className = 'vo-hh-tabpanel';
			const searchLabel1 = document.createElement('div');
			searchLabel1.className = 'vo-hh-label';
			searchLabel1.textContent = 'Type in the keyword to find:';
			const searchRow = document.createElement('div');
			searchRow.className = 'vo-hh-search-row';
			const searchInput = document.createElement('input');
			searchInput.type = 'text';
			searchInput.className = 'vo-hh-input';
			const searchListBtn = document.createElement('button');
			searchListBtn.type = 'button';
			searchListBtn.className = 'vo-hh-btn';
			searchListBtn.textContent = 'List Topics';
			searchRow.append(searchInput, searchListBtn);
			const searchLabel2 = document.createElement('div');
			searchLabel2.className = 'vo-hh-label';
			searchLabel2.textContent = 'Select Topic to display:';
			const searchInset = document.createElement('div');
			searchInset.className = 'vo-hh-inset';
			const searchBtnRow = document.createElement('div');
			searchBtnRow.className = 'vo-hh-btn-row';
			const searchDisplayBtn = document.createElement('button');
			searchDisplayBtn.type = 'button';
			searchDisplayBtn.className = 'vo-hh-btn';
			searchDisplayBtn.textContent = 'Display';
			searchDisplayBtn.disabled = true;
			searchBtnRow.appendChild(searchDisplayBtn);
			searchPanel.append(searchLabel1, searchRow, searchLabel2, searchInset, searchBtnRow);

			navPane.append(tabsBar, contentsPanel, indexPanel, searchPanel);

			// Draggable splitter
			const splitter = document.createElement('div');
			splitter.className = 'vo-hh-splitter';
			let draggingSplitter = false;
			let dragStartX = 0;
			let dragStartWidth = 220;

			const onSplitterMove = (ev: MouseEvent) => {
				if (!draggingSplitter) return;
				const next = Math.max(150, Math.min(450, dragStartWidth + (ev.clientX - dragStartX)));
				navPane.style.width = `${next}px`;
			};
			const onSplitterUp = () => {
				if (!draggingSplitter) return;
				draggingSplitter = false;
				window.removeEventListener('mousemove', onSplitterMove);
				window.removeEventListener('mouseup', onSplitterUp);
			};
			splitter.addEventListener('mousedown', (ev) => {
				if (ev.button !== 0) return;
				ev.preventDefault();
				draggingSplitter = true;
				dragStartX = ev.clientX;
				dragStartWidth = navPane.getBoundingClientRect().width;
				window.addEventListener('mousemove', onSplitterMove);
				window.addEventListener('mouseup', onSplitterUp);
			});

			// Right HTML topic viewport
			const viewerWrap = document.createElement('div');
			viewerWrap.className = 'vo-hh-viewer-wrap';
			const viewer = document.createElement('div');
			viewer.className = 'vo-hh-viewer';
			viewerWrap.appendChild(viewer);

			body.append(navPane, splitter, viewerWrap);

			// Classic XP sunken status bar
			const statusBar = document.createElement('div');
			statusBar.className = 'vo-hh-statusbar';
			const statusLeft = document.createElement('div');
			statusLeft.className = 'vo-hh-status-pane';
			statusLeft.textContent = 'Done';
			const statusRight = document.createElement('div');
			statusRight.className = 'vo-hh-status-pane is-right';
			statusRight.textContent = `${book.id}.chm`;
			statusBar.append(statusLeft, statusRight);

			root.append(toolbar, body, statusBar);

			// Tab switching
			const switchTab = (tab: 'contents' | 'index' | 'search') => {
				activeTab = tab;
				tabContentsBtn.classList.toggle('is-active', tab === 'contents');
				tabIndexBtn.classList.toggle('is-active', tab === 'index');
				tabSearchBtn.classList.toggle('is-active', tab === 'search');
				contentsPanel.classList.toggle('is-active', tab === 'contents');
				indexPanel.classList.toggle('is-active', tab === 'index');
				searchPanel.classList.toggle('is-active', tab === 'search');
				if (tab === 'index') indexInput.focus();
				if (tab === 'search') searchInput.focus();
			};
			tabContentsBtn.addEventListener('click', () => switchTab('contents'));
			tabIndexBtn.addEventListener('click', () => switchTab('index'));
			tabSearchBtn.addEventListener('click', () => switchTab('search'));

			// Contents tree rendering
			const expandParentsForTopic = (nodes: readonly HelpTocNode[], topicId: string): boolean => {
				for (const node of nodes) {
					if (node.topicId === topicId) return true;
					if (node.children && expandParentsForTopic(node.children, topicId)) {
						expandedBooks.add(node.title);
						return true;
					}
				}
				return false;
			};

			const renderTocList = (nodes: readonly HelpTocNode[], isChild: boolean): HTMLUListElement => {
				const ul = document.createElement('ul');
				ul.className = isChild ? 'vo-hh-tree-children' : 'vo-hh-tree-list';
				for (const node of nodes) {
					const li = document.createElement('li');
					const hasChildren = Boolean(node.children && node.children.length > 0);
					const isOpen = hasChildren && expandedBooks.has(node.title);

					const row = document.createElement('div');
					row.className = 'vo-hh-tree-row';
					if (!hasChildren && node.topicId === currentTopicId) {
						row.classList.add('is-selected');
					}

					if (hasChildren) {
						const twisty = document.createElement('span');
						twisty.className = 'vo-hh-tree-twisty';
						twisty.textContent = isOpen ? '-' : '+';
						row.appendChild(twisty);
					}

					const icon = document.createElement('span');
					icon.className = 'vo-hh-tree-icon';
					icon.innerHTML = hasChildren
						? (isOpen ? SVG_BOOK_OPEN : SVG_BOOK_CLOSED)
						: SVG_TOPIC_PAGE;

					const titleSpan = document.createElement('span');
					titleSpan.textContent = node.title;
					row.append(icon, titleSpan);

					row.addEventListener('click', () => {
						if (hasChildren) {
							if (expandedBooks.has(node.title)) {
								expandedBooks.delete(node.title);
							} else {
								expandedBooks.add(node.title);
							}
							if (node.topicId) {
								renderTopic(node.topicId, true);
							} else {
								renderToc();
							}
						} else if (node.topicId) {
							renderTopic(node.topicId, true);
						}
					});

					li.appendChild(row);
					if (hasChildren && isOpen && node.children) {
						li.appendChild(renderTocList(node.children, true));
					}
					ul.appendChild(li);
				}
				return ul;
			};

			const renderToc = () => {
				tocInset.innerHTML = '';
				tocInset.appendChild(renderTocList(book.toc, false));
			};

			// Index rendering
			const sortedIndex = [...book.index].sort((a, b) =>
				a.keyword.localeCompare(b.keyword, undefined, { sensitivity: 'base' }),
			);

			const renderIndexList = () => {
				const q = indexInput.value.trim().toLowerCase();
				const filtered = q
					? sortedIndex.filter((e) => e.keyword.toLowerCase().includes(q))
					: sortedIndex;
				indexInset.innerHTML = '';
				if (filtered.length === 0) {
					const empty = document.createElement('div');
					empty.className = 'vo-hh-empty';
					empty.textContent = 'No matching keywords.';
					indexInset.appendChild(empty);
					selectedIndexTopicId = null;
					indexDisplayBtn.disabled = true;
					return;
				}
				if (!filtered.some((e) => e.topicId === selectedIndexTopicId)) {
					selectedIndexTopicId = filtered[0].topicId;
				}
				indexDisplayBtn.disabled = false;
				for (const entry of filtered) {
					const item = document.createElement('div');
					item.className = 'vo-hh-list-item';
					if (entry.topicId === selectedIndexTopicId) {
						item.classList.add('is-selected');
					}
					item.textContent = entry.keyword;
					item.addEventListener('click', () => {
						selectedIndexTopicId = entry.topicId;
						renderIndexList();
						renderTopic(entry.topicId, true);
					});
					item.addEventListener('dblclick', () => {
						renderTopic(entry.topicId, true);
					});
					indexInset.appendChild(item);
				}
			};

			indexInput.addEventListener('input', () => {
				renderIndexList();
			});
			indexInput.addEventListener('keydown', (ev) => {
				if (ev.key === 'Enter' && selectedIndexTopicId) {
					ev.preventDefault();
					renderTopic(selectedIndexTopicId, true);
				}
			});
			indexDisplayBtn.addEventListener('click', () => {
				if (selectedIndexTopicId) {
					renderTopic(selectedIndexTopicId, true);
				}
			});

			// Search rendering
			const renderSearchResults = () => {
				searchInset.innerHTML = '';
				if (lastSearchResults.length === 0) {
					const empty = document.createElement('div');
					empty.className = 'vo-hh-empty';
					empty.textContent = searchInput.value.trim()
						? 'No topics found.'
						: 'Enter keywords and click List Topics.';
					searchInset.appendChild(empty);
					selectedSearchTopicId = null;
					searchDisplayBtn.disabled = true;
					return;
				}
				if (!lastSearchResults.some((r) => r.topicId === selectedSearchTopicId)) {
					selectedSearchTopicId = lastSearchResults[0].topicId;
				}
				searchDisplayBtn.disabled = false;
				for (const res of lastSearchResults) {
					const item = document.createElement('div');
					item.className = 'vo-hh-list-item';
					if (res.topicId === selectedSearchTopicId) {
						item.classList.add('is-selected');
					}
					item.textContent = res.title;
					item.addEventListener('click', () => {
						selectedSearchTopicId = res.topicId;
						renderSearchResults();
						renderTopic(res.topicId, true);
					});
					item.addEventListener('dblclick', () => {
						renderTopic(res.topicId, true);
					});
					searchInset.appendChild(item);
				}
			};

			const runSearch = () => {
				lastSearchResults = searchHelpBook(book, searchInput.value);
				selectedSearchTopicId = lastSearchResults[0]?.topicId ?? null;
				renderSearchResults();
			};
			searchListBtn.addEventListener('click', runSearch);
			searchInput.addEventListener('keydown', (ev) => {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					runSearch();
				}
			});
			searchDisplayBtn.addEventListener('click', () => {
				if (selectedSearchTopicId) {
					renderTopic(selectedSearchTopicId, true);
				}
			});

			// Topic rendering + history management
			const updateNavButtons = () => {
				const disableBack = historyIndex <= 0;
				const disableForward = historyIndex < 0 || historyIndex >= history.length - 1;
				backBtn.btn.disabled = disableBack;
				forwardBtn.btn.disabled = disableForward;
				optBack.disabled = disableBack;
				optForward.disabled = disableForward;
			};

			const renderTopic = (topicId: string, pushHistory: boolean) => {
				const topic = book.topics[topicId] ?? book.topics[book.defaultTopicId];
				if (!topic) return;
				if (pushHistory && history[historyIndex] !== topic.id) {
					history.splice(historyIndex + 1);
					history.push(topic.id);
					historyIndex = history.length - 1;
				}
				currentTopicId = topic.id;
				viewer.innerHTML = topic.html;
				viewer.scrollTop = 0;
				statusLeft.textContent = topic.title;
				expandParentsForTopic(book.toc, topic.id);
				renderToc();
				updateNavButtons();
			};

			// Intercept cross-topic links in topic HTML
			viewer.addEventListener('click', (ev) => {
				const target = (ev.target as HTMLElement | null)?.closest('a');
				if (!target) return;
				const href = target.getAttribute('href') || '';
				if (href.startsWith('#')) {
					ev.preventDefault();
					const targetId = href.slice(1);
					if (book.topics[targetId]) {
						renderTopic(targetId, true);
					}
				}
			});

			// Alt+Left / Alt+Right history navigation
			root.addEventListener('keydown', (ev) => {
				if (ev.altKey && ev.key === 'ArrowLeft' && historyIndex > 0) {
					ev.preventDefault();
					historyIndex -= 1;
					renderTopic(history[historyIndex], false);
				} else if (ev.altKey && ev.key === 'ArrowRight' && historyIndex < history.length - 1) {
					ev.preventDefault();
					historyIndex += 1;
					renderTopic(history[historyIndex], false);
				}
			});

			// Initial render
			renderIndexList();
			renderSearchResults();
			renderTopic(book.defaultTopicId, true);
			if (activeTab === 'contents') {
				renderToc();
			}

			win.content.appendChild(root);

			return () => {
				onSplitterUp();
				window.removeEventListener('mousedown', onWindowMouseDown);
				if (openHelpWindows.get(book.id) === win) {
					openHelpWindows.delete(book.id);
				}
			};
		},
	});

	openHelpWindows.set(book.id, helpWin);
	return helpWin;
}
