// xfce4-taskmanager 1.6.0, src/process-monitor.c.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// Copyright (c) 2010 Mike Massonnet.
// GPL-2.0-or-later; see COPYING.
// Upstream Cairo graph, using the shared guest Cairo surface/path bridge.
// The canvas is only the destination for the completed opaque RGBA surface.
// Omitted: GtkDrawingArea registration and GDK invalidation, handled by the view.

import type { CairoImageSurface } from '../../vgtk/theme/cairoRasterizer';

type Color = readonly [number, number, number];
export type MonitorSurfaceFactory = (width: number, height: number, scale?: number) => CairoImageSurface;

export class XtmProcessMonitor {
	private stepSize = 1;
	private type = 0;
	private history: number[] = [];
	private historySwap: number[] = [];
	private darkMode = false;

	onNotifyThemeName(darkMode: boolean): void {
		this.darkMode = darkMode;
	}

	private ensureHistory(width: number): void {
		const minimumHistoryLength = Math.floor(Math.fround(width / this.stepSize));
		if (this.history.length < minimumHistoryLength) {
			const size = minimumHistoryLength + 1;
			while (this.history.length < size) this.history.push(0);
			if (this.type === 1) {
				while (this.historySwap.length < size) this.historySwap.push(0);
			}
		}
	}

	draw(createSurface: MonitorSurfaceFactory, width: number, height: number, scale: number): Uint8ClampedArray<ArrayBuffer> | undefined {
		this.ensureHistory(width);
		if (height < 3 || width < 1) return;
		const cr = createSurface(width, height, scale);
		try {
			this.paint(cr, createSurface, width, height);
			return cr.readRgba();
		} finally {
			cr.dispose();
		}
	}

