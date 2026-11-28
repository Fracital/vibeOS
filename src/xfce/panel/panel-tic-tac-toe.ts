// xfce4-panel e801d6e2, panel/panel-tic-tac-toe.c.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>.
// The game code has been taken (with adjustments) from the javascript
// game of Stephen Ostermiller: http://ostermiller.org/calc/tictactoe.html.
// GPL-2.0-or-later.
//
// The board state packs two bits per cell (ONE, PLAYER_O, PLAYER_X) as in
// the C. The dialog widgets are reached through TicTacToeWidgets so the
// game runs in Node tests; the view builds them with vgtk.

export const LEVEL_NOVICE = 0;
export const LEVEL_INTERMEDIATE = 1;
export const LEVEL_EXPERIENCED = 2;
export const LEVEL_EXPERT = 3;

export const ONE = 1;
export const PLAYER_O = 2;
export const PLAYER_X = 3;
export const TIE = 4;

export const GTK_RESPONSE_ACCEPT = -3;
export const GTK_RESPONSE_CLOSE = -7;

export function cellsToHex(...c: number[]): number {
	return c[0] << 0 | c[1] << 1 | c[2] << 2 | c[3] << 3 | c[4] << 4 | c[5] << 5 | c[6] << 6 | c[7] << 7 | c[8] << 8;
}

export function cellsToHex2(...c: number[]): number {
	return c[0] << 0 | c[1] << 2 | c[2] << 4 | c[3] << 6 | c[4] << 8 | c[5] << 10 | c[6] << 12 | c[7] << 14 | c[8] << 16;
}

export function winnerHex(winner: number, state: number): number {
	return ((winner - 1) << 18) | state;
}

// g_random_int_range (begin, end): an integer in [begin, end)
export type RandomIntRange = (begin: number, end: number) => number;
export const gRandomIntRange: RandomIntRange = (begin, end) => begin + Math.floor(Math.random() * (end - begin));

const ALL_O = cellsToHex2(PLAYER_O, PLAYER_O, PLAYER_O, PLAYER_O, PLAYER_O, PLAYER_O, PLAYER_O, PLAYER_O, PLAYER_O);

// panel_tic_tac_toe_has_winner
export function hasWinner(state: number): number {
	const matches = [
		// horizontal
		cellsToHex2(ONE, ONE, ONE, 0, 0, 0, 0, 0, 0),
		cellsToHex2(0, 0, 0, ONE, ONE, ONE, 0, 0, 0),
		cellsToHex2(0, 0, 0, 0, 0, 0, ONE, ONE, ONE),

		// vertical
		cellsToHex2(ONE, 0, 0, ONE, 0, 0, ONE, 0, 0),
		cellsToHex2(0, ONE, 0, 0, ONE, 0, 0, ONE, 0),
		cellsToHex2(0, 0, ONE, 0, 0, ONE, 0, 0, ONE),

		// diagonal
		cellsToHex2(ONE, 0, 0, 0, ONE, 0, 0, 0, ONE),
		cellsToHex2(0, 0, ONE, 0, ONE, 0, ONE, 0, 0),
	];

	for (const match of matches) {
		// x wins
		const playerX = match * PLAYER_X;
		if ((state & playerX) === playerX) return winnerHex(PLAYER_X, playerX);

		// o wins: masked with the X pattern, so X cells (11) never match O (10)
		const playerO = match * PLAYER_O;
		if ((state & playerX) === playerO) return winnerHex(PLAYER_O, playerO);
	}

	// tie
	if ((state & ALL_O) === ALL_O) return winnerHex(TIE, 0);

	// no winner or tie
	return 0;
}

