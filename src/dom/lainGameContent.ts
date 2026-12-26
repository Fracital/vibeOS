// Extracted content and configuration constants from https://3d.laingame.net/
// (index.html, notes.html, guide.html, scripts/modal.js, and game.html).

export const LAIN_GAME_URL = 'https://3d.laingame.net/game.html';

export interface LainStorageKeys {
	readonly lang: string;
	readonly keys: string;
	readonly gamepadKeys: string;
	readonly save: string;
	readonly legacySave: string;
	readonly dropdown: string;
}

export const LAIN_STORAGE_KEYS: LainStorageKeys = {
	lang: 'lainTSX-lang',
	keys: 'lainTSX-keys',
	gamepadKeys: 'lainTSX-gamepad-keys',
	save: 'lainTSX-save-v3',
	legacySave: 'lainSaveState',
	dropdown: 'lainTSX-dropdown-visible',
};

export interface LainLanguage {
	readonly code: string;
	readonly label: string;
}

export const LAIN_LANGUAGES: readonly LainLanguage[] = [
	{ code: 'en', label: 'English' },
	{ code: 'es-ES', label: 'Spanish' },
	{ code: 'de', label: 'German' },
	{ code: 'fr', label: 'French' },
	{ code: 'ja', label: 'Japanese' },
	{ code: 'ko', label: 'Korean' },
	{ code: 'pt-BR', label: 'Portuguese' },
	{ code: 'ru', label: 'Russian' },
	{ code: 'zh-CN', label: 'Chinese' },
];

export type LainActionName =
	| 'Left'
	| 'Right'
	| 'Up'
	| 'Down'
	| 'L1'
	| 'L2'
	| 'R1'
	| 'R2'
	| 'Circle'
	| 'Triangle'
	| 'Cross'
	| 'Square'
	| 'Select'
	| 'Start';

export interface LainKeybind {
	readonly index: number;
	readonly action: LainActionName;
	readonly icon: string;
	readonly description: string;
	readonly key: string;
}

export interface LainGamepadBind {
	readonly index: number;
	readonly action: LainActionName;
	readonly icon: string;
	readonly description: string;
	readonly buttonIndex: number;
	readonly buttonName: string;
}

export const LAIN_DEFAULT_KEYBINDS: readonly LainKeybind[] = [
	{ index: 0, action: 'Left', icon: '<-', description: 'Go left', key: 'arrowleft' },
	{ index: 1, action: 'Right', icon: '->', description: 'Go right', key: 'arrowright' },
	{ index: 2, action: 'Up', icon: '^', description: 'Go up', key: 'arrowup' },
	{ index: 3, action: 'Down', icon: 'v', description: 'Go down', key: 'arrowdown' },
	{ index: 4, action: 'L1', icon: 'L1', description: 'Rotate left', key: 'w' },
	{ index: 5, action: 'L2', icon: 'L2', description: 'Open level selector', key: 'e' },
	{ index: 6, action: 'R1', icon: 'R1', description: 'Rotate right', key: 'r' },
	{ index: 7, action: 'R2', icon: 'R2', description: 'Look up/down', key: 'q' },
	{ index: 8, action: 'Circle', icon: 'O', description: 'Confirm', key: 'x' },
	{ index: 9, action: 'Triangle', icon: 'Triangle', description: 'Menu', key: 'd' },
	{ index: 10, action: 'Cross', icon: 'X', description: 'Back', key: 'z' },
	{ index: 11, action: 'Square', icon: 'Square', description: 'Display node information', key: 's' },
	{ index: 12, action: 'Select', icon: 'SELECT', description: 'Menu', key: 'c' },
	{ index: 13, action: 'Start', icon: 'START', description: 'Start/Proceed', key: 'v' },
];