	// Native Canvas2D renderer matching upstream xfce4-taskmanager process-monitor.c
	// for default pure-DOM sessions where the guest Cairo WASM surface is off.
	drawCanvas2d(ctx: CanvasRenderingContext2D, width: number, height: number): void {
		this.ensureHistory(width);
		if (height < 3 || width < 1) return;
		const rgba = (color: Color, alpha: number) => {
			const [r, g, b] = color.map(v => Math.round((this.darkMode ? 1 - v : v) * 255));
			return `rgba(${r},${g},${b},${alpha})`;
		};
		ctx.save();
		ctx.clearRect(0, 0, width, height);
		// Background matching Arc / Arc-Dark graph surface
		ctx.fillStyle = this.darkMode ? '#1e2128' : '#f5f6f7';
		ctx.fillRect(0, 0, width, height);
		// Horizontal dotted guide lines at 25%, 50%, 75%
		ctx.strokeStyle = this.darkMode ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.22)';
		ctx.lineWidth = 1;
		ctx.setLineDash([1.5, 1.5]);
		for (let i = 25; i <= 75; i += 25) {
			const y = Math.floor((i * height) / 100) + 0.5;
			ctx.beginPath();
			ctx.moveTo(1.5, y);
			ctx.lineTo(width - 0.5, y);
			ctx.stroke();
		}
		ctx.setLineDash([]);
		// Clipped graph series
		ctx.save();
		ctx.beginPath();
		ctx.rect(0.5, 0.5, Math.max(0, width - 1), Math.max(0, height - 1));
		ctx.clip();
		const gw = width - 1;
		const gh = height - 1;
		const stepSize = this.stepSize;
		ctx.lineWidth = 1;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		const drawSeries = (history: number[], color: Color) => {
			if (history.length <= 1) return;
			ctx.beginPath();
			ctx.moveTo(gw + stepSize, gh);
			ctx.lineTo(gw + stepSize, (1 - Math.min(1, Math.max(0, history[0] ?? 0))) * gh);
			let lastX = gw + stepSize;
			for (let i = 0; stepSize * (i - 1) <= gw; i++) {
				const x = gw - stepSize * i;
				const v = Math.min(1, Math.max(0, history[i] ?? 0));
				ctx.lineTo(x, (1 - v) * gh);
				lastX = x;
			}
			ctx.lineTo(lastX, gh);
			ctx.closePath();
			ctx.fillStyle = rgba(color, 0.3);
			ctx.fill();
			ctx.strokeStyle = rgba(color, 1);
			ctx.stroke();
		};
		drawSeries(this.history, this.type === 0 ? [1, 0.43, 0] : [0.67, 0.09, 0.32]);
		if (this.type === 1) drawSeries(this.historySwap, [0.33, 0.04, 0.16]);
		ctx.restore();
		// Subtle 1px outer frame border matching Arc / Arc-Dark
		ctx.strokeStyle = this.darkMode ? '#525763' : '#cfd6e6';
		ctx.lineWidth = 1;
		ctx.strokeRect(0.5, 0.5, Math.max(0, width - 1), Math.max(0, height - 1));
		ctx.restore();
	}

	private cairoSetSourceRgba(cr: CairoImageSurface, color: Color, alpha: number): void {
		const [r, g, b] = color.map(value => this.darkMode ? 1 - value : value);
		cr.setSourceRgba(r, g, b, alpha);
	}

	private cairoSetSourceRgb(cr:CairoImageSurface,color:Color):void{this.cairoSetSourceRgba(cr,color,1);}

	private graphSurfaceCreate(createSurface: MonitorSurfaceFactory, width: number, height: number): CairoImageSurface | undefined {
		if (this.history.length <= 1 || width < 1) return;
		const cr = createSurface(width, height);
		try {
			const stepSize = this.stepSize;
			cr.translate(stepSize, 0);
			cr.setLineWidth(0.85);
			cr.setLineCap(1); // CAIRO_LINE_CAP_ROUND
			cr.setLineJoin(1); // CAIRO_LINE_JOIN_ROUND
			cr.setAntialias(0); // CAIRO_ANTIALIAS_DEFAULT
			const drawSeries = (history: number[], color: Color): number => {
				cr.moveTo(width, height);
				cr.lineTo(width, (1 - (history[0] ?? 0)) * height);
				let i = 0;
				for (; stepSize * (i - 1) <= width; i++) {
					cr.translate(-stepSize, 0);
					cr.lineTo(width, (1 - (history[i] ?? 0)) * height);
				}
				cr.lineTo(width, height);
				this.cairoSetSourceRgba(cr, color, 0.3);
				cr.fillPreserve();
				this.cairoSetSourceRgba(cr, color, 1);
				cr.stroke();
				return i;
			};
			const i = drawSeries(this.history, this.type === 0 ? [1, 0.43, 0] : [0.67, 0.09, 0.32]);
			if (this.type === 1) {
				cr.translate(stepSize * i, 0);
				drawSeries(this.historySwap, [0.33, 0.04, 0.16]);
			}
			return cr;
		} catch (error) {
			cr.dispose();
			throw error;
		}
	}

	private paint(cr: CairoImageSurface, createSurface: MonitorSurfaceFactory, width: number, height: number): void {
		cr.rectangle(0, 0, width, height);
		if (this.darkMode) cr.setSourceRgba(0x1e / 255, 0x21 / 255, 0x28 / 255, 1);
		else cr.setSourceRgba(0xf5 / 255, 0xf6 / 255, 0xf7 / 255, 1);
		cr.fillPreserve();
		this.cairoSetSourceRgba(cr, [0, 0, 0], 0.22);
		cr.setLineWidth(1);
		cr.stroke();

		this.cairoSetSourceRgba(cr, [0, 0, 0], 0.22);
		cr.setLineWidth(1);
		cr.setDash([1.5]);
		for (let i = 25; i <= 75; i += 25) {
			cr.moveTo(1.5, Math.floor(i * height / 100) + 0.5);
			cr.lineTo(width - 0.5, Math.floor(i * height / 100) + 0.5);
			cr.stroke();
		}

		// Upstream makes the ARGB32 graph at logical scale 1, then Cairo
		// samples it onto the device-scaled destination with EXTEND_NONE.
		const graph = this.graphSurfaceCreate(createSurface, width - 1, height - 1);
		if (graph) {
			try {
				cr.setSourceSurface(graph, 0, 0);
				cr.paint();
			} finally {
				graph.dispose();
			}
		}
	}

	addPeak(peak: number, peakSwap = -1): void {
		if (peak < 0 || peak > 1 || !Number.isFinite(peak)) return;
		this.history.unshift(Math.fround(peak));
		if (this.history.length > 1) this.history.pop();
		if (this.type === 1) {
			this.historySwap.unshift(Math.fround(peakSwap));
			if (this.historySwap.length > 1) this.historySwap.pop();
		}
	}

	setStepSize(stepSize: number): void {
		// GtkParamSpecFloat lower bound is 0.1.
		this.stepSize = Math.max(Math.fround(0.1), Math.fround(stepSize));
	}

	setType(type: number): void {
		this.type = Math.max(0, Math.trunc(type));
	}

	getStepSize():number{return this.stepSize;}
	getType():number{return this.type;}
	dispose():void{this.clear();}

	clear(): void {
		this.history.length = 0;
		this.historySwap.length = 0;
	}
}

export function widgetIsDarkMode(red: number, green: number, blue: number): boolean {
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.5;
}