// panel_tic_tac_toe_best_opening
export function bestOpening(state: number, possibleInitialMoves: number): number {
	// no moves yet, return the valid initial moves
	if (state === 0) return possibleInitialMoves;

	const mask = state & ALL_O;

	// user took the center, pick a corner
	if (mask === cellsToHex2(0, 0, 0, 0, PLAYER_O, 0, 0, 0, 0))
		return cellsToHex(ONE, 0, ONE, 0, 0, 0, ONE, 0, ONE);

	// user took a corner, pick the center
	if (mask === cellsToHex2(PLAYER_O, 0, 0, 0, 0, 0, 0, 0, 0)
		|| mask === cellsToHex2(0, 0, PLAYER_O, 0, 0, 0, 0, 0, 0)
		|| mask === cellsToHex2(0, 0, 0, 0, 0, 0, PLAYER_O, 0, 0)
		|| mask === cellsToHex2(0, 0, 0, 0, 0, 0, 0, 0, PLAYER_O))
		return cellsToHex(0, 0, 0, 0, ONE, 0, 0, 0, 0);

	// user took an edge, pick something in the same diagonal
	if (mask === cellsToHex2(0, PLAYER_O, 0, 0, 0, 0, 0, 0, 0))
		return cellsToHex(ONE, 0, ONE, 0, ONE, 0, 0, ONE, 0);
	if (mask === cellsToHex2(0, 0, 0, PLAYER_O, 0, 0, 0, 0, 0))
		return cellsToHex(ONE, 0, 0, 0, ONE, ONE, ONE, 0, 0);
	if (mask === cellsToHex2(0, 0, 0, 0, 0, PLAYER_O, 0, 0, 0))
		return cellsToHex(0, 0, ONE, ONE, ONE, 0, 0, 0, ONE);
	if (mask === cellsToHex2(0, 0, 0, 0, 0, 0, 0, PLAYER_O, 0))
		return cellsToHex(0, ONE, 0, 0, ONE, 0, ONE, 0, ONE);

	// no best opening move possible
	return 0;
}

// panel_tic_tac_toe_get_random_move
export function getRandomMove(moves: number, random: RandomIntRange = gRandomIntRange): number {
	let nMoves = 0;

	// count number of moves in the state
	for (let i = 0; i < 9; i++) if ((moves & (1 << i)) !== 0) nMoves++;

	if (nMoves > 0) {
		// return one random move from the state
		const seed = random(0, nMoves);
		nMoves = 0;
		for (let i = 0; i < 9; i++) {
			if ((moves & (1 << i)) !== 0 && nMoves++ === seed) return i;
		}
		throw Error('panel_assert_not_reached');
	}

	// no move possible
	return -1;
}

// panel_tic_tac_toe_get_legal_moves
export function getLegalMoves(state: number): number {
	let moves = 0;
	for (let i = 0; i < 9; i++) if ((state & (1 << (i * 2 + 1))) === 0) moves |= 1 << i;
	return moves;
}

// panel_tic_tac_toe_get_winner_move
export function getWinnerMove(state: number, player: number): number {
	for (let i = 0; i < 9; i++)
		if ((state & (1 << (i * 2 + 1))) === 0)
			if (hasWinner(state | (player << (i * 2))) !== 0) return 1 << i;
	return 0;
}

// panel_tic_tac_toe_get_move_rate
export function getMoveRate(state: number, move: number, moveFor: number, nextTurn: number, limit: number, depth: number): number {
	const newState = state | (nextTurn << (move * 2));

	// check if this new state has a winner or tie
	const winner = hasWinner(newState);
	if (winner === winnerHex(TIE, 0)) return 0;
	if (winner !== 0) return moveFor === nextTurn ? 10 - depth : depth - 10;

	let rate = moveFor === nextTurn ? 999 : -999;
	if (depth === limit) return rate;

	const legalMoves = getLegalMoves(newState);
	for (let i = 0; i < 9; i++) {
		if ((legalMoves & (1 << i)) !== 0) {
			const value = getMoveRate(newState, i, moveFor, nextTurn === PLAYER_O ? PLAYER_X : PLAYER_O, 10 - Math.abs(rate), depth + 1);
			if (Math.abs(value) !== 999) {
				if ((moveFor === nextTurn && value < rate) || (moveFor !== nextTurn && value > rate)) rate = value;
			}
		}
	}

	return rate;
}

