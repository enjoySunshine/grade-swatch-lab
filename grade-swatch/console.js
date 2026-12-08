/*
 * grade-swatch-lab · 调色台前端
 * -----------------------------
 * 左栏：样式表里的原生 color-mix() / linear-gradient（浏览器求值，对色基准）。
 * 右栏：grade-swatch.mjs 用仓库 culori 计算的 oklch 行、十六进制与 canvas 块。
 *
 * 调色单(sheet.json)是唯一数据源：比例控件一改，模型、实时写回的样式表
 * 那一行、左栏预览、右栏画布与导出色号一起重绘；首次加载即按单子里的
 * 新比例渲染，不会停在上一版颜色。
 */

import {
	buildColorMixExpression,
	evaluateCard,
	evaluateGradient,
	renderStylesheet,
	summarizeSheet,
	formatReport,
	publicResults,
	cssColorToHex
} from './grade-swatch.mjs';

const sheetUrl = new URL('./sheet.json', import.meta.url);
const liveStyleId = 'grade-live-stylesheet';
const statusEl = document.getElementById('status');
const reportEl = document.getElementById('export-report');
const listEl = document.getElementById('card-list');

let sheet = null;
let initialSheetJson = '';
let lastResults = [];
const cardViews = new Map();

const setStatus = message => {
	if (statusEl) {
		statusEl.textContent = message || '';
	}
};

function paintSolidCanvas(canvas, hex8) {
	const ctx = canvas.getContext('2d');
	const w = canvas.width;
	const h = canvas.height;
	ctx.clearRect(0, 0, w, h);
	ctx.fillStyle = hex8;
	ctx.fillRect(0, 0, w, h);
}

function paintGradientCanvas(canvas, card) {
	const gradient = evaluateGradient(card, 48);
	const ctx = canvas.getContext('2d');
	const w = canvas.width;
	const h = canvas.height;
	ctx.clearRect(0, 0, w, h);
	const linear = ctx.createLinearGradient(0, 0, w, 0);
	gradient.samples.forEach(sample => {
		linear.addColorStop(sample.t, sample.hex);
	});
	ctx.fillStyle = linear;
	ctx.fillRect(0, 0, w, h);
	return gradient;
}

function el(tag, className, text) {
	const node = document.createElement(tag);
	if (className) {
		node.className = className;
	}
	if (text !== undefined) {
		node.textContent = text;
	}
	return node;
}

