// Native DOM/CSS Windows.UI.Xaml / WinUI 2 & 3 Visual Tree Engine for vibeDOS.
// Implements:
//   - DependencyObject / DependencyProperty & one-way/two-way Binding
//   - SolidColorBrush, AcrylicBrush, ThemeResource ResourceDictionary (Dark & Light)
//   - Windows.UI.Xaml.Application & Window.Current
//   - Visual tree elements: UIElement, FrameworkElement, Panel, Grid, StackPanel,
//     RelativePanel, Border, ScrollViewer, TextBlock, TextBox, Button, ToggleButton,
//     CheckBox, ComboBox, ListView, NavigationView, Flyout, ContentDialog, FontIcon
//   - Real DOM mounting (in browser) + deterministic HTML rendering (for headless/tests)

import {
	TrustLevel,
	type WinRtRuntime,
} from './winrtCore';
import {
	colorToCss,
	WinRtEvent,
	type AppThemeMode,
	type Rect,
	type WinRtColor,
} from './uwpAppModel';

// ============================================================================
// DependencyProperty & DependencyObject Binding System
// ============================================================================

export type PropertyChangedCallback = (
	sender: DependencyObject,
	property: DependencyProperty<unknown>,
	oldValue: unknown,
	newValue: unknown,
) => void;

export class DependencyProperty<T = unknown> {
	private static readonly registry = new Map<string, DependencyProperty<unknown>>();

	readonly name: string;
	readonly ownerType: string;
	readonly defaultValue: T;
	readonly isAttached: boolean;
	readonly onChanged?: PropertyChangedCallback;

	private constructor(
		name: string,
		ownerType: string,
		defaultValue: T,
		isAttached: boolean,
		onChanged?: PropertyChangedCallback,
	) {
		this.name = name;
		this.ownerType = ownerType;
		this.defaultValue = defaultValue;
		this.isAttached = isAttached;
		this.onChanged = onChanged;
	}

	get key(): string {
		return `${this.ownerType}.${this.name}`;
	}

	static register<T>(
		name: string,
		ownerType: string,
		defaultValue: T,
		onChanged?: PropertyChangedCallback,
	): DependencyProperty<T> {
		const key = `${ownerType}.${name}`;
		const existing = DependencyProperty.registry.get(key);
		if (existing) return existing as DependencyProperty<T>;
		const dp = new DependencyProperty<T>(name, ownerType, defaultValue, false, onChanged);
		DependencyProperty.registry.set(key, dp as DependencyProperty<unknown>);
		return dp;
	}

	static registerAttached<T>(
		name: string,
		ownerType: string,
		defaultValue: T,
		onChanged?: PropertyChangedCallback,
	): DependencyProperty<T> {
		const key = `${ownerType}.${name}`;
		const existing = DependencyProperty.registry.get(key);
		if (existing) return existing as DependencyProperty<T>;
		const dp = new DependencyProperty<T>(name, ownerType, defaultValue, true, onChanged);
		DependencyProperty.registry.set(key, dp as DependencyProperty<unknown>);
		return dp;
	}
}

export interface INotifyPropertyChanged {
	readonly propertyChanged: WinRtEvent<string>;
	[key: string]: unknown;
}

export type BindingMode = 'OneTime' | 'OneWay' | 'TwoWay';

export interface XamlBinding {
	source: Record<string, unknown>;
	path: string;
	mode?: BindingMode;
	converter?: (value: unknown) => unknown;
	converterBack?: (value: unknown) => unknown;
}

export class DependencyObject {
	private readonly values = new Map<DependencyProperty<unknown>, unknown>();
	private readonly callbacks = new Map<DependencyProperty<unknown>, Map<number, PropertyChangedCallback>>();
	private readonly bindings = new Map<DependencyProperty<unknown>, { binding: XamlBinding; token?: number }>();
	private nextCallbackToken = 1;

	getValue<T>(dp: DependencyProperty<T>): T {
		const key = dp as DependencyProperty<unknown>;
		if (this.values.has(key)) {
			return this.values.get(key) as T;
		}
		return dp.defaultValue;
	}

	setValue<T>(dp: DependencyProperty<T>, value: T): void {
		const key = dp as DependencyProperty<unknown>;
		const oldVal = this.getValue(dp);
		if (Object.is(oldVal, value)) return;
		this.values.set(key, value);

		// Propagate TwoWay binding back to source
		const activeBinding = this.bindings.get(key);
		if (activeBinding && activeBinding.binding.mode === 'TwoWay') {
			const out = activeBinding.binding.converterBack
				? activeBinding.binding.converterBack(value)
				: value;
			if (!Object.is(activeBinding.binding.source[activeBinding.binding.path], out)) {
				activeBinding.binding.source[activeBinding.binding.path] = out;
			}
		}

		dp.onChanged?.(this, key, oldVal, value);
		const list = this.callbacks.get(key);
		if (list) {
			for (const cb of list.values()) {
				cb(this, key, oldVal, value);
			}
		}
	}

	clearValue<T>(dp: DependencyProperty<T>): void {
		const key = dp as DependencyProperty<unknown>;
		if (!this.values.has(key)) return;
		const oldVal = this.values.get(key);
		this.values.delete(key);
		const newVal = dp.defaultValue;
		dp.onChanged?.(this, key, oldVal, newVal);
		const list = this.callbacks.get(key);
		if (list) {
			for (const cb of list.values()) {
				cb(this, key, oldVal, newVal);
			}
		}
	}

	registerPropertyChangedCallback<T>(dp: DependencyProperty<T>, callback: PropertyChangedCallback): number {
		const key = dp as DependencyProperty<unknown>;
		let map = this.callbacks.get(key);
		if (!map) {
			map = new Map();
			this.callbacks.set(key, map);
		}
		const token = this.nextCallbackToken++;
		map.set(token, callback);
		return token;
	}

	unregisterPropertyChangedCallback<T>(dp: DependencyProperty<T>, token: number): void {
		const map = this.callbacks.get(dp as DependencyProperty<unknown>);
		map?.delete(token);
	}