export const LAIN_DEFAULT_GAMEPAD_BINDS: readonly LainGamepadBind[] = [
	{ index: 0, action: 'Left', icon: '<-', description: 'Go left', buttonIndex: 14, buttonName: 'D-Left' },
	{ index: 1, action: 'Right', icon: '->', description: 'Go right', buttonIndex: 15, buttonName: 'D-Right' },
	{ index: 2, action: 'Up', icon: '^', description: 'Go up', buttonIndex: 12, buttonName: 'D-Up' },
	{ index: 3, action: 'Down', icon: 'v', description: 'Go down', buttonIndex: 13, buttonName: 'D-Down' },
	{ index: 4, action: 'L1', icon: 'L1', description: 'Rotate left', buttonIndex: 4, buttonName: 'LB' },
	{ index: 5, action: 'L2', icon: 'L2', description: 'Open level selector', buttonIndex: 6, buttonName: 'LT' },
	{ index: 6, action: 'R1', icon: 'R1', description: 'Rotate right', buttonIndex: 5, buttonName: 'RB' },
	{ index: 7, action: 'R2', icon: 'R2', description: 'Look up/down', buttonIndex: 7, buttonName: 'RT' },
	{ index: 8, action: 'Circle', icon: 'O', description: 'Confirm', buttonIndex: 1, buttonName: 'B' },
	{ index: 9, action: 'Triangle', icon: 'Triangle', description: 'Menu', buttonIndex: 3, buttonName: 'Y' },
	{ index: 10, action: 'Cross', icon: 'X', description: 'Back', buttonIndex: 0, buttonName: 'A' },
	{ index: 11, action: 'Square', icon: 'Square', description: 'Display node information', buttonIndex: 2, buttonName: 'X' },
	{ index: 12, action: 'Select', icon: 'SELECT', description: 'Menu', buttonIndex: 8, buttonName: 'Back' },
	{ index: 13, action: 'Start', icon: 'START', description: 'Start/Proceed', buttonIndex: 9, buttonName: 'Start' },
];

export interface LainMainIntro {
	readonly summary: string;
	readonly note: string;
	readonly notesUrl: string;
}

export const LAIN_MAIN_INTRO: LainMainIntro = {
	summary:
		'This is a web reimplementation of the Serial Experiments Lain PSX game with the aim to provide multi-language support.',
	note: 'Please make sure to read the notes before you start playing.',
	notesUrl: 'https://3d.laingame.net/notes.html',
};

export interface LainFaqLink {
	readonly label: string;
	readonly href: string;
}

export interface LainFaqItem {
	readonly question: string;
	readonly answer: string;
	readonly link?: LainFaqLink;
}

export const LAIN_MAIN_FAQ: readonly LainFaqItem[] = [
	{
		question: "I'm confused about the game.",
		answer: 'Amazing! That means the game is working properly.',
	},
	{
		question: "I'm extremely confused about the game and I'm not sure what I'm doing.",
		answer: 'Read the guide.',
		link: { label: 'guide', href: 'https://3d.laingame.net/guide.html' },
	},
	{
		question: 'Source code?',
		answer: 'On my GitHub.',
		link: { label: 'On my GitHub.', href: 'https://github.com/ad044/lainTSX' },
	},
	{
		question: 'I found an issue/have a suggestion/etc.',
		answer: 'Use the GitHub issue tracker and tell us about it!',
		link: { label: 'GitHub issue tracker', href: 'https://github.com/ad044/lainTSX/issues' },
	},
	{
		question: 'The game is stuck on an infinite loading screen!',
		answer: "Authorize User/Load Data is not a loading screen! It's the main menu. Press X.",
		link: { label: 'Press X.', href: 'https://3d.laingame.net/images/just_press_x_bro.gif' },
	},
];

export interface LainCreditEntry {
	readonly name: string;
	readonly role: string;
	readonly link?: LainFaqLink;
}

