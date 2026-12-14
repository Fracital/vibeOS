// Chrome Tabs owns tab geometry and rendering. This adapter replaces its
// Draggabilly interaction with one cancellable, pointer-based drag session.
import ChromeTabs from 'chrome-tabs';

interface TabDrag {
	tab: HTMLElement;
	pointerId: number;
	startX: number;
	startY: number;
	lastX: number;
	grabOffset: number;
	containerLeft: number;
	containerWidth: number;
	viewportLeft: number;
	viewportRight: number;
	tabWidth: number;
	slotCenters: number[];
	startIndex: number;
	started: boolean;
	position: number;
}

const dragThreshold = 5;
const tearOffThreshold = 64;
const tearSideThreshold = 90;
const reorderHysteresis = 7;
const settleDuration = 175;
const edgeScrollZone = 30;
const minReadableTabContent = 72;
const pinnedTabContentWidth = 32;
const maxTabContentWidth = 212;
const australisWingMargin = 14;
const australisOverlap = 1;
const tabSizeSmall = 88;
const tabSizeSmaller = 62;
const tabSizeMini = 48;
let nextAustralisInstance = 0;

function buildAustralisDefs(id: number): SVGSVGElement {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('class', 'vibe-australis-defs');
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('width', '0');
	svg.setAttribute('height', '0');
	svg.innerHTML = [
		'<defs>',
		`<linearGradient id="vibe-australis-active-${id}" x1="0" y1="0" x2="0" y2="1">`,
		'<stop offset="0%" stop-color="#fafafa"/>',
		'<stop offset="55%" stop-color="#f5f5f5"/>',
		'<stop offset="100%" stop-color="#f1f1f1"/>',
		'</linearGradient>',
		`<linearGradient id="vibe-australis-hover-${id}" x1="0" y1="0" x2="0" y2="1">`,
		'<stop offset="0%" stop-color="rgba(255,255,255,0.16)"/>',
		'<stop offset="100%" stop-color="rgba(255,255,255,0.06)"/>',
		'</linearGradient>',
		`<symbol id="vibe-australis-left-${id}" viewBox="0 0 214 31">`,
		'<path class="australis-tab-fill" d="M0 31 C6.5 31 9.5 24 11.5 13.5 C13.5 4 15.8 1 22.5 1 L214 1 L214 31 Z"/>',
		'<path class="australis-tab-stroke" d="M0 30.5 C6.5 30.5 9.5 23.5 11.5 13 C13.5 3.5 15.8 0.5 22.5 0.5 L214 0.5" fill="none" stroke-width="1"/>',
		'<path class="australis-tab-highlight" d="M1.2 30.5 C7.5 30.5 10.5 23.5 12.5 13.5 C14.5 4.5 16.5 1.5 22.5 1.5 L214 1.5" fill="none" stroke-width="1"/>',
		'</symbol>',
		`<symbol id="vibe-australis-right-${id}" viewBox="0 0 214 31">`,
		`<use href="#vibe-australis-left-${id}"/>`,
		'</symbol>',
		'</defs>',
	].join('');
	return svg;
}

export class VibeChromeTabs extends ChromeTabs {
	private drag: TabDrag | null = null;
	private frame = 0;
	private settleAnimation: Animation | null = null;
	private settleTimer = 0;
	private readonly australisId = ++nextAustralisInstance;
	private defsEl: SVGSVGElement | null = null;
	private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

	private readonly onResize = () => {
		this.cancelDrag();
		this.layoutTabs();
	};