/*
	为一张卡片构建 DOM（只构建一次，之后按模型刷新）。
*/
function buildCardView(card) {
	const section = el('section', 'card');
	section.dataset.cardId = card.id;
	section.setAttribute('aria-label', card.name);

	// ---- 左栏：浏览器样式表预览 ----
	const left = el('div', 'cell left-cell');
	left.appendChild(
		el('div', 'cell-label', `左栏 · 浏览器样式表预览 · 第 ${card.index} 格`)
	);
	const preview = el(
		'div',
		`swatch grade-preview-swatch preview-swatch${card.kind === 'gradient' ? ' gradient-tall' : ''}`
	);
	preview.dataset.role = 'preview-swatch';
	preview.dataset.cardId = card.id;
	preview.title = '浏览器原生 color-mix / 渐变渲染';
	left.appendChild(preview);
	const lineCode = el('code', 'stylesheet-line');
	lineCode.dataset.role = 'stylesheet-line';
	left.appendChild(lineCode);

	// ---- 中栏：调色单比例 / 不透明度控件 ----
	const controls = el('div', 'cell controls');
	controls.appendChild(el('div', 'cell-label', '调色单 · 混合比例'));

	const ratioControl = el('div', 'control');
	const ratioLabel = el('label');
	ratioLabel.appendChild(el('span', '', '第一色占比'));
	const ratioValue = el('output', 'ratio-value');
	ratioLabel.appendChild(ratioValue);
	ratioControl.appendChild(ratioLabel);
	const ratioInput = document.createElement('input');
	ratioInput.type = 'range';
	ratioInput.min = '0';
	ratioInput.max = '100';
	ratioInput.step = '1';
	ratioInput.dataset.role = 'ratio';
	ratioControl.appendChild(ratioInput);
	controls.appendChild(ratioControl);

	const opacityControl = el('div', 'control');
	const opacityLabel = el('label');
	opacityLabel.appendChild(el('span', '', '卡片单独写下的不透明度'));
	const opacityValue = el('output', 'opacity-value');
	opacityLabel.appendChild(opacityValue);
	opacityControl.appendChild(opacityLabel);
	const opacityInput = document.createElement('input');
	opacityInput.type = 'range';
	opacityInput.min = '0';
	opacityInput.max = '100';
	opacityInput.step = '1';
	opacityInput.dataset.role = 'opacity';
	opacityControl.appendChild(opacityInput);
	controls.appendChild(opacityControl);

	if (card.note) {
		controls.appendChild(el('p', 'role', card.note));
	}

	// ---- 右栏：脚本导出 + 画布 ----
	const right = el('div', 'cell right-cell');
	right.appendChild(
		el('div', 'cell-label', '右栏 · 仓库调色脚本导出 / 画布块')
	);
	const canvasWrap = el('div', 'export-canvas-wrap');
	const canvas = document.createElement('canvas');
	canvas.width = card.kind === 'gradient' ? 480 : 360;
	canvas.height = 120;
	canvas.dataset.role = 'canvas';
	canvas.dataset.cardId = card.id;
	canvas.setAttribute('aria-label', `${card.name} 画布色块`);
	canvasWrap.appendChild(canvas);

	let midpointCanvas = null;
	if (card.kind === 'gradient') {
		const midBox = el('div', 'midpoint-block');
		midpointCanvas = document.createElement('canvas');
		midpointCanvas.width = 120;
		midpointCanvas.height = 120;
		midpointCanvas.dataset.role = 'midpoint-canvas';
		midpointCanvas.dataset.cardId = card.id;
		midBox.appendChild(midpointCanvas);
		canvasWrap.appendChild(midBox);
	}
	right.appendChild(canvasWrap);

	const lines = el('div', 'export-lines');
	const oklchLine = el('code', 'export-line');
	oklchLine.dataset.role = 'oklch-line';
	const hexLine = el('code', 'export-line');
	hexLine.dataset.role = 'hex-line';
	const matchBadge = el('span', 'match na', '等待对色…');
	matchBadge.dataset.role = 'match';
	lines.appendChild(oklchLine);
	lines.appendChild(hexLine);
	lines.appendChild(matchBadge);
	right.appendChild(lines);

	section.append(left, controls, right);
	listEl.appendChild(section);

	const view = {
		section,
		preview,
		lineCode,
		ratioInput,
		ratioValue,
		opacityInput,
		opacityValue,
		canvas,
		midpointCanvas,
		oklchLine,
		hexLine,
		matchBadge
	};
	cardViews.set(card.id, view);

	ratioInput.addEventListener('input', () => {
		const value = Number(ratioInput.value);
		// 两张颜色按当前比例归一：第一色 value%，第二色剩余。
		card.items = [
			{ color: card.items[0].color, percentage: value },
			{ color: card.items[1].color, percentage: 100 - value }
		];
		card.expression = buildColorMixExpression(card);
		refreshAll(
			`比例已改为 ${value}% / ${100 - value}%，色块与样式表行已同步`
		);
	});

	opacityInput.addEventListener('input', () => {
		card.opacity = Number(opacityInput.value) / 100;
		refreshAll(`不透明度已改为 ${opacityInput.value}%`);
	});

	return view;
}

/*
	按当前模型刷新一张卡片的右栏结果与左栏对色徽标。
*/
function refreshCard(card) {
	const view = cardViews.get(card.id);
	if (!view) {
		return null;
	}

	// 控件初值/显示与单子一致。
	const firstWeight =
		card.items &&
		card.items[0] &&
		card.items[0].percentage !== null &&
		card.items[0].percentage !== undefined
			? card.items[0].percentage
			: 50;
	view.ratioInput.value = String(Math.round(firstWeight));
	view.ratioValue.textContent = `${Math.round(firstWeight)}%`;
	const opacityPct = Math.round(
		(card.opacity === undefined ? 1 : card.opacity) * 100
	);
	view.opacityInput.value = String(opacityPct);
	view.opacityValue.textContent = `${opacityPct}%`;

	// 写回样式表那一行（左栏预览读的就是这条声明生成的 CSS 变量）。
	const mixLine = card.expression || buildColorMixExpression(card);
	const stylesheetLine =
		card.kind === 'gradient' && card.gradientExpression
			? `${card.gradientExpression}\n中点混合：${mixLine}`
			: mixLine;
	view.lineCode.textContent = stylesheetLine;

	let result;
	if (card.kind === 'gradient') {
		// 整条夜景渐变画布按两端停点短弧采样；中点块/色号走当前比例的
		// 中点混合语句（与两张 mix 卡片同一条求值路径）。
		const gradient = paintGradientCanvas(view.canvas, card);
		result = evaluateCard(card);
		if (view.midpointCanvas) {
			paintSolidCanvas(view.midpointCanvas, result.hex8);
			view.midpointCanvas.dataset.exportHex = result.hex;
			view.midpointCanvas.dataset.exportOklch = result.oklchLine;
		}
		view.canvas.dataset.gradientMidpointHex = result.hex;
		view.canvas.dataset.gradientMidpointOklch = result.oklchLine;
		view.oklchLine.textContent = `中点 ${result.oklchLine}`;
		view.hexLine.textContent = `中点 ${result.hex}｜终点 ${gradient.endLine}`;
		view.matchBadge.className = 'match na';
		view.matchBadge.textContent =
			'渐变走短弧：默认中点 360(=0)，终点回到 10°';
		view.matchBadge.dataset.match = 'gradient';
	} else {
		result = evaluateCard(card);
		paintSolidCanvas(view.canvas, result.hex8);
		view.canvas.dataset.exportHex = result.hex;
		view.canvas.dataset.exportOklch = result.oklchLine;
		view.oklchLine.textContent = result.oklchLine;
		view.hexLine.textContent = `十六进制 ${result.hex}`;
	}

	// 左栏原生预览的对色结果（浏览器已把 color-mix 解析成计算色，
	// 可能序列化为舍入后的 oklch()，交给 culori 统一转回 hex）。
	const computedHex = cssColorToHex(
		getComputedStyle(view.preview).backgroundColor
	);
	if (card.kind !== 'gradient') {
		if (
			computedHex &&
			computedHex.toLowerCase() === result.hex.toLowerCase()
		) {
			view.matchBadge.className = 'match ok';
			view.matchBadge.textContent = `✓ 浏览器预览与脚本导出一致 ${result.hex}`;
			view.matchBadge.dataset.match = 'ok';
		} else if (computedHex) {
			view.matchBadge.className = 'match bad';
			view.matchBadge.textContent = `✗ 预览 ${computedHex} ≠ 导出 ${result.hex}`;
			view.matchBadge.dataset.match = 'mismatch';
		} else {
			view.matchBadge.className = 'match na';
			view.matchBadge.textContent = `预览计算值不可读：${getComputedStyle(view.preview).backgroundColor}`;
			view.matchBadge.dataset.match = 'unknown';
		}
	}

	view.preview.dataset.computedHex = computedHex || '';
	return result;
}

