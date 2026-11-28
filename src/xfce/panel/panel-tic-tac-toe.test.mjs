import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	PanelTicTacToe, hasWinner, bestOpening, getMove, getLegalMoves, getRandomMove, getWinnerMove, cellsToHex, cellsToHex2, winnerHex,
	PLAYER_O, PLAYER_X, TIE, ONE, LEVEL_NOVICE, LEVEL_INTERMEDIATE, LEVEL_EXPERIENCED, LEVEL_EXPERT, GTK_RESPONSE_ACCEPT, GTK_RESPONSE_CLOSE,
} from './panel-tic-tac-toe.ts';

const board = cells => cellsToHex2(...cells.split('').map(c => c === 'X' ? PLAYER_X : c === 'O' ? PLAYER_O : 0));
const first = () => 0;

test('has_winner finds rows, columns, diagonals and ties', () => {
	assert.equal(hasWinner(board('XXX......')), winnerHex(PLAYER_X, board('XXX......')));
	assert.equal(hasWinner(board('O..O..O..')), winnerHex(PLAYER_O, board('O..O..O..')));
	assert.equal(hasWinner(board('..X.X.X..')), winnerHex(PLAYER_X, board('..X.X.X..')));
	assert.equal(hasWinner(board('XOXXOOOXX')), winnerHex(TIE, 0));
	assert.equal(hasWinner(board('XO.......')), 0);
	// an X cell never counts as an O
	assert.equal(hasWinner(board('OOX......')), 0);
});

test('opening moves and move helpers match the bit layout', () => {
	assert.equal(bestOpening(0, 7), 7);
	assert.equal(bestOpening(board('....O....'), 0), cellsToHex(ONE, 0, ONE, 0, 0, 0, ONE, 0, ONE));
	assert.equal(bestOpening(board('O........'), 0), cellsToHex(0, 0, 0, 0, ONE, 0, 0, 0, 0));
	assert.equal(bestOpening(board('.O.......'), 0), cellsToHex(ONE, 0, ONE, 0, ONE, 0, 0, ONE, 0));
	assert.equal(bestOpening(board('OX.......'), 0), 0);
	assert.equal(getLegalMoves(board('XO.......')), 0b111111100);
	assert.equal(getWinnerMove(board('XX.......'), PLAYER_X), 1 << 2);
	assert.equal(getRandomMove(0b100100, () => 1), 5);
	assert.equal(getRandomMove(0), -1);
});

test('levels: intermediate wins or blocks, experienced takes a corner, expert never loses an opening', () => {
	assert.equal(getMove(board('XX.OO....'), PLAYER_X, LEVEL_INTERMEDIATE, first), 2);
	assert.equal(getMove(board('X..OO....'), PLAYER_X, LEVEL_INTERMEDIATE, first), 5);
	assert.equal(getMove(board('X..OO....'), PLAYER_X, LEVEL_NOVICE, first), 1);
	assert.equal(getMove(0, PLAYER_X, LEVEL_EXPERIENCED, () => 3), 8);
	assert.equal(getMove(board('....O....'), PLAYER_X, LEVEL_EXPERT, first), 0);
	// O threatens 2-5-8: the expert blocks at 8
	assert.equal(getMove(board('X.O..O.X.'), PLAYER_X, LEVEL_EXPERT, first), 8);
	// X can win at 3 (0-3-6) before blocking O at 8
	assert.equal(getMove(board('X.O..OX..'), PLAYER_X, LEVEL_EXPERT, first), 3);
	assert.equal(getMove(board('XXX......'), PLAYER_X, LEVEL_NOVICE, first), -1);
});

function cells() {
	const labels = Array(9).fill(''), sensitive = Array(9).fill(true), colors = Array(9).fill(null);
	return {
		labels, sensitive, colors, level: LEVEL_INTERMEDIATE, destroyed: false,
		getLabelText: i => labels[i], setLabelText: (i, t) => { labels[i] = t; }, setButtonSensitive: (i, s) => { sensitive[i] = s; },
		resetLabelAttributes: i => { colors[i] = [0, 0, 0]; }, setLabelForeground: (i, r, g, b) => { colors[i] = [r, g, b]; },
		getLevel() { return this.level; }, destroy() { this.destroyed = true; },
	};
}

test('a game: the panel answers each click and the winner is highlighted', () => {
	const w = cells();
	// random(0, 2) == 1: the user starts; every random move takes the first option
	const game = new PanelTicTacToe(w, (begin, end) => end === 2 ? 1 : 0);
	game.init();
	assert.deepEqual(w.labels, Array(9).fill(''));
	game.buttonClicked(4);
	assert.equal(w.labels[4], 'O');
	assert.equal(w.labels.filter(l => l === 'X').length, 1);
	assert.equal(w.sensitive[4], false);
	// let O win on the middle column if the panel allows it
	const rest = [1, 7, 3, 5, 0, 2, 6, 8].filter(i => !w.labels[i]);
	for (const i of rest) { if (!w.sensitive.some(Boolean)) break; if (!w.labels[i]) game.buttonClicked(i); }
	assert.notEqual(hasWinner(game.getState()), 0);
	assert.equal(w.sensitive.every(s => !s), true);
	assert.ok(w.colors.some(c => c && c.join() !== '0,0,0'));

	game.response(GTK_RESPONSE_ACCEPT);
	assert.deepEqual(w.labels, Array(9).fill(''));
	assert.equal(w.sensitive.every(Boolean), true);
	game.response(GTK_RESPONSE_CLOSE);
	assert.equal(w.destroyed, true);

	// random(0, 2) == 0: the panel opens
	const opened = cells();
	new PanelTicTacToe(opened, () => 0).init();
	assert.equal(opened.labels.filter(l => l === 'X').length, 1);
});