export const LAIN_CREDITS: readonly LainCreditEntry[] = [
	{ name: 'm35', role: 'Created jPSXdec/laintools, reverse engineering.' },
	{ name: 'ad', role: 'Main dev/project lead.' },
	{
		name: 'elliotcraft79',
		role: 'Programming help, reverse engineering, voice/sound effect extraction, extraction automation script, subtitle timing.',
	},
	{ name: 'Yukkuri', role: 'Programming/GLSL help, asset extraction, reverse engineering.' },
	{ name: 'spaztron64', role: 'Reverse engineering, sound extraction.' },
	{ name: 'Popcorn', role: 'Programming help.' },
	{ name: 'lelenium', role: 'Managing subtitles/translation, sprites.' },
	{ name: 'TheOneBuns', role: 'Fonts, help with Japanese.' },
	{ name: 'Phenomenal', role: 'Help with 3D stuff, fonts.' },
	{ name: 'wires', role: 'Help with asset extraction.' },
	{ name: 'oo', role: 'Help with Japanese.' },
	{ name: 'JToke', role: 'Help with shaders.' },
	{ name: 'Galaktion', role: 'Help with sprites.' },
	{ name: 'retard', role: 'Made 3D models.' },
	{ name: 'knobluch', role: 'Made 3D models.' },
	{ name: 'ridderhoff', role: 'Help with 3D stuff.' },
	{ name: 'claire', role: "Helped with Japanese and Lain's voice." },
	{ name: 'Lorenzo', role: 'Majority of the subtitle timing.' },
	{ name: 'mutronics', role: 'Subtitle timing, translation, owner of laingame.' },
	{ name: 'Shuji', role: 'Translation.' },
	{ name: 'Magikarp', role: 'Provided initial models for the rings.' },
	{ name: 'raw oatmeal', role: 'Writing the guide.' },
	{ name: 'Dawa', role: 'Coming up with the project name.' },
	{
		name: 'mutronics, lelenium, Lorenzo, elliotcraft79, Nichts, Mikix, shemishtameshel, espilya, Yokuba, oo, Shuji, TheOneBuns, claire, Eternofímero, Cal, Cena',
		role: 'Subtitle timing team.',
	},
	{
		name: 'DarcoldDestolle, Gigoteur, Pierre Missègue, atomheartother',
		role: 'French translation.',
	},
	{ name: 'publicdesert, Sealtyth, Doftos, dogukan57', role: 'German translation.' },
	{ name: 'RadioYamashita, Dylan Del Castillo Dunn Meynell', role: 'Japanese transcript.' },
	{ name: 'Cyle, Chair Broken, aeon, Mainu, karuhaku, pb29', role: 'Korean translation.' },
	{
		name: 'LaCreatura, Brenner da Costa, Fuka, Lucas Emanuel, workingsea, lucasafshc, Sudonyn, Layla Dead',
		role: 'Portuguese, Brazilian translation.',
	},
	{
		name: 'AstartaHao, cherrydrum, Dolamroth, FormerSmoker, Ilya, Kamagata Emiko, mutronics, Oldovschik, Shouner, tsu, Va1 V3R',
		role: 'Russian translation.',
	},
	{
		name: 'eternofímero, ElZy1ncc, Yamete, W0nder0ofE, Argentino, joaquin_masimelli, rAleksandrrr_43, halosesparta, PiWter, Cyberpunker00, AndriaSarif, alfonso.castillo227, bbbaaalllsss, zodismegalame, loki123p, diechie, agiosilysion, ljarcosroman',
		role: 'Spanish translation.',
	},
	{
		name: 'yfzcsc, RtekiX, jkie, 550230171hxy, Quintuplicate, parrotistic, sutangxiao, sions, ys4938510, wrh1024, ailes, ZJL, Kuila14, MayQueen',
		role: 'Chinese Simplified translation.',
	},
	{ name: 'psx.lain.pl team', role: 'Providing the base translation.' },
	{ name: 'INITIATE', role: 'Helping the project gain recognition initially.' },
	{
		name: 'Poimandres',
		role: 'Special thanks to Poimandres for answering all the dumb questions I had while programming and creating the amazing libraries used in the initial implementation of this project.',
		link: { label: 'Poimandres', href: 'https://x.com/pmndrs' },
	},
];

export interface LainContentSection {
	readonly title: string;
	readonly paragraphs: readonly string[];
}

export const LAIN_NOTES_SECTIONS: readonly LainContentSection[] = [
	{
		title: 'Saving/loading progress',
		paragraphs: [
			'The game autosaves every time you navigate to a node/finish viewing one.',
			'On the PSX version Authorize User starts a new game, and Load Data loads an already saved game. In lainTSX Authorize User will start a new game OR load an existing one if it is present, only overriding the player name. I felt that this was more intuitive.',
			'You can reset your save file from the options menu in the top right corner.',
		],
	},
	{
		title: 'Performance',
		paragraphs: [
			"If it's your first time playing the game, loading it might take a while. Subsequent website visits will be much faster once the browser caches all the assets. Be aware that gameplay already starts at the \"Authorize User/Load data\" screen, it's not a loading screen.",
		],
	},
	{
		title: 'Sounds',
		paragraphs: [
			"Browsers require user permission to autoplay audio. If you're not hearing any sound effects, just click somewhere around the page.",
			"We've also had an issue where the player left the game idle for 30~ mins, and the browser's autoplay permissions reset. Again, if this happens to you, just click around the page and it'll get fixed.",
		],
	},
	{
		title: 'Options',
		paragraphs: [
			'You can change the language of the subtitles, rebind the keys, and export/import the save file and more using the options menu by clicking the button at the top right corner.',
		],
	},
];

export interface LainGuideFileType {
	readonly name: string;
	readonly code: string;
	readonly description: string;
}

export interface LainGuideSection {
	readonly title: string;
	readonly paragraphs: readonly string[];
	readonly fileTypes?: readonly LainGuideFileType[];
	readonly spoiler?: boolean;
}