/*
	用当前调色单重建实时样式表（写回样式表的那一行），并刷新所有卡片、
	导出色号报告与全局校验对象。
*/
function refreshAll(message) {
	if (!sheet) {
		return;
	}
	const style =
		document.getElementById(liveStyleId) ||
		(() => {
			const node = document.createElement('style');
			node.id = liveStyleId;
			document.head.appendChild(node);
			return node;
		})();
	style.textContent = renderStylesheet(sheet);

	lastResults = summarizeSheet(sheet);
	sheet.cards.forEach(refreshCard);

	reportEl.textContent = formatReport(sheet, lastResults);
	window.__GRADE_RESULTS__ = publicResults(lastResults);
	window.gradeSwatch = {
		get sheet() {
			return sheet;
		},
		get results() {
			return publicResults(lastResults);
		},
		refresh: () => refreshAll(),
		evaluateCard: id => {
			const card = sheet.cards.find(item => item.id === id);
			return card ? evaluateCard(card) : undefined;
		},
		cssColorToHex
	};
	window.gradeSwatch.cssColorToHex = cssColorToHex;

	if (message) {
		setStatus(message);
	}
}

function downloadStylesheet() {
	const css = renderStylesheet(sheet);
	const blob = new Blob([css], { type: 'text/css;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = 'stylesheet.css';
	document.body.appendChild(anchor);
	anchor.click();
	anchor.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyReport() {
	try {
		await navigator.clipboard.writeText(reportEl.textContent);
		setStatus('导出色号已复制到剪贴板');
	} catch (error) {
		setStatus('复制失败，可直接选择报告文本');
	}
}

async function boot() {
	try {
		const response = await fetch(sheetUrl, { cache: 'no-store' });
		if (!response.ok) {
			throw new Error(`sheet.json HTTP ${response.status}`);
		}
		sheet = await response.json();
		initialSheetJson = JSON.stringify(sheet);

		sheet.cards.forEach(buildCardView);

		document.getElementById('btn-reset').addEventListener('click', () => {
			sheet = JSON.parse(initialSheetJson);
			// 控件是按卡片构建的，重置后直接整体重绘 DOM 最稳妥。
			listEl.innerHTML = '';
			cardViews.clear();
			sheet.cards.forEach(buildCardView);
			refreshAll('已恢复调色单里的原始比例');
		});
		document
			.getElementById('btn-download-css')
			.addEventListener('click', downloadStylesheet);
		document
			.getElementById('btn-copy-report')
			.addEventListener('click', copyReport);

		refreshAll('调色单已载入，画布与样式表按当前比例渲染');
	} catch (error) {
		reportEl.textContent =
			`调色台初始化失败：${error.message}\n请用 ` +
			'`npm run console`（node scripts/serve-console.mjs）从仓库根目录打开本页。';
		console.error(error);
	}
}

boot();