	setBinding<T>(dp: DependencyProperty<T>, binding: XamlBinding): void {
		const key = dp as DependencyProperty<unknown>;
		const prev = this.bindings.get(key);
		if (prev?.token !== undefined) {
			const src = prev.binding.source as Partial<INotifyPropertyChanged>;
			src.propertyChanged?.remove(prev.token);
		}
		const applyFromSource = (): void => {
			const raw = binding.source[binding.path];
			const val = binding.converter ? binding.converter(raw) : raw;
			this.setValue(dp, val as T);
		};

		let token: number | undefined;
		const mode = binding.mode ?? 'OneWay';
		if (mode === 'OneWay' || mode === 'TwoWay') {
			const notifier = binding.source as Partial<INotifyPropertyChanged>;
			if (notifier.propertyChanged instanceof WinRtEvent) {
				token = notifier.propertyChanged.add((changedProp) => {
					if (changedProp === binding.path || changedProp === '') {
						applyFromSource();
					}
				});
			}
		}
		this.bindings.set(key, { binding, token });
		applyFromSource();
	}
}

// ============================================================================
// Brushes & ThemeResource Dictionary (WinUI 2/3 Dark & Light)
// ============================================================================

export abstract class Brush {
	abstract toCssStyle(): Record<string, string>;
}

export class SolidColorBrush extends Brush {
	readonly color: WinRtColor;

	constructor(color: WinRtColor | string) {
		super();
		this.color = typeof color === 'string' ? parseHexColor(color) : { ...color };
	}

	toCssStyle(): Record<string, string> {
		return { backgroundColor: colorToCss(this.color) };
	}

	toCssColor(): string {
		return colorToCss(this.color);
	}
}

export class AcrylicBrush extends Brush {
	readonly tintColor: WinRtColor;
	readonly tintOpacity: number;
	readonly fallbackColor: WinRtColor;

	constructor(options: { tintColor?: WinRtColor | string; tintOpacity?: number; fallbackColor?: WinRtColor | string } = {}) {
		super();
		this.tintColor =
			options.tintColor === undefined
				? { a: 255, r: 32, g: 32, b: 32 }
				: typeof options.tintColor === 'string'
					? parseHexColor(options.tintColor)
					: { ...options.tintColor };
		this.tintOpacity = options.tintOpacity ?? 0.72;
		this.fallbackColor =
			options.fallbackColor === undefined
				? { ...this.tintColor }
				: typeof options.fallbackColor === 'string'
					? parseHexColor(options.fallbackColor)
					: { ...options.fallbackColor };
	}

	toCssStyle(): Record<string, string> {
		const rgba = `rgba(${this.tintColor.r}, ${this.tintColor.g}, ${this.tintColor.b}, ${this.tintOpacity})`;
		return {
			backgroundColor: rgba,
			backdropFilter: 'blur(20px) saturate(1.25)',
		};
	}
}