	private readonly onPointerDown = (event: PointerEvent) => {
		if(event.button !== 0 || !event.isPrimary || this.drag)return;
		if(!(event.target instanceof Element))return;
		if(event.target.closest('.chrome-tab-close, button, a, input'))return;
		const tab = event.target.closest<HTMLElement>('.chrome-tab');
		if(!tab || !this.tabContentEl.contains(tab))return;
		this.interruptSettle();
		const bounds = tab.getBoundingClientRect();
		const container = this.tabContentEl.getBoundingClientRect();
		const viewport = this.el.getBoundingClientRect();
		const tabs = this.tabEls;
		const positions = this.australisTabPositions();
		this.drag = {
			tab,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			lastX: event.clientX,
			grabOffset: event.clientX - bounds.left,
			containerLeft: container.left,
			containerWidth: container.width,
			viewportLeft: viewport.left,
			viewportRight: viewport.right,
			tabWidth: bounds.width,
			slotCenters: positions.map((left, index) => left + (tabs[index]?.offsetWidth ?? bounds.width) / 2),
			startIndex: this.tabEls.indexOf(tab),
			started: false,
			position: bounds.left - container.left,
		};
		// Browser tab activation on press should not wait for the click on release.
		if(this.activeTabEl !== tab)this.setCurrentTab(tab);
	};

	private readonly onPointerMove = (event: PointerEvent) => {
		const drag = this.drag;
		if(!drag || drag.pointerId !== event.pointerId)return;
		drag.lastX = event.clientX;
		const outsideSide = event.clientX < drag.viewportLeft - tearSideThreshold ||
			event.clientX > drag.viewportRight + tearSideThreshold;
		const singleTabMove = this.tabEls.length <= 1 &&
			Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= dragThreshold;
		if(singleTabMove || Math.abs(event.clientY - drag.startY) >= tearOffThreshold || outsideSide){
			const tabEl = drag.tab;
			const {pointerId, grabOffset} = drag;
			this.finishDrag(true);
			this.el.dispatchEvent(new CustomEvent('tabTearOff', {
				bubbles: true,
				detail: {tabEl, pointerId, clientX: event.clientX, clientY: event.clientY, grabOffset},
			}));
			event.preventDefault();
			return;
		}
		if(!drag.started){
			if(Math.abs(drag.lastX - drag.startX) < dragThreshold)return;
			drag.started = true;
			this.tabContentEl.setPointerCapture(event.pointerId);
			this.el.classList.add('chrome-tabs-is-sorting');
			drag.tab.classList.add('chrome-tab-is-dragging');
		}
		event.preventDefault();
		if(!this.frame)this.frame = requestAnimationFrame(this.updateDrag);
	};

	private readonly updateDrag = () => {
		this.frame = 0;
		const drag = this.drag;
		if(!drag || !drag.started)return;
		if(this.el.scrollWidth > this.el.clientWidth){
			const leftDistance = drag.lastX - drag.viewportLeft;
			const rightDistance = drag.viewportRight - drag.lastX;
			const previousScroll = this.el.scrollLeft;
			if(leftDistance < edgeScrollZone){
				this.el.scrollLeft -= Math.max(2, Math.round((edgeScrollZone - leftDistance) * 0.55));
			}else if(rightDistance < edgeScrollZone){
				this.el.scrollLeft += Math.max(2, Math.round((edgeScrollZone - rightDistance) * 0.55));
			}
			const scrolled = this.el.scrollLeft - previousScroll;
			if(scrolled){
				drag.containerLeft -= scrolled;
				if(!this.frame)this.frame = requestAnimationFrame(this.updateDrag);
			}
		}
		const available = Math.max(0, drag.containerWidth - drag.tabWidth);
		drag.position = Math.max(0, Math.min(available, drag.lastX - drag.containerLeft - drag.grabOffset));
		drag.tab.style.transform = `translate3d(${drag.position}px, 0, 0)`;

		const currentIndex = this.tabEls.indexOf(drag.tab);
		if(currentIndex < 0)return;
		const tabs = this.tabEls;
		const isPinned = drag.tab.hasAttribute('data-pinned');
		const pinnedCount = tabs.filter((t) => t.hasAttribute('data-pinned')).length;
		const minIndex = isPinned ? 0 : pinnedCount;
		const maxIndex = isPinned ? Math.max(0, pinnedCount - 1) : tabs.length - 1;
		const centers = drag.slotCenters;
		const pointerCenter = drag.position + drag.tabWidth / 2;
		let destination = currentIndex;
		let shortestDistance = Math.abs(pointerCenter - centers[currentIndex]);
		for(let index = minIndex; index <= maxIndex; index++){
			const distance = Math.abs(pointerCenter - centers[index]);
			if(distance < shortestDistance){
				shortestDistance = distance;
				destination = index;
			}
		}
		if(destination === currentIndex)return;
		const boundary = (centers[currentIndex] + centers[destination]) / 2;
		if(destination > currentIndex && pointerCenter < boundary + reorderHysteresis)return;
		if(destination < currentIndex && pointerCenter > boundary - reorderHysteresis)return;
		super.animateTabMove(drag.tab, currentIndex, destination);
	};

