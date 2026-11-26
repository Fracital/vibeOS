// xfce4-taskmanager 1.6.0, src/process-monitor.c.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// Copyright (c) 2010 Mike Massonnet.
// GPL-2.0-or-later; see COPYING.
// This is the upstream hand-drawn Cairo graph, translated to Canvas2D.
// Omitted: GtkDrawingArea registration and GDK invalidation, handled by the view.

type Color = readonly [number, number, number];

export class XtmProcessMonitor {
	private stepSize = 1;
	private type = 0;
	private history: number[] = [];
	private historySwap: number[] = [];
	private darkMode = false;
	private surface?: HTMLCanvasElement;

	onNotifyThemeName(darkMode: boolean): void {
		this.darkMode = darkMode;
	}

	draw(cr: CanvasRenderingContext2D, width: number, height: number): void {
		const minimumHistoryLength = Math.floor(width / this.stepSize);
		if (this.history.length < minimumHistoryLength) {
			const size = minimumHistoryLength + 1;
			while (this.history.length < size) this.history.push(0);
			if (this.type === 1) {
				while (this.historySwap.length < size) this.historySwap.push(0);
			}
		}
		this.paint(cr, width, height);
	}

	private cairoSetSourceRgba(color: Color, alpha: number): string {
		const [r, g, b] = color.map(value => (this.darkMode ? 1 - value : value) * 255);
		return `rgba(${r}, ${g}, ${b}, ${alpha})`;
	}

	private graphSurfaceCreate(cr: CanvasRenderingContext2D, width: number, height: number): void {
		if (this.history.length <= 1) return;
		const stepSize = this.stepSize;
		cr.lineWidth = 0.85;
		cr.lineCap = 'round';
		cr.lineJoin = 'round';

		const drawSeries = (history: number[], color: Color): void => {
			// cairo_translate(step_size, 0), then shift left for each sample.
			cr.beginPath();
			cr.moveTo(width + stepSize, height);
			cr.lineTo(width + stepSize, (1 - (history[0] ?? 0)) * height);
			let x = width + stepSize;
			for (let i = 0; stepSize * (i - 1) <= width; i++) {
				x -= stepSize;
				cr.lineTo(x, (1 - (history[i] ?? 0)) * height);
			}
			cr.lineTo(x, height);
			cr.fillStyle = this.cairoSetSourceRgba(color, 0.3);
			cr.fill();
			cr.strokeStyle = this.cairoSetSourceRgba(color, 1);
			cr.stroke();
		};

		drawSeries(this.history, this.type === 0 ? [1, 0.43, 0] : [0.67, 0.09, 0.32]);
		if (this.type === 1) drawSeries(this.historySwap, [0.33, 0.04, 0.16]);
	}

	private paint(cr: CanvasRenderingContext2D, width: number, height: number): void {
		if (height < 3 || width < 2) return;
		cr.save();
		cr.clearRect(0, 0, width, height);
		cr.fillStyle = this.cairoSetSourceRgba([0.96, 0.96, 0.96], 1);
		cr.fillRect(0, 0, width, height);
		cr.strokeStyle = this.cairoSetSourceRgba([0, 0, 0], 1);
		cr.lineWidth = 0.75;
		cr.strokeRect(0, 0, width, height);

		cr.strokeStyle = this.cairoSetSourceRgba([0, 0, 0], 0.3);
		cr.lineWidth = 1;
		cr.setLineDash([1.5]);
		for (let i = 25; i <= 75; i += 25) {
			cr.beginPath();
			cr.moveTo(1.5, Math.floor(i * height / 100) + 0.5);
			cr.lineTo(width - 0.5, Math.floor(i * height / 100) + 0.5);
			cr.stroke();
		}
		cr.setLineDash([]);

		// cairo_image_surface_create uses logical pixels, independent of
		// the destination scale. Paint the graph there before compositing.
		// A transparent one-pixel gutter preserves CAIRO_EXTEND_NONE when
		// the source is sampled between pixels on a HiDPI destination.
		const surface = this.surface ??= cr.canvas.ownerDocument.createElement('canvas');
		const sw = width - 1, sh = height - 1;
		if (surface.width !== sw + 2) surface.width = sw + 2;
		if (surface.height !== sh + 2) surface.height = sh + 2;
		const graph = surface.getContext('2d');
		if (graph) {
			graph.setTransform(1, 0, 0, 1, 0, 0);
			graph.clearRect(0, 0, surface.width, surface.height);
			graph.save();
			graph.translate(1, 1);
			graph.beginPath();
			graph.rect(0, 0, sw, sh);
			graph.clip();
			this.graphSurfaceCreate(graph, sw, sh);
			graph.restore();
			cr.imageSmoothingEnabled = true;
			cr.imageSmoothingQuality = 'low';
			cr.drawImage(surface, -1, -1);
		}
		cr.restore();
	}

	addPeak(peak: number, peakSwap = -1): void {
		if (peak < 0 || peak > 1 || !Number.isFinite(peak)) return;
		this.history.unshift(peak);
		if (this.history.length > 1) this.history.pop();
		if (this.type === 1) {
			this.historySwap.unshift(peakSwap);
			if (this.historySwap.length > 1) this.historySwap.pop();
		}
	}

	setStepSize(stepSize: number): void {
		// GtkParamSpecFloat lower bound is 0.1.
		this.stepSize = Math.max(0.1, stepSize);
	}

	setType(type: number): void {
		this.type = type;
	}

	clear(): void {
		this.history.length = 0;
		this.historySwap.length = 0;
	}
}

export function widgetIsDarkMode(red: number, green: number, blue: number): boolean {
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.5;
}