export function parseHexColor(hex: string): WinRtColor {
	const clean = hex.trim().replace(/^#/, '');
	if (clean.length === 8) {
		return {
			a: parseInt(clean.slice(0, 2), 16),
			r: parseInt(clean.slice(2, 4), 16),
			g: parseInt(clean.slice(4, 6), 16),
			b: parseInt(clean.slice(6, 8), 16),
		};
	}
	if (clean.length === 6) {
		return {
			a: 255,
			r: parseInt(clean.slice(0, 2), 16),
			g: parseInt(clean.slice(2, 4), 16),
			b: parseInt(clean.slice(4, 6), 16),
		};
	}
	return { a: 255, r: 0, g: 0, b: 0 };
}

export class ResourceDictionary {
	private readonly entries = new Map<string, unknown>();
	readonly mergedDictionaries: ResourceDictionary[] = [];

	set(key: string, value: unknown): void {
		this.entries.set(key, value);
	}

	get<T = unknown>(key: string): T | undefined {
		if (this.entries.has(key)) return this.entries.get(key) as T;
		for (let i = this.mergedDictionaries.length - 1; i >= 0; i--) {
			const val = this.mergedDictionaries[i].get<T>(key);
			if (val !== undefined) return val;
		}
		return undefined;
	}

	has(key: string): boolean {
		return this.get(key) !== undefined;
	}

	static createWinUiThemeResources(theme: AppThemeMode = 'dark'): ResourceDictionary {
		const dict = new ResourceDictionary();
		const dark = theme === 'dark';
		dict.set(
			'ApplicationPageBackgroundThemeBrush',
			new SolidColorBrush(dark ? '#FF202020' : '#FFF3F3F3'),
		);
		dict.set(
			'SystemControlBackgroundChromeMediumLowBrush',
			new AcrylicBrush({
				tintColor: dark ? '#FF202020' : '#FFF3F3F3',
				tintOpacity: dark ? 0.8 : 0.85,
			}),
		);
		dict.set(
			'SystemControlForegroundBaseHighBrush',
			new SolidColorBrush(dark ? '#FFFFFFFF' : '#FF1B1B1B'),
		);
		dict.set(
			'SystemControlForegroundBaseMediumBrush',
			new SolidColorBrush(dark ? '#FFC5C5C5' : '#FF5C5C5C'),
		);
		dict.set('SystemAccentColor', new SolidColorBrush(dark ? '#FF60CDFF' : '#FF0067C0'));
		dict.set('AccentButtonBackground', new SolidColorBrush(dark ? '#FF76B9ED' : '#FF005FB8'));
		dict.set('ButtonBackground', new SolidColorBrush(dark ? '#FF323232' : '#FFFFFFFF'));
		dict.set('ButtonBackgroundPointerOver', new SolidColorBrush(dark ? '#FF3C3C3C' : '#FFF9F9F9'));
		dict.set('ButtonBackgroundPressed', new SolidColorBrush(dark ? '#FF292929' : '#FFF0F0F0'));
		dict.set('TextControlBackground', new SolidColorBrush(dark ? '#FF2D2D2D' : '#FFFFFFFF'));
		dict.set('CardBackgroundFillColorDefaultBrush', new SolidColorBrush(dark ? '#FF2B2B2B' : '#FFFFFFFF'));
		return dict;
	}
}

// ============================================================================
// Thickness, CornerRadius, GridLength
// ============================================================================

export interface Thickness {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export function thickness(allOrLeft: number, top?: number, right?: number, bottom?: number): Thickness {
	if (top === undefined) {
		return { left: allOrLeft, top: allOrLeft, right: allOrLeft, bottom: allOrLeft };
	}
	if (right === undefined) {
		return { left: allOrLeft, top, right: allOrLeft, bottom: top };
	}
	return { left: allOrLeft, top, right, bottom: bottom ?? top };
}

function thicknessToCss(t: Thickness): string {
	return `${t.top}px ${t.right}px ${t.bottom}px ${t.left}px`;
}

export type GridUnitType = 'Auto' | 'Pixel' | 'Star';

export interface GridLength {
	value: number;
	unitType: GridUnitType;
}

export function gridLengthToCss(gl: GridLength): string {
	if (gl.unitType === 'Auto') return 'auto';
	if (gl.unitType === 'Pixel') return `${gl.value}px`;
	return `${gl.value}fr`;
}

export interface RowDefinition {
	height: GridLength;
	minHeight?: number;
	maxHeight?: number;
}

export interface ColumnDefinition {
	width: GridLength;
	minWidth?: number;
	maxWidth?: number;
}

// ============================================================================
// UIElement & FrameworkElement Base Classes
// ============================================================================

export type Visibility = 'Visible' | 'Collapsed';
export type HorizontalAlignment = 'Left' | 'Center' | 'Right' | 'Stretch';
export type VerticalAlignment = 'Top' | 'Center' | 'Bottom' | 'Stretch';

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function styleObjToCss(style: Record<string, string>): string {
	return Object.entries(style)
		.filter(([, v]) => v !== '')
		.map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}:${v}`)
		.join(';');
}

export class UIElement extends DependencyObject {
	static readonly VisibilityProperty = DependencyProperty.register<Visibility>('Visibility', 'UIElement', 'Visible');
	static readonly OpacityProperty = DependencyProperty.register<number>('Opacity', 'UIElement', 1);
	static readonly IsHitTestVisibleProperty = DependencyProperty.register<boolean>('IsHitTestVisible', 'UIElement', true);

	readonly pointerPressed = new WinRtEvent<{ sender: UIElement }>();
	readonly pointerReleased = new WinRtEvent<{ sender: UIElement }>();
	readonly tapped = new WinRtEvent<{ sender: UIElement }>();
	readonly keyDown = new WinRtEvent<{ sender: UIElement; key: string }>();

	parent: UIElement | null = null;
	protected domElement: HTMLElement | null = null;

	get visibility(): Visibility {
		return this.getValue(UIElement.VisibilityProperty);
	}
	set visibility(v: Visibility) {
		this.setValue(UIElement.VisibilityProperty, v);
	}

	get opacity(): number {
		return this.getValue(UIElement.OpacityProperty);
	}
	set opacity(v: number) {
		this.setValue(UIElement.OpacityProperty, v);
	}

	get isHitTestVisible(): boolean {
		return this.getValue(UIElement.IsHitTestVisibleProperty);
	}
	set isHitTestVisible(v: boolean) {
		this.setValue(UIElement.IsHitTestVisibleProperty, v);
	}

	get xamlType(): string {
		return this.constructor.name;
	}

	protected getBaseStyle(): Record<string, string> {
		const style: Record<string, string> = {};
		if (this.visibility === 'Collapsed') style.display = 'none';
		if (this.opacity !== 1) style.opacity = String(this.opacity);
		if (!this.isHitTestVisible) style.pointerEvents = 'none';

		// Grid attached properties
		const row = this.getValue(Grid.RowProperty);
		const col = this.getValue(Grid.ColumnProperty);
		const rowSpan = this.getValue(Grid.RowSpanProperty);
		const colSpan = this.getValue(Grid.ColumnSpanProperty);
		if (this.parent instanceof Grid) {
			style.gridRow = `${row + 1} / span ${Math.max(1, rowSpan)}`;
			style.gridColumn = `${col + 1} / span ${Math.max(1, colSpan)}`;
		}
		return style;
	}

	renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		return `<div data-xaml="${this.xamlType}"${style ? ` style="${escapeHtml(style)}"` : ''}></div>`;
	}

	mountDom(doc: Document): HTMLElement {
		const el = doc.createElement('div');
		el.dataset.xaml = this.xamlType;
		Object.assign(el.style, this.getBaseStyle());
		this.domElement = el;
		return el;
	}
}

export class FrameworkElement extends UIElement {
	static readonly NameProperty = DependencyProperty.register<string>('Name', 'FrameworkElement', '');
	static readonly WidthProperty = DependencyProperty.register<number | null>('Width', 'FrameworkElement', null);
	static readonly HeightProperty = DependencyProperty.register<number | null>('Height', 'FrameworkElement', null);
	static readonly MinWidthProperty = DependencyProperty.register<number | null>('MinWidth', 'FrameworkElement', null);
	static readonly MinHeightProperty = DependencyProperty.register<number | null>('MinHeight', 'FrameworkElement', null);
	static readonly MarginProperty = DependencyProperty.register<Thickness>('Margin', 'FrameworkElement', thickness(0));
	static readonly HorizontalAlignmentProperty = DependencyProperty.register<HorizontalAlignment>('HorizontalAlignment', 'FrameworkElement', 'Stretch');
	static readonly VerticalAlignmentProperty = DependencyProperty.register<VerticalAlignment>('VerticalAlignment', 'FrameworkElement', 'Stretch');
	static readonly DataContextProperty = DependencyProperty.register<unknown>('DataContext', 'FrameworkElement', null);

	tag: unknown = null;

	get name(): string {
		return this.getValue(FrameworkElement.NameProperty);
	}
	set name(v: string) {
		this.setValue(FrameworkElement.NameProperty, v);
	}

	get width(): number | null {
		return this.getValue(FrameworkElement.WidthProperty);
	}
	set width(v: number | null) {
		this.setValue(FrameworkElement.WidthProperty, v);
	}

	get height(): number | null {
		return this.getValue(FrameworkElement.HeightProperty);
	}
	set height(v: number | null) {
		this.setValue(FrameworkElement.HeightProperty, v);
	}

	get margin(): Thickness {
		return this.getValue(FrameworkElement.MarginProperty);
	}
	set margin(v: Thickness) {
		this.setValue(FrameworkElement.MarginProperty, v);
	}

	get horizontalAlignment(): HorizontalAlignment {
		return this.getValue(FrameworkElement.HorizontalAlignmentProperty);
	}
	set horizontalAlignment(v: HorizontalAlignment) {
		this.setValue(FrameworkElement.HorizontalAlignmentProperty, v);
	}

	get verticalAlignment(): VerticalAlignment {
		return this.getValue(FrameworkElement.VerticalAlignmentProperty);
	}
	set verticalAlignment(v: VerticalAlignment) {
		this.setValue(FrameworkElement.VerticalAlignmentProperty, v);
	}

	get dataContext(): unknown {
		return this.getValue(FrameworkElement.DataContextProperty);
	}
	set dataContext(v: unknown) {
		this.setValue(FrameworkElement.DataContextProperty, v);
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		style.boxSizing = 'border-box';
		if (this.width !== null) style.width = `${this.width}px`;
		if (this.height !== null) style.height = `${this.height}px`;
		const minW = this.getValue(FrameworkElement.MinWidthProperty);
		const minH = this.getValue(FrameworkElement.MinHeightProperty);
		if (minW !== null) style.minWidth = `${minW}px`;
		if (minH !== null) style.minHeight = `${minH}px`;
		const m = this.margin;
		if (m.left || m.top || m.right || m.bottom) {
			style.margin = thicknessToCss(m);
		}
		if (this.horizontalAlignment === 'Center') style.justifySelf = 'center';
		else if (this.horizontalAlignment === 'Left') style.justifySelf = 'start';
		else if (this.horizontalAlignment === 'Right') style.justifySelf = 'end';
		if (this.verticalAlignment === 'Center') style.alignSelf = 'center';
		else if (this.verticalAlignment === 'Top') style.alignSelf = 'start';
		else if (this.verticalAlignment === 'Bottom') style.alignSelf = 'end';
		return style;
	}

	findName(targetName: string): FrameworkElement | null {
		if (this.name === targetName) return this;
		for (const child of this.getVisualChildren()) {
			if (child instanceof FrameworkElement) {
				const found = child.findName(targetName);
				if (found) return found;
			}
		}
		return null;
	}

	getVisualChildren(): UIElement[] {
		return [];
	}
}

// ============================================================================
// Panels: Panel, Grid, StackPanel, RelativePanel, Border, ScrollViewer
// ============================================================================

export class Panel extends FrameworkElement {
	static readonly BackgroundProperty = DependencyProperty.register<Brush | null>('Background', 'Panel', null);
	static readonly PaddingProperty = DependencyProperty.register<Thickness>('Padding', 'Panel', thickness(0));

	readonly children: UIElement[] = [];

	get background(): Brush | null {
		return this.getValue(Panel.BackgroundProperty);
	}
	set background(v: Brush | null) {
		this.setValue(Panel.BackgroundProperty, v);
	}

	get padding(): Thickness {
		return this.getValue(Panel.PaddingProperty);
	}
	set padding(v: Thickness) {
		this.setValue(Panel.PaddingProperty, v);
	}

	addChild(child: UIElement): void {
		child.parent = this;
		this.children.push(child);
	}

	removeChild(child: UIElement): boolean {
		const idx = this.children.indexOf(child);
		if (idx < 0) return false;
		this.children.splice(idx, 1);
		child.parent = null;
		return true;
	}

	clearChildren(): void {
		for (const c of this.children) c.parent = null;
		this.children.length = 0;
	}

	override getVisualChildren(): UIElement[] {
		return this.children;
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		if (this.background) Object.assign(style, this.background.toCssStyle());
		const p = this.padding;
		if (p.left || p.top || p.right || p.bottom) style.padding = thicknessToCss(p);
		return style;
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const nameAttr = this.name ? ` data-name="${escapeHtml(this.name)}"` : '';
		const inner = this.children.map((c) => c.renderToHtml()).join('');
		return `<div data-xaml="${this.xamlType}"${nameAttr}${style ? ` style="${escapeHtml(style)}"` : ''}>${inner}</div>`;
	}

	override mountDom(doc: Document): HTMLElement {
		const el = super.mountDom(doc);
		if (this.name) el.dataset.name = this.name;
		for (const child of this.children) {
			el.appendChild(child.mountDom(doc));
		}
		return el;
	}
}

export class Grid extends Panel {
	static readonly RowProperty = DependencyProperty.registerAttached<number>('Row', 'Grid', 0);
	static readonly ColumnProperty = DependencyProperty.registerAttached<number>('Column', 'Grid', 0);
	static readonly RowSpanProperty = DependencyProperty.registerAttached<number>('RowSpan', 'Grid', 1);
	static readonly ColumnSpanProperty = DependencyProperty.registerAttached<number>('ColumnSpan', 'Grid', 1);

	readonly rowDefinitions: RowDefinition[] = [];
	readonly columnDefinitions: ColumnDefinition[] = [];
	rowSpacing = 0;
	columnSpacing = 0;

	static setRow(element: UIElement, row: number): void {
		element.setValue(Grid.RowProperty, row);
	}
	static getRow(element: UIElement): number {
		return element.getValue(Grid.RowProperty);
	}
	static setColumn(element: UIElement, col: number): void {
		element.setValue(Grid.ColumnProperty, col);
	}
	static getColumn(element: UIElement): number {
		return element.getValue(Grid.ColumnProperty);
	}
	static setRowSpan(element: UIElement, span: number): void {
		element.setValue(Grid.RowSpanProperty, Math.max(1, span));
	}
	static setColumnSpan(element: UIElement, span: number): void {
		element.setValue(Grid.ColumnSpanProperty, Math.max(1, span));
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		if (this.visibility !== 'Collapsed') {
			style.display = 'grid';
		}
		if (this.rowDefinitions.length > 0) {
			style.gridTemplateRows = this.rowDefinitions.map((r) => gridLengthToCss(r.height)).join(' ');
		}
		if (this.columnDefinitions.length > 0) {
			style.gridTemplateColumns = this.columnDefinitions.map((c) => gridLengthToCss(c.width)).join(' ');
		}
		if (this.rowSpacing > 0) style.rowGap = `${this.rowSpacing}px`;
		if (this.columnSpacing > 0) style.columnGap = `${this.columnSpacing}px`;
		return style;
	}
}

export type Orientation = 'Vertical' | 'Horizontal';

export class StackPanel extends Panel {
	static readonly OrientationProperty = DependencyProperty.register<Orientation>('Orientation', 'StackPanel', 'Vertical');
	static readonly SpacingProperty = DependencyProperty.register<number>('Spacing', 'StackPanel', 0);

	get orientation(): Orientation {
		return this.getValue(StackPanel.OrientationProperty);
	}
	set orientation(v: Orientation) {
		this.setValue(StackPanel.OrientationProperty, v);
	}

	get spacing(): number {
		return this.getValue(StackPanel.SpacingProperty);
	}
	set spacing(v: number) {
		this.setValue(StackPanel.SpacingProperty, v);
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		if (this.visibility !== 'Collapsed') {
			style.display = 'flex';
			style.flexDirection = this.orientation === 'Horizontal' ? 'row' : 'column';
		}
		if (this.spacing > 0) style.gap = `${this.spacing}px`;
		return style;
	}
}

export class RelativePanel extends Panel {
	static readonly AlignLeftWithPanelProperty = DependencyProperty.registerAttached<boolean>('AlignLeftWithPanel', 'RelativePanel', false);
	static readonly AlignRightWithPanelProperty = DependencyProperty.registerAttached<boolean>('AlignRightWithPanel', 'RelativePanel', false);
	static readonly AlignTopWithPanelProperty = DependencyProperty.registerAttached<boolean>('AlignTopWithPanel', 'RelativePanel', false);
	static readonly AlignBottomWithPanelProperty = DependencyProperty.registerAttached<boolean>('AlignBottomWithPanel', 'RelativePanel', false);

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		style.position = 'relative';
		return style;
	}
}

export class Border extends FrameworkElement {
	child: UIElement | null = null;
	background: Brush | null = null;
	borderBrush: Brush | null = null;
	borderThickness: Thickness = thickness(0);
	cornerRadius = 0;
	padding: Thickness = thickness(0);

	setChild(child: UIElement | null): void {
		if (this.child) this.child.parent = null;
		this.child = child;
		if (child) child.parent = this;
	}

	override getVisualChildren(): UIElement[] {
		return this.child ? [this.child] : [];
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		if (this.background) Object.assign(style, this.background.toCssStyle());
		if (this.borderBrush instanceof SolidColorBrush) {
			style.borderColor = this.borderBrush.toCssColor();
			style.borderStyle = 'solid';
			style.borderWidth = thicknessToCss(this.borderThickness);
		}
		if (this.cornerRadius > 0) style.borderRadius = `${this.cornerRadius}px`;
		if (this.padding.left || this.padding.top || this.padding.right || this.padding.bottom) {
			style.padding = thicknessToCss(this.padding);
		}
		return style;
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const inner = this.child ? this.child.renderToHtml() : '';
		return `<div data-xaml="Border"${style ? ` style="${escapeHtml(style)}"` : ''}>${inner}</div>`;
	}

	override mountDom(doc: Document): HTMLElement {
		const el = super.mountDom(doc);
		if (this.child) el.appendChild(this.child.mountDom(doc));
		return el;
	}
}

export type ScrollBarVisibility = 'Disabled' | 'Auto' | 'Hidden' | 'Visible';

export class ScrollViewer extends FrameworkElement {
	content: UIElement | null = null;
	horizontalScrollBarVisibility: ScrollBarVisibility = 'Disabled';
	verticalScrollBarVisibility: ScrollBarVisibility = 'Auto';

	override getVisualChildren(): UIElement[] {
		return this.content ? [this.content] : [];
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		style.overflowX = this.horizontalScrollBarVisibility === 'Disabled' ? 'hidden' : 'auto';
		style.overflowY = this.verticalScrollBarVisibility === 'Disabled' ? 'hidden' : 'auto';
		return style;
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const inner = this.content ? this.content.renderToHtml() : '';
		return `<div data-xaml="ScrollViewer"${style ? ` style="${escapeHtml(style)}"` : ''}>${inner}</div>`;
	}

	override mountDom(doc: Document): HTMLElement {
		const el = super.mountDom(doc);
		if (this.content) el.appendChild(this.content.mountDom(doc));
		return el;
	}
}

// ============================================================================
// Controls: TextBlock, TextBox, FontIcon, Button, ToggleButton, CheckBox,
//           ComboBox, ListView, NavigationView, Flyout, ContentDialog
// ============================================================================

export class TextBlock extends FrameworkElement {
	static readonly TextProperty = DependencyProperty.register<string>('Text', 'TextBlock', '');
	static readonly FontSizeProperty = DependencyProperty.register<number>('FontSize', 'TextBlock', 14);
	static readonly FontWeightProperty = DependencyProperty.register<string>('FontWeight', 'TextBlock', '400');
	static readonly FontFamilyProperty = DependencyProperty.register<string>('FontFamily', 'TextBlock', 'Segoe UI Variable, Segoe UI, sans-serif');
	static readonly ForegroundProperty = DependencyProperty.register<SolidColorBrush | null>('Foreground', 'TextBlock', null);
	static readonly TextAlignmentProperty = DependencyProperty.register<'Left' | 'Center' | 'Right'>('TextAlignment', 'TextBlock', 'Left');

	constructor(text = '') {
		super();
		if (text) this.text = text;
	}

	get text(): string {
		return this.getValue(TextBlock.TextProperty);
	}
	set text(v: string) {
		this.setValue(TextBlock.TextProperty, v);
		if (this.domElement) this.domElement.textContent = v;
	}

	get fontSize(): number {
		return this.getValue(TextBlock.FontSizeProperty);
	}
	set fontSize(v: number) {
		this.setValue(TextBlock.FontSizeProperty, v);
	}

	get fontWeight(): string {
		return this.getValue(TextBlock.FontWeightProperty);
	}
	set fontWeight(v: string) {
		this.setValue(TextBlock.FontWeightProperty, v);
	}

	get foreground(): SolidColorBrush | null {
		return this.getValue(TextBlock.ForegroundProperty);
	}
	set foreground(v: SolidColorBrush | null) {
		this.setValue(TextBlock.ForegroundProperty, v);
	}

	get textAlignment(): 'Left' | 'Center' | 'Right' {
		return this.getValue(TextBlock.TextAlignmentProperty);
	}
	set textAlignment(v: 'Left' | 'Center' | 'Right') {
		this.setValue(TextBlock.TextAlignmentProperty, v);
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		style.fontSize = `${this.fontSize}px`;
		style.fontWeight = this.fontWeight;
		style.fontFamily = this.getValue(TextBlock.FontFamilyProperty);
		style.textAlign = this.textAlignment.toLowerCase();
		if (this.foreground) style.color = this.foreground.toCssColor();
		return style;
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const nameAttr = this.name ? ` data-name="${escapeHtml(this.name)}"` : '';
		return `<span data-xaml="TextBlock"${nameAttr}${style ? ` style="${escapeHtml(style)}"` : ''}>${escapeHtml(this.text)}</span>`;
	}

	override mountDom(doc: Document): HTMLElement {
		const el = doc.createElement('span');
		el.dataset.xaml = 'TextBlock';
		if (this.name) el.dataset.name = this.name;
		Object.assign(el.style, this.getBaseStyle());
		el.textContent = this.text;
		this.domElement = el;
		return el;
	}
}

export class FontIcon extends FrameworkElement {
	static readonly GlyphProperty = DependencyProperty.register<string>('Glyph', 'FontIcon', '');
	static readonly FontFamilyProperty = DependencyProperty.register<string>('FontFamily', 'FontIcon', 'Segoe Fluent Icons, Segoe MDL2 Assets, sans-serif');
	static readonly FontSizeProperty = DependencyProperty.register<number>('FontSize', 'FontIcon', 16);

	foreground: SolidColorBrush | null = null;

	constructor(glyph = '') {
		super();
		if (glyph) this.glyph = glyph;
	}

	get glyph(): string {
		return this.getValue(FontIcon.GlyphProperty);
	}
	set glyph(v: string) {
		this.setValue(FontIcon.GlyphProperty, v);
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		style.fontFamily = this.getValue(FontIcon.FontFamilyProperty);
		style.fontSize = `${this.getValue(FontIcon.FontSizeProperty)}px`;
		if (this.foreground) style.color = this.foreground.toCssColor();
		return style;
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		return `<span data-xaml="FontIcon"${style ? ` style="${escapeHtml(style)}"` : ''}>${escapeHtml(this.glyph)}</span>`;
	}
}

export class TextBox extends FrameworkElement {
	static readonly TextProperty = DependencyProperty.register<string>('Text', 'TextBox', '');
	static readonly PlaceholderTextProperty = DependencyProperty.register<string>('PlaceholderText', 'TextBox', '');
	static readonly IsReadOnlyProperty = DependencyProperty.register<boolean>('IsReadOnly', 'TextBox', false);

	readonly textChanged = new WinRtEvent<{ sender: TextBox; text: string }>();

	get text(): string {
		return this.getValue(TextBox.TextProperty);
	}
	set text(v: string) {
		if (this.text === v) return;
		this.setValue(TextBox.TextProperty, v);
		if (this.domElement && 'value' in this.domElement) {
			(this.domElement as HTMLInputElement).value = v;
		}
		this.textChanged.emit({ sender: this, text: v });
	}

	get placeholderText(): string {
		return this.getValue(TextBox.PlaceholderTextProperty);
	}
	set placeholderText(v: string) {
		this.setValue(TextBox.PlaceholderTextProperty, v);
	}

	get isReadOnly(): boolean {
		return this.getValue(TextBox.IsReadOnlyProperty);
	}
	set isReadOnly(v: boolean) {
		this.setValue(TextBox.IsReadOnlyProperty, v);
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const ro = this.isReadOnly ? ' readonly' : '';
		return `<input data-xaml="TextBox" type="text" value="${escapeHtml(this.text)}" placeholder="${escapeHtml(this.placeholderText)}"${ro}${style ? ` style="${escapeHtml(style)}"` : ''} />`;
	}

	override mountDom(doc: Document): HTMLElement {
		const input = doc.createElement('input');
		input.type = 'text';
		input.dataset.xaml = 'TextBox';
		input.value = this.text;
		input.placeholder = this.placeholderText;
		input.readOnly = this.isReadOnly;
		Object.assign(input.style, this.getBaseStyle());
		input.addEventListener('input', () => {
			this.text = input.value;
		});
		this.domElement = input;
		return input;
	}
}

export class Button extends FrameworkElement {
	static readonly ContentProperty = DependencyProperty.register<string | UIElement>('Content', 'Button', '');
	static readonly IsEnabledProperty = DependencyProperty.register<boolean>('IsEnabled', 'Button', true);
	static readonly BackgroundProperty = DependencyProperty.register<Brush | null>('Background', 'Button', null);
	static readonly ForegroundProperty = DependencyProperty.register<SolidColorBrush | null>('Foreground', 'Button', null);

	readonly click = new WinRtEvent<{ sender: Button }>();

	constructor(content: string | UIElement = '') {
		super();
		if (content !== '') this.content = content;
	}

	get content(): string | UIElement {
		return this.getValue(Button.ContentProperty);
	}
	set content(v: string | UIElement) {
		this.setValue(Button.ContentProperty, v);
	}

	get isEnabled(): boolean {
		return this.getValue(Button.IsEnabledProperty);
	}
	set isEnabled(v: boolean) {
		this.setValue(Button.IsEnabledProperty, v);
	}

	get background(): Brush | null {
		return this.getValue(Button.BackgroundProperty);
	}
	set background(v: Brush | null) {
		this.setValue(Button.BackgroundProperty, v);
	}

	get foreground(): SolidColorBrush | null {
		return this.getValue(Button.ForegroundProperty);
	}
	set foreground(v: SolidColorBrush | null) {
		this.setValue(Button.ForegroundProperty, v);
	}

	invokeClick(): void {
		if (!this.isEnabled) return;
		this.click.emit({ sender: this });
	}

	override getVisualChildren(): UIElement[] {
		return this.content instanceof UIElement ? [this.content] : [];
	}

	protected override getBaseStyle(): Record<string, string> {
		const style = super.getBaseStyle();
		style.borderRadius = '4px';
		style.cursor = this.isEnabled ? 'pointer' : 'default';
		if (this.background) Object.assign(style, this.background.toCssStyle());
		if (this.foreground) style.color = this.foreground.toCssColor();
		return style;
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const nameAttr = this.name ? ` data-name="${escapeHtml(this.name)}"` : '';
		const disabled = this.isEnabled ? '' : ' disabled';
		const inner = this.content instanceof UIElement ? this.content.renderToHtml() : escapeHtml(String(this.content));
		return `<button data-xaml="${this.xamlType}"${nameAttr}${disabled}${style ? ` style="${escapeHtml(style)}"` : ''}>${inner}</button>`;
	}

	override mountDom(doc: Document): HTMLElement {
		const btn = doc.createElement('button');
		btn.dataset.xaml = this.xamlType;
		if (this.name) btn.dataset.name = this.name;
		btn.disabled = !this.isEnabled;
		Object.assign(btn.style, this.getBaseStyle());
		if (this.content instanceof UIElement) {
			btn.appendChild(this.content.mountDom(doc));
		} else {
			btn.textContent = String(this.content);
		}
		btn.addEventListener('click', () => this.invokeClick());
		this.domElement = btn;
		return btn;
	}
}

export class ToggleButton extends Button {
	static readonly IsCheckedProperty = DependencyProperty.register<boolean>('IsChecked', 'ToggleButton', false);

	readonly checked = new WinRtEvent<{ sender: ToggleButton }>();
	readonly unchecked = new WinRtEvent<{ sender: ToggleButton }>();

	get isChecked(): boolean {
		return this.getValue(ToggleButton.IsCheckedProperty);
	}
	set isChecked(v: boolean) {
		if (this.isChecked === v) return;
		this.setValue(ToggleButton.IsCheckedProperty, v);
		if (v) this.checked.emit({ sender: this });
		else this.unchecked.emit({ sender: this });
	}

	override invokeClick(): void {
		if (!this.isEnabled) return;
		this.isChecked = !this.isChecked;
		super.invokeClick();
	}
}

export class CheckBox extends ToggleButton {}

export class ComboBox extends FrameworkElement {
	readonly items: string[] = [];
	selectedIndex = -1;
	readonly selectionChanged = new WinRtEvent<{ sender: ComboBox; selectedIndex: number; selectedItem: string | null }>();

	get selectedItem(): string | null {
		return this.selectedIndex >= 0 && this.selectedIndex < this.items.length
			? this.items[this.selectedIndex]
			: null;
	}

	select(index: number): void {
		if (index < -1 || index >= this.items.length || index === this.selectedIndex) return;
		this.selectedIndex = index;
		this.selectionChanged.emit({ sender: this, selectedIndex: index, selectedItem: this.selectedItem });
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const opts = this.items
			.map((item, i) => `<option value="${i}"${i === this.selectedIndex ? ' selected' : ''}>${escapeHtml(item)}</option>`)
			.join('');
		return `<select data-xaml="ComboBox"${style ? ` style="${escapeHtml(style)}"` : ''}>${opts}</select>`;
	}
}

export class ListView extends FrameworkElement {
	readonly items: Array<string | UIElement> = [];
	selectedIndex = -1;
	readonly selectionChanged = new WinRtEvent<{ sender: ListView; selectedIndex: number }>();
	readonly itemClick = new WinRtEvent<{ sender: ListView; index: number; item: string | UIElement }>();

	select(index: number): void {
		if (index < -1 || index >= this.items.length) return;
		this.selectedIndex = index;
		this.selectionChanged.emit({ sender: this, selectedIndex: index });
	}

	clickItem(index: number): void {
		if (index < 0 || index >= this.items.length) return;
		this.select(index);
		this.itemClick.emit({ sender: this, index, item: this.items[index] });
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const rows = this.items
			.map((item, i) => {
				const content = item instanceof UIElement ? item.renderToHtml() : escapeHtml(String(item));
				return `<li data-index="${i}"${i === this.selectedIndex ? ' data-selected="true"' : ''}>${content}</li>`;
			})
			.join('');
		return `<ul data-xaml="ListView"${style ? ` style="${escapeHtml(style)}"` : ''}>${rows}</ul>`;
	}
}

export interface NavigationViewItem {
	content: string;
	tag: string;
	icon?: FontIcon;
}

export class NavigationView extends FrameworkElement {
	readonly menuItems: NavigationViewItem[] = [];
	selectedItem: NavigationViewItem | null = null;
	content: UIElement | null = null;
	isPaneOpen = false;
	header = '';
	readonly itemInvoked = new WinRtEvent<{ sender: NavigationView; item: NavigationViewItem }>();

	invokeItem(tagOrContent: string): void {
		const found = this.menuItems.find((m) => m.tag === tagOrContent || m.content === tagOrContent);
		if (!found) return;
		this.selectedItem = found;
		this.itemInvoked.emit({ sender: this, item: found });
	}

	override getVisualChildren(): UIElement[] {
		return this.content ? [this.content] : [];
	}

	override renderToHtml(): string {
		const style = styleObjToCss(this.getBaseStyle());
		const navItems = this.menuItems
			.map((m) => `<div data-nav-tag="${escapeHtml(m.tag)}">${escapeHtml(m.content)}</div>`)
			.join('');
		const body = this.content ? this.content.renderToHtml() : '';
		return `<div data-xaml="NavigationView" data-pane-open="${this.isPaneOpen}"${style ? ` style="${escapeHtml(style)}"` : ''}><nav>${navItems}</nav><main>${body}</main></div>`;
	}
}

export class Flyout extends DependencyObject {
	content: UIElement | null = null;
	isOpen = false;
	target: FrameworkElement | null = null;
	readonly opened = new WinRtEvent<void>();
	readonly closed = new WinRtEvent<void>();

	showAt(target: FrameworkElement): void {
		this.target = target;
		this.isOpen = true;
		this.opened.emit(undefined);
	}

	hide(): void {
		if (!this.isOpen) return;
		this.isOpen = false;
		this.closed.emit(undefined);
	}
}

export type ContentDialogResult = 'None' | 'Primary' | 'Secondary';

export class ContentDialog extends FrameworkElement {
	title = '';
	content: string | UIElement = '';
	primaryButtonText = '';
	secondaryButtonText = '';
	closeButtonText = 'Close';
	isOpen = false;
	private pendingResolve: ((result: ContentDialogResult) => void) | null = null;

	showAsync(): Promise<ContentDialogResult> {
		this.isOpen = true;
		return new Promise<ContentDialogResult>((resolve) => {
			this.pendingResolve = resolve;
		});
	}

	hide(result: ContentDialogResult = 'None'): void {
		this.isOpen = false;
		const resolve = this.pendingResolve;
		this.pendingResolve = null;
		resolve?.(result);
	}
}

// ============================================================================
// Windows.UI.Xaml.Window & Windows.UI.Xaml.Application
// ============================================================================

export class XamlWindow {
	content: UIElement | null = null;
	titleBarElement: UIElement | null = null;
	bounds: Rect = { x: 0, y: 0, width: 320, height: 500 };
	visible = false;
	readonly activated = new WinRtEvent<void>();
	readonly closed = new WinRtEvent<void>();

	activate(): void {
		this.visible = true;
		this.activated.emit(undefined);
	}

	close(): void {
		this.visible = false;
		this.closed.emit(undefined);
	}

	setTitleBar(value: UIElement | null): void {
		this.titleBarElement = value;
	}

	renderToHtml(): string {
		const inner = this.content ? this.content.renderToHtml() : '';
		return `<div data-xaml="Window" style="width:${this.bounds.width}px;height:${this.bounds.height}px">${inner}</div>`;
	}

	mount(container: HTMLElement): void {
		container.innerHTML = '';
		if (this.content && container.ownerDocument) {
			container.appendChild(this.content.mountDom(container.ownerDocument));
		}
	}
}

export class XamlApplication {
	requestedTheme: AppThemeMode = 'dark';
	resources: ResourceDictionary;
	readonly window = new XamlWindow();
	private started = false;

	constructor(theme: AppThemeMode = 'dark') {
		this.requestedTheme = theme;
		this.resources = ResourceDictionary.createWinUiThemeResources(theme);
	}

	get isStarted(): boolean {
		return this.started;
	}

	setTheme(theme: AppThemeMode): void {
		this.requestedTheme = theme;
		this.resources = ResourceDictionary.createWinUiThemeResources(theme);
	}

	start(callback?: (app: XamlApplication) => void): void {
		this.started = true;
		callback?.(this);
	}

	exit(): void {
		this.started = false;
		this.window.close();
	}
}

export class XamlHost {
	readonly application: XamlApplication;

	constructor(theme: AppThemeMode = 'dark') {
		this.application = new XamlApplication(theme);
	}

	get currentWindow(): XamlWindow {
		return this.application.window;
	}
}

// ============================================================================
// WinRT Activation Factory Registration for Windows.UI.Xaml.*
// ============================================================================

export function registerXamlClasses(runtime: WinRtRuntime, host: XamlHost): void {
	const registerControl = (className: string, factory: () => unknown): void => {
		runtime.registerClass({
			className,
			trustLevel: TrustLevel.BaseTrust,
			activateInstance: (mem, rt) =>
				rt.com.createInspectable(mem, {
					className,
					payload: factory(),
				}),
		});
	};

	runtime.registerClass({
		className: 'Windows.UI.Xaml.Application',
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => host.application,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.UI.Xaml.Application',
				payload: host.application,
			}),
	});

	runtime.registerClass({
		className: 'Windows.UI.Xaml.Window',
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => host.currentWindow,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.UI.Xaml.Window',
				payload: host.currentWindow,
			}),
	});

	registerControl('Windows.UI.Xaml.Controls.Grid', () => new Grid());
	registerControl('Windows.UI.Xaml.Controls.StackPanel', () => new StackPanel());
	registerControl('Windows.UI.Xaml.Controls.RelativePanel', () => new RelativePanel());
	registerControl('Windows.UI.Xaml.Controls.Border', () => new Border());
	registerControl('Windows.UI.Xaml.Controls.ScrollViewer', () => new ScrollViewer());
	registerControl('Windows.UI.Xaml.Controls.TextBlock', () => new TextBlock());
	registerControl('Windows.UI.Xaml.Controls.TextBox', () => new TextBox());
	registerControl('Windows.UI.Xaml.Controls.Button', () => new Button());
	registerControl('Windows.UI.Xaml.Controls.Primitives.ToggleButton', () => new ToggleButton());
	registerControl('Windows.UI.Xaml.Controls.CheckBox', () => new CheckBox());
	registerControl('Windows.UI.Xaml.Controls.ComboBox', () => new ComboBox());
	registerControl('Windows.UI.Xaml.Controls.ListView', () => new ListView());
	registerControl('Windows.UI.Xaml.Controls.NavigationView', () => new NavigationView());
	registerControl('Windows.UI.Xaml.Controls.Flyout', () => new Flyout());
	registerControl('Windows.UI.Xaml.Controls.ContentDialog', () => new ContentDialog());
	registerControl('Windows.UI.Xaml.Controls.FontIcon', () => new FontIcon());
	registerControl('Windows.UI.Xaml.Media.SolidColorBrush', () => new SolidColorBrush('#FF000000'));
	registerControl('Windows.UI.Xaml.Media.AcrylicBrush', () => new AcrylicBrush());
	registerControl('Windows.UI.Xaml.ResourceDictionary', () => new ResourceDictionary());
}