	private readonly onPointerUp = (event: PointerEvent) => {
		if(this.drag?.pointerId !== event.pointerId)return;
		this.drag.lastX = event.clientX;
		this.finishDrag(false);
	};

	private readonly onPointerCancel = (event: PointerEvent) => {
		if(this.drag?.pointerId !== event.pointerId)return;
		this.finishDrag(true);
	};

	private readonly onCaptureLost = (event: PointerEvent) => {
		if(this.drag?.pointerId === event.pointerId)this.finishDrag(true);
	};

	private readonly onKeyDown = (event: KeyboardEvent) => {
		if(event.key !== 'Escape' || !this.drag)return;
		event.preventDefault();
		this.finishDrag(true);
	};

	private readonly onVisibility = () => {
		if(document.hidden)this.cancelDrag();
	};

	private readonly onWheel = (event: WheelEvent) => {
		if(this.el.scrollWidth <= this.el.clientWidth)return;
		const amount = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
		if(!amount)return;
		const before = this.el.scrollLeft;
		this.el.scrollLeft += amount;
		if(this.el.scrollLeft !== before)event.preventDefault();
	};

	private readonly onMouseDown = (event: MouseEvent) => {
		if(event.button !== 1 || !(event.target instanceof Element))return;
		const tab = event.target.closest<HTMLElement>('.chrome-tab');
		if(!tab || !this.tabContentEl.contains(tab))return;
		// Suppress browser autoscroll so middle-click cleanly closes the tab.
		event.preventDefault();
	};

	private readonly onAuxClick = (event: MouseEvent) => {
		if(event.button !== 1 || !(event.target instanceof Element))return;
		const tab = event.target.closest<HTMLElement>('.chrome-tab');
		if(!tab || !this.tabContentEl.contains(tab))return;
		event.preventDefault();
		event.stopPropagation();
		const closeEl = tab.querySelector<HTMLElement>('.chrome-tab-close');
		if(closeEl)closeEl.click();
		else this.removeTab(tab);
	};

	private readonly onDblClick = (event: MouseEvent) => {
		if(event.button !== 0 || !(event.target instanceof Element))return;
		if(event.target.closest('.chrome-tab, button, a, input'))return;
		event.preventDefault();
		event.stopPropagation();
		this.el.dispatchEvent(new CustomEvent('tabStripDblClick', { bubbles: true }));
	};

	private interruptSettle(): void {
		if(this.settleTimer){
			window.clearTimeout(this.settleTimer);
			this.settleTimer = 0;
		}
		if(this.settleAnimation){
			this.settleAnimation.cancel();
			this.settleAnimation = null;
		}
		this.el.classList.remove('chrome-tabs-is-sorting');
		this.tabEls.forEach((tab) => tab.classList.remove('chrome-tab-is-settling'));
	};

