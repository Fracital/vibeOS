// xfce4-panel e801d6e2, panel/panel-tic-tac-toe.c: the widgets that
// panel_tic_tac_toe_init creates, built with vgtk.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
import { GtkDialog, GtkBox, GtkLabel, GtkComboBoxText, GtkGrid, GtkSeparator, GtkButton, GtkImage } from '../../vgtk/index.ts';
import { PanelTicTacToe, LEVEL_EXPERIENCED, GTK_RESPONSE_ACCEPT, GTK_RESPONSE_CLOSE, type TicTacToeWidgets } from './panel-tic-tac-toe.ts';

const hex = (value: number) => Math.round(value / 0x101).toString(16).padStart(2, '0');

export class PanelTicTacToeView implements TicTacToeWidgets {
	readonly dialog: GtkDialog;
	readonly game: PanelTicTacToe;
	private readonly buttons: GtkButton[] = [];
	private readonly labels: GtkLabel[] = [];
	private readonly level: GtkComboBoxText;
	constructor(random?: (begin: number, end: number) => number) {
		const dialog = new GtkDialog({ title: 'Tic-tac-toe', resizable: false, 'icon-name': 'applications-games', visible: true });
		this.dialog = dialog;

		// xfce_gtk_button_new_mixed ("document-new", _("_New Game"))
		const newGame = dialog.addButton('New Game', GTK_RESPONSE_ACCEPT);
		newGame.setProperty('image', new GtkImage({ 'icon-name': 'document-new', 'pixel-size': 16, visible: true }));
		dialog.addButton('Close', GTK_RESPONSE_CLOSE);
		dialog.connect('response', (_sender, response: number) => this.game.response(response));

		const vbox = new GtkBox({ orientation: 'vertical', spacing: 6, 'border-width': 6, visible: true });
		dialog.getContentArea().packStart(vbox, true, true);

		const hbox = new GtkBox({ orientation: 'horizontal', spacing: 12, visible: true });
		vbox.packStart(hbox, false, false);
		hbox.packStart(new GtkLabel({ label: 'Level:', visible: true }), false, false);
		this.level = new GtkComboBoxText({ visible: true });
		hbox.packStart(this.level, false, false);
		for (const name of ['Novice', 'Intermediate', 'Experienced', 'Expert']) this.level.appendText(name);
		this.level.setProperty('active', LEVEL_EXPERIENCED);

		const grid = new GtkGrid({ 'column-spacing': 1, 'row-spacing': 1, visible: true });
		vbox.add(grid);
		grid.attach(new GtkSeparator({ orientation: 'horizontal', visible: true }), 0, 1, 5, 1);
		grid.attach(new GtkSeparator({ orientation: 'horizontal', visible: true }), 0, 3, 5, 1);
		grid.attach(new GtkSeparator({ orientation: 'vertical', visible: true }), 1, 0, 1, 5);
		grid.attach(new GtkSeparator({ orientation: 'vertical', visible: true }), 3, 0, 1, 5);

		for (let i = 0; i < 9; i++) {
			const button = new GtkButton({ relief: 'none', visible: true });
			button.setSizeRequest(70, 70);
			button.element.tabIndex = -1;
			button.connect('clicked', () => this.game.buttonClicked(i));
			const label = new GtkLabel({ label: '', visible: true });
			button.add(label);
			this.buttons.push(button);
			this.labels.push(label);
			const row = Math.trunc(i / 3) * 2;
			const col = (i % 3) * 2;
			grid.attach(button, col, row, 1, 1);
		}

		// set label attributes
		this.game = new PanelTicTacToe(this, random);
		this.game.init();
	}
	getLabelText(cell: number): string { return String(this.labels[cell].getProperty('label') ?? ''); }
	setLabelText(cell: number, text: string): void { this.labels[cell].setText(text); }
	setButtonSensitive(cell: number, sensitive: boolean): void { this.buttons[cell].setSensitive(sensitive); }
	// pango_attr_weight_new (BOLD), pango_attr_size_new (36 * PANGO_SCALE),
	// pango_attr_foreground_new (0, 0, 0)
	resetLabelAttributes(cell: number): void {
		const style = this.labels[cell].element.style;
		style.fontWeight = 'bold';
		style.fontSize = '36pt';
		style.color = '#000000';
	}
	setLabelForeground(cell: number, red: number, green: number, blue: number): void {
		this.labels[cell].element.style.color = '#' + hex(red) + hex(green) + hex(blue);
	}
	getLevel(): number { return this.level.getProperty<number>('active'); }
	destroy(): void { this.dialog.destroy(); }
}

// panel_tic_tac_toe_show: a new dialog each time (no singleton)
export function panelTicTacToeShow(): GtkDialog {
	return new PanelTicTacToeView().dialog;
}