// panel_tic_tac_toe_get_move
export function getMove(state: number, player: number, level: number, random: RandomIntRange = gRandomIntRange): number {
	let moves = 0;
	let move = -1;

	const winner = hasWinner(state);
	if (winner === 0) {
		const legalMoves = getLegalMoves(state);

		// the C switch falls through EXPERIENCED -> INTERMEDIATE -> NOVICE
		let step = level;
		if (step === LEVEL_EXPERT) {
			// just take a random position on the first move
			const firstMoves = cellsToHex(ONE, ONE, ONE, ONE, ONE, ONE, ONE, ONE, ONE);
			moves = bestOpening(state, firstMoves);
			if (moves === 0) {
				// find the moves with the best rate
				let rate = -999;
				for (let i = 0; i < 9; i++) {
					if ((legalMoves & (1 << i)) === 0) continue;
					const value = getMoveRate(state, i, player, player, 15, 1);
					if (value > rate) {
						// found a better game, reset moves
						rate = value;
						moves = 0;
					}

					// add the moves with the current rating
					if (rate === value) moves |= 1 << i;
				}
			}
			step = -1;
		}
		if (step === LEVEL_EXPERIENCED) {
			// take a corner on the first move
			const firstMoves = cellsToHex(ONE, 0, ONE, 0, 0, 0, ONE, 0, ONE);
			moves = bestOpening(state, firstMoves);
			step = moves !== 0 ? -1 : LEVEL_INTERMEDIATE;
		}
		if (step === LEVEL_INTERMEDIATE) {
			// try to find a winning move
			moves = getWinnerMove(state, PLAYER_X);
			if (moves === 0) {
				// try to find a blocking move
				moves = getWinnerMove(state, PLAYER_O);
			}
			step = moves !== 0 ? -1 : LEVEL_NOVICE;
		}
		if (step === LEVEL_NOVICE) moves = legalMoves;

		move = getRandomMove(moves, random);
	}

	return move;
}

// The widgets of one cell and the dialog, as the game uses them
export interface TicTacToeWidgets {
	getLabelText(cell: number): string;
	setLabelText(cell: number, text: string): void;
	setButtonSensitive(cell: number, sensitive: boolean): void;
	// pango attribute lists; colors are pango 16-bit components
	resetLabelAttributes(cell: number): void;
	setLabelForeground(cell: number, red: number, green: number, blue: number): void;
	getLevel(): number;
	destroy(): void;
}

// G_DEFINE_FINAL_TYPE (PanelTicTacToe, panel_tic_tac_toe, XFCE_TYPE_TITLED_DIALOG):
// class_init installs the response handler; init builds the board and
// calls new_game.
export class PanelTicTacToe {
	constructor(readonly widgets: TicTacToeWidgets, readonly random: RandomIntRange = gRandomIntRange) {}

	// the last statement of panel_tic_tac_toe_init
	init(): void {
		this.newGame();
	}

	// panel_tic_tac_toe_response
	response(responseId: number): void {
		if (responseId === GTK_RESPONSE_ACCEPT) {
			// new game
			this.newGame();
		} else {
			this.widgets.destroy();
		}
	}

	// panel_tic_tac_toe_get_state
	getState(): number {
		let state = 0;
		for (let i = 0; i < 9; i++) {
			const text = this.widgets.getLabelText(i);
			let value: number;
			if (text.startsWith('X')) value = PLAYER_X;
			else if (text.startsWith('O')) value = PLAYER_O;
			else continue;
			state |= value << (i * 2);
		}
		return state;
	}

	// panel_tic_tac_toe_move
	move(): void {
		const state = this.getState();
		const level = this.widgets.getLevel();
		const move = getMove(state, PLAYER_X, level, this.random);
		if (move !== -1) {
			this.widgets.setButtonSensitive(move, false);
			this.widgets.setLabelText(move, 'X');
		}
	}

	// panel_tic_tac_toe_highlight_winner
	highlightWinner(winner: number): void {
		const tie = winnerHex(TIE, 0);
		let color: [number, number, number];
		if ((winner & tie) === winnerHex(PLAYER_X, 0)) {
			color = [0xffff, 0, 0];
		} else if ((winner & tie) === winnerHex(PLAYER_O, 0)) {
			color = [0, 0, 0xffff];
		} else {
			// grey out all the cells
			color = [0x4444, 0x4444, 0x4444];
			winner |= ALL_O;
		}

		for (let i = 0; i < 9; i++) {
			this.widgets.setButtonSensitive(i, false);
			if ((winner & (1 << (i * 2 + 1))) !== 0) this.widgets.setLabelForeground(i, ...color);
		}
	}

	// panel_tic_tac_toe_button_clicked
	buttonClicked(cell: number): void {
		this.widgets.setButtonSensitive(cell, false);
		this.widgets.setLabelText(cell, 'O');

		this.move();

		const state = this.getState();
		const winner = hasWinner(state);
		if (winner !== 0) this.highlightWinner(winner);
	}

	// panel_tic_tac_toe_new_game
	newGame(): void {
		for (let i = 0; i < 9; i++) {
			this.widgets.setLabelText(i, '');
			this.widgets.setButtonSensitive(i, true);
			// bold, 36pt, black foreground
			this.widgets.resetLabelAttributes(i);
		}

		// 50/50 the panel will start the game
		if (this.random(0, 2) === 0) this.move();
	}
}