export const LAIN_GUIDE_SECTIONS: readonly LainGuideSection[] = [
	{
		title: 'Overview',
		paragraphs: [
			'Welcome to lainTSX: a web-based, open source, English recreation of the underappreciated 1998 PlayStation game Serial Experiments Lain. In an interview with character designer Yoshitoshi Abe, he said that the game started development before the far better known anime of the same name, which means that SEL was intended to be a mixed media project. Unfortunately, the game never took off as well as its television counterpart and ended up getting left in the dust. Although you could experience either the game or the anime first, the game will make more sense if you have seen the anime and not so much vise-versa.',
			"As for how to actually play lainTSX, that's a bit trickier to explain. This isn't really a video game and I'd even struggle to call it a visual novel (although it is closer to the latter). The \"gameplay\" revolves around selecting files in a menu and eventually getting to experience all of them.",
		],
	},
	{
		title: 'File types',
		paragraphs: ['The file types are:'],
		fileTypes: [
			{ name: "Touko's Diary", code: 'Tda', description: "Touko's personal thoughts." },
			{ name: "Lain's Diary", code: 'Lda', description: "Lain's personal thoughts." },
			{ name: 'Counseling', code: 'Cou', description: 'Interactions between Touko and Lain.' },
			{ name: 'Diagnosis', code: 'Dia', description: "Touko's diagnosis of Lain." },
			{ name: 'Digital Camera', code: 'Dc', description: 'Video clips.' },
			{ name: 'Polytan', code: 'P2', description: "parts of Lain's bear, Polytan." },
			{ name: 'Saisei-kun', code: 'SSkn', description: 'upgrades needed to access more nodes.' },
			{ name: 'Gate Passes', code: 'GaTE', description: 'upgrades needed to access Site B.' },
			{ name: 'Talk', code: 'TaK', description: 'Random quotes by Lain.' },
		],
	},
	{
		title: 'Nodes and navigation',
		paragraphs: [
			"At the beginning, you'll see an odd and clunky hub with a bunch of blue orbs. This is the main menu, so you better get used to it. Those orbs are called nodes, and they each represent a specific file. Blue nodes haven't been assessed yet and grey nodes have. If a node you already went through is still blue, that means you haven't actually listened/watched all of it. There's a progress bar on the top right of the screen which will show how far you are into the clip, so I recommend checking that before leaving the file.",
			"Now that you have all these files at your disposal, you're probably extremely overwhelmed. \"Oh no,\" you might be saying to yourself. \"How will I be able to experience this story in a streamlined, linear order?\" Try as much as you want to go in a straightforward path, but the game will constantly discourage you. There is no direct order to experience everything in, even with the individual files being numbered and each level being a direct progression from the last. Even having gone through all the collectibles and upgrades, there's still a ton of stuff you haven't yet unlocked. As you chug through the game, more and more files will pile up. On top of this, each audio file contains three key words of literal or thematic importance, and each word brings you to a file that will most likely be on a completely different level. I strongly believe that part of the artistic vision behind this game was to have players jump around the map and experience it in their own unique order through whichever key words or plot elements they find themselves most interested in. Take this however you want and go through the files in whatever way you find the most engaging. Personally, I took full advantage of this unique system and found myself loving the game even more for it. It becomes a bit tedious when you only have a few nodes left since you're booted so often to files you've already gone through, so at that point I just directly exited out of files after listening to them and selected the blue node closest to me.",
		],
	},
	{
		title: 'Site B',
		paragraphs: [
			"Once every single node on all twenty-two levels has become gray, it's time for you to go to Site B! This is a direct continuation of the story in Site A, and there are only thirteen levels this time around. There are no P2 or GaTE files in Site B, but you will have to find three more SSkn files before you can freely access everything you see. There's also a one-shot manga called Serial Experiments Lain: The Nightmare of Fabrication that takes place sometime during the events of Site B, so you're gonna want to read that.",
			'Everything below this line is post-game, so you should have watched the ending before reading this final paragraph.',
		],
	},
	{
		title: 'Post-game',
		spoiler: true,
		paragraphs: [
			"After watching the final cutscene and pressing continue, you will be booted back to Site A. This time, there are a ton of added blue nodes! While some of these are useful or add to the story, there's a new file type labeled TaK which is pretty much just a five-second quote from Lain. A majority of these new nodes are TaK files. If you want to unlock even more stuff, you will have to go through each and every one of these; there are one-hundred and twenty-one in total, counting those on both sites. After all your nodes are gray once again, watch the ending and you'll get the remaining nodes - sixty-one of which are more TaK files. If you grind your way through all of these and watch the ending once again, you'll get... nothing. This is it. You're done. The post-game is pretty arduous (although that's probably part of the point), so you decide if you're Lain enough to complete it.",
		],
	},
];