	private finishDrag(restoreOrder: boolean): void {
		const drag = this.drag;
		if(!drag)return;
		if(this.frame){
			cancelAnimationFrame(this.frame);
			this.frame = 0;
		}
		if(drag.started && !restoreOrder)this.updateDrag();
		if(this.frame){
			cancelAnimationFrame(this.frame);
			this.frame = 0;
		}
		this.drag = null;
		if(this.tabContentEl.hasPointerCapture(drag.pointerId))this.tabContentEl.releasePointerCapture(drag.pointerId);
		if(restoreOrder && this.tabEls.indexOf(drag.tab) !== drag.startIndex){
			super.animateTabMove(drag.tab, this.tabEls.indexOf(drag.tab), drag.startIndex);
		}
		drag.tab.classList.remove('chrome-tab-is-dragging');
		if(!drag.started){
			this.el.classList.remove('chrome-tabs-is-sorting');
			return;
		}
		const index = this.tabEls.indexOf(drag.tab);
		const target = this.australisTabPositions()[index] ?? drag.position;
		if(!this.reducedMotion.matches && Math.abs(drag.position - target) > 0.5){
			drag.tab.classList.add('chrome-tab-is-settling');
			this.settleAnimation = drag.tab.animate([
				{transform: `translate3d(${drag.position}px, 0, 0)`},
				{transform: `translate3d(${target}px, 0, 0)`},
			], {duration: settleDuration, easing: 'cubic-bezier(.18, .82, .22, 1)'});
		}
		drag.tab.style.removeProperty('transform');
		const cleanup = () => {
			this.settleTimer = 0;
			this.interruptSettle();
		};
		if(this.reducedMotion.matches){
			cleanup();
		}else{
			this.settleTimer = window.setTimeout(cleanup, settleDuration + 25);
		}
	};

	init(element: HTMLElement): void {
		super.init(element);
		this.el.style.setProperty('--tab-content-margin', `${australisWingMargin}px`);
		this.el.style.setProperty('--australis-active-fill', `url(#vibe-australis-active-${this.australisId})`);
		this.el.style.setProperty('--australis-hover-fill', `url(#vibe-australis-hover-${this.australisId})`);
		this.defsEl?.remove();
		this.defsEl = buildAustralisDefs(this.australisId);
		this.el.prepend(this.defsEl);
		this.layoutTabs();
	}

	createNewTabEl(): HTMLElement {
		const id = this.australisId;
		const div = document.createElement('div');
		div.innerHTML = [
			'<div class="chrome-tab">',
			'  <div class="chrome-tab-dividers"></div>',
			'  <div class="chrome-tab-background">',
			'    <svg version="1.1" xmlns="http://www.w3.org/2000/svg">',
			`      <svg width="52%" height="100%"><use href="#vibe-australis-left-${id}" width="214" height="31" class="chrome-tab-geometry"/></svg>`,
			`      <g transform="scale(-1, 1)"><svg width="52%" height="100%" x="-100%" y="0"><use href="#vibe-australis-right-${id}" width="214" height="31" class="chrome-tab-geometry"/></svg></g>`,
			'    </svg>',
			'  </div>',
			'  <div class="chrome-tab-content">',
			'    <div class="chrome-tab-favicon"></div>',
			'    <div class="chrome-tab-title"></div>',
			'    <div class="chrome-tab-drag-handle"></div>',
			'    <div class="chrome-tab-close"></div>',
			'  </div>',
			'</div>',
		].join('');
		return div.firstElementChild as HTMLElement;
	}

	setupEvents(): void {
		window.addEventListener('resize', this.onResize);
		this.el.addEventListener('pointerdown', this.onPointerDown, true);
		this.el.addEventListener('mousedown', this.onMouseDown);
		this.el.addEventListener('auxclick', this.onAuxClick);
		this.el.addEventListener('dblclick', this.onDblClick);
		window.addEventListener('pointermove', this.onPointerMove, true);
		window.addEventListener('pointerup', this.onPointerUp, true);
		window.addEventListener('pointercancel', this.onPointerCancel, true);
		this.tabContentEl.addEventListener('lostpointercapture', this.onCaptureLost);
		window.addEventListener('keydown', this.onKeyDown, true);
		window.addEventListener('blur', this.cancelDrag);
		document.addEventListener('visibilitychange', this.onVisibility);
		this.el.addEventListener('wheel', this.onWheel, {passive:false});
	}

	// This replaces upstream Draggabilly event handlers, not Chrome Tabs layout.
	setupDraggabilly(): void {}

	isTabPinned(tab: HTMLElement): boolean {
		return tab.hasAttribute('data-pinned');
	}

	get pinnedCount(): number {
		return this.tabEls.filter((tab) => tab.hasAttribute('data-pinned')).length;
	}

	setTabPinned(tab: HTMLElement, pinned: boolean): void {
		this.cancelDrag();
		this.interruptSettle();
		const currentIndex = this.tabEls.indexOf(tab);
		if(currentIndex < 0 || this.isTabPinned(tab) === pinned)return;
		const otherPinned = this.tabEls.filter((entry) => entry !== tab && entry.hasAttribute('data-pinned')).length;
		tab.toggleAttribute('data-pinned', pinned);
		const targetIndex = otherPinned;
		if(currentIndex !== targetIndex){
			super.animateTabMove(tab, currentIndex, targetIndex);
		}
		this.layoutTabs();
	}

	get tabContentWidths(): number[] {
		const tabs = this.tabEls;
		const numberOfTabs = tabs.length;
		if(!numberOfTabs)return [];
		const pinnedCount = tabs.filter((tab) => tab.hasAttribute('data-pinned')).length;
		const unpinnedCount = numberOfTabs - pinnedCount;
		const tabsContentWidth = this.tabContentEl.clientWidth;
		const cumulativeOverlap = (numberOfTabs - 1) * australisOverlap;
		const pinnedTotal = pinnedCount * pinnedTabContentWidth;
		let floored = minReadableTabContent;
		let extraRemaining = 0;
		if(unpinnedCount > 0){
			const targetWidth = (tabsContentWidth - (2 * australisWingMargin) + cumulativeOverlap - pinnedTotal) / unpinnedCount;
			const clamped = Math.max(minReadableTabContent, Math.min(maxTabContentWidth, targetWidth));
			floored = Math.floor(clamped);
			const totalUsingTarget = pinnedTotal + (floored * unpinnedCount) + (2 * australisWingMargin) - cumulativeOverlap;
			extraRemaining = Math.max(0, tabsContentWidth - totalUsingTarget);
		}
		const widths: number[] = [];
		for(let i = 0; i < numberOfTabs; i++){
			if(tabs[i].hasAttribute('data-pinned')){
				widths.push(pinnedTabContentWidth);
				continue;
			}
			const extra = floored < maxTabContentWidth && extraRemaining > 0 ? 1 : 0;
			widths.push(floored + extra);
			if(extraRemaining > 0)extraRemaining -= 1;
		}
		return widths;
	}

	get tabContentPositions(): number[] {
		const positions: number[] = [];
		let position = australisWingMargin;
		this.tabContentWidths.forEach((width, i) => {
			positions.push(position - i * australisOverlap);
			position += width;
		});
		return positions;
	}

	private australisTabPositions(): number[] {
		return this.tabContentPositions.map((contentPosition) => contentPosition - australisWingMargin);
	}

	private syncAdjacentActive(): void {
		const tabs = this.tabEls;
		const activeIndex = tabs.findIndex((tab) => tab.hasAttribute('active'));
		tabs.forEach((tab, index) => {
			tab.toggleAttribute('data-before-active', activeIndex > 0 && index === activeIndex - 1);
			tab.toggleAttribute('data-after-active', activeIndex >= 0 && index === activeIndex + 1);
		});
	}

	layoutTabs(): void {
		// Avoid the package's 24px minimum, which leaves almost no safe drag
		// surface beside the close button. Scroll rather than crush tab targets.
		const tabs = this.tabEls;
		const count = tabs.length;
		const pinnedCount = tabs.filter((tab) => tab.hasAttribute('data-pinned')).length;
		const unpinnedCount = count - pinnedCount;
		this.tabContentEl.style.minWidth = count
			? `${pinnedCount * (pinnedTabContentWidth - australisOverlap) + unpinnedCount * (minReadableTabContent - australisOverlap) + australisWingMargin * 2 + australisOverlap}px`
			: '';
		const widths = this.tabContentWidths;
		const positions = this.australisTabPositions();
		let lastRight = 0;
		tabs.forEach((tabEl, i) => {
			const pinned = tabEl.hasAttribute('data-pinned');
			const contentWidth = widths[i] ?? (pinned ? pinnedTabContentWidth : minReadableTabContent);
			const width = contentWidth + (2 * australisWingMargin);
			tabEl.style.width = `${width}px`;
			tabEl.toggleAttribute('is-small', !pinned && contentWidth < tabSizeSmall);
			tabEl.toggleAttribute('is-smaller', !pinned && contentWidth < tabSizeSmaller);
			tabEl.toggleAttribute('is-mini', !pinned && contentWidth < tabSizeMini);
			lastRight = (positions[i] ?? 0) + width;
		});
		const instanceId = this.el.getAttribute('data-chrome-tabs-instance-id') ?? '0';
		const scope = `.chrome-tabs[data-chrome-tabs-instance-id="${instanceId}"]`;
		let styleHTML = '';
		positions.forEach((position, i) => {
			styleHTML += `${scope} .chrome-tab:nth-child(${i + 1}){transform:translate3d(${position}px,0,0)}`;
		});
		styleHTML += `${scope} .chrome-tab[data-pinned] .chrome-tab-title,${scope} .chrome-tab[data-pinned] .chrome-tab-close{display:none!important}`;
		styleHTML += `${scope} .chrome-tab[data-pinned] .chrome-tab-content{justify-content:center;padding-left:4px;padding-right:4px}`;
		styleHTML += `${scope} .chrome-tab[data-pinned] .chrome-tab-favicon{margin-left:0;margin-right:0}`;
		if(this.styleEl)this.styleEl.textContent = styleHTML;
		this.syncAdjacentActive();
		const host = this.el.parentElement;
		if(host){
			const clampedEnd = Math.min(lastRight, this.el.clientWidth);
			host.style.setProperty('--tabs-end', `${Math.max(0, Math.round(clampedEnd))}px`);
		}
	}

	setCurrentTab(tab: HTMLElement): void {
		super.setCurrentTab(tab);
		this.syncAdjacentActive();
		if(this.drag)return;
		const index = this.tabEls.indexOf(tab);
		if(index < 0)return;
		const left = this.australisTabPositions()[index];
		const right = left + tab.offsetWidth;
		const scrollLeft = this.el.scrollLeft;
		const inset = 8;
		if(left < scrollLeft + inset){
			this.el.scrollLeft = Math.max(0, left - inset);
		}else if(right > scrollLeft + this.el.clientWidth - inset){
			this.el.scrollLeft = right - this.el.clientWidth + inset;
		}
	}

	animateTabMove(tab: HTMLElement, from: number, to: number): void {
		this.cancelDrag();
		this.interruptSettle();
		if(!this.reducedMotion.matches)this.el.classList.add('chrome-tabs-is-sorting');
		super.animateTabMove(tab, from, to);
		this.syncAdjacentActive();
		if(!this.reducedMotion.matches){
			this.settleTimer = window.setTimeout(() => this.interruptSettle(), settleDuration + 25);
		}
	}

	addTab(properties?: {id?: string; title?: string; favicon?: string | false}, options?: {animate?: boolean; background?: boolean}): void {
		this.cancelDrag();
		super.addTab(properties, options);
		this.syncAdjacentActive();
	}

	removeTab(tab: HTMLElement): void {
		this.cancelDrag();
		super.removeTab(tab);
		this.syncAdjacentActive();
	}

	cancelDrag = (): void => {
		this.finishDrag(true);
	};

	dispose(): void {
		this.cancelDrag();
		this.interruptSettle();
		window.removeEventListener('resize', this.onResize);
		this.el.removeEventListener('pointerdown', this.onPointerDown, true);
		this.el.removeEventListener('mousedown', this.onMouseDown);
		this.el.removeEventListener('auxclick', this.onAuxClick);
		this.el.removeEventListener('dblclick', this.onDblClick);
		window.removeEventListener('pointermove', this.onPointerMove, true);
		window.removeEventListener('pointerup', this.onPointerUp, true);
		window.removeEventListener('pointercancel', this.onPointerCancel, true);
		this.tabContentEl.removeEventListener('lostpointercapture', this.onCaptureLost);
		window.removeEventListener('keydown', this.onKeyDown, true);
		window.removeEventListener('blur', this.cancelDrag);
		document.removeEventListener('visibilitychange', this.onVisibility);
		this.el.removeEventListener('wheel', this.onWheel);
		this.defsEl?.remove();
		this.defsEl = null;
		this.styleEl?.remove();
	}
}
