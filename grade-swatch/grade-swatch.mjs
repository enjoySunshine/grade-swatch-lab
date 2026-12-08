/*
 * grade-swatch-lab · 调色台共享逻辑
 * ----------------------------------
 * 同一份“调色单”(sheet.json) 同时驱动：
 *   - scripts/grade-swatch-export.mjs（仓库里的导出脚本，Node）
 *   - index.html + grade-swatch/console.js（浏览器调色台，左边原生样式表
 *     预览、右边走本模块用 culori 计算的导出色号与画布块）
 *
 * 所有混合都经过 src/color-mix/parseColorMix.js 注册的 color-mix()
 * 解析/求值，和浏览器里的 color-mix() 走同一套 oklch 短弧色相规则。
 */

import {
	parse,
	formatCss,
	formatHex,
	formatHex8,
	formatRgb,
	interpolate,
	fixupHueLonger,
	fixupHueIncreasing,
	fixupHueDecreasing
} from '../src/index.js';

export const clamp01 = value => Math.max(0, Math.min(1, value));

/*
	把 getComputedStyle() 读到的背景色字符串转成 #rrggbb，用于浏览器
	原生预览与脚本导出的自动对色。Chrome 会把 color-mix(in oklch, ...)
	的计算值序列化成带舍入的 oklch(...)（色相可能是 314.124 而非
	-45.875…），这里仍交给 culori 解析，落在同一个 8-bit 十六进制上。
	渐变背景的 backgroundColor 是透明色，返回 null。
*/
export function cssColorToHex(computed) {
	if (
		!computed ||
		computed === 'transparent' ||
		computed.startsWith('linear-gradient')
	) {
		return null;
	}
	const color = parse(computed);
	if (!color || color.alpha === 0) {
		return null;
	}
	return formatHex(color);
}

/*
	根据调色单里的 items（颜色 + 可选百分比）重新生成样式表那一行。
	省略百分比的颜色不写比例，CSS 会把剩余比例分给它（与原句一致）。
*/
export function buildColorMixExpression(card) {
	const huePart =
		card.hueInterpolation && card.hueInterpolation !== 'shorter'
			? ` ${card.hueInterpolation} hue`
			: '';
	const items = card.items
		.map(item => {
			const weight =
				item.percentage === null || item.percentage === undefined
					? ''
					: ` ${item.percentage}%`;
			return `${item.color}${weight}`;
		})
		.join(', ');
	return `color-mix(in ${card.space}${huePart}, ${items})`;
}

/*
	应用一张卡片“原来单独写下的不透明度”（card.opacity，作用在整张卡片
	导出的颜色上），返回带最终 alpha 的颜色对象。
*/
export function applyCardOpacity(color, opacity) {
	const alpha = clamp01(opacity === undefined ? 1 : opacity);
	if (alpha === 1) {
		return color;
	}
	return {
		...color,
		alpha: clamp01((color.alpha === undefined ? 1 : color.alpha) * alpha)
	};
}

/*
	求值一张 mix 卡片，返回导出色号（oklch 行 + 十六进制）与画布用色。
*/
export function evaluateCard(card) {
	const expression = card.expression || buildColorMixExpression(card);
	const mixed = parse(expression);
	if (!mixed) {
		throw new Error(`无法解析混合语句：${expression}`);
	}
	const color = applyCardOpacity(mixed, card.opacity);
	const oklchLine = formatCss(color);
	const hex = formatHex(color);
	const hex8 = formatHex8(color);
	const rgb = formatRgb(color);
	return {
		id: card.id,
		name: card.name,
		kind: card.kind || 'mix',
		expression,
		color,
		oklchLine,
		hex,
		hex8,
		rgb,
		opacity: color.alpha === undefined ? 1 : color.alpha
	};
}

const HUE_FIXUPS = {
	longer: fixupHueLonger,
	increasing: fixupHueIncreasing,
	decreasing: fixupHueDecreasing
	// 'shorter' / undefined 时使用 oklch 模式定义自带的 fixupHueShorter
};

/*
	把渐变卡片按指定色相路径采样成一串停点，供右边画布逐段绘制。
	中点 t = card.midpoint（默认 0.5）必须落在 0/360，而不是绕到 180。
*/
export function evaluateGradient(card, sampleCount = 32) {
	const stopColors = card.stops.map(stop => parse(stop.color));
	if (stopColors.some(color => !color)) {
		throw new Error(`渐变停点无法解析：${card.id}`);
	}
	const hueFixup = HUE_FIXUPS[card.hueInterpolation];
	const overrides = hueFixup ? { h: { fixup: hueFixup } } : undefined;
	// 非默认色相方法直接交给 interpolate 的覆盖表（见 color-mix 引擎）。
	const interpolator = interpolate(
		stopColors,
		card.space || 'oklch',
		overrides
	);
	const samples = [];
	for (let i = 0; i <= sampleCount; i++) {
		const t = i / sampleCount;
		const color = interpolator(t);
		samples.push({
			t,
			color,
			hex: formatHex(color),
			css: formatCss(color)
		});
	}
	const midpointT = card.midpoint === undefined ? 0.5 : card.midpoint;
	const midpointColor = interpolator(midpointT);
	const midpoint = {
		id: card.id,
		name: card.name,
		kind: 'gradient-midpoint',
		expression: card.expression || buildColorMixExpression(card),
		color: applyCardOpacity(midpointColor, card.opacity),
		oklchLine: formatCss(applyCardOpacity(midpointColor, card.opacity)),
		hex: formatHex(midpointColor),
		hex8: formatHex8(midpointColor),
		rgb: formatRgb(midpointColor),
		opacity: card.opacity === undefined ? 1 : card.opacity
	};
	const startLine = formatCss(stopColors[0]);
	const endLine = formatCss(stopColors[stopColors.length - 1]);
	return {
		id: card.id,
		name: card.name,
		samples,
		midpoint,
		startLine,
		endLine
	};
}

/*
	把整张调色单渲染成要写回样式表的 CSS 文本。比例一改，这里生成的
	那一行就跟着变；浏览器调色台用同一段文本更新实时 <style>。
*/
export function renderStylesheet(sheet) {
	const lines = [];
	lines.push('/*');
	lines.push(' * grade-swatch-lab · 调色台样式表');
	lines.push(
		' * 由 grade-swatch/grade-swatch.mjs 从 grade-swatch/sheet.json 生成，'
	);
	lines.push(
		' * 也可运行 `npm run grade`（node scripts/grade-swatch-export.mjs）写回。'
	);
	lines.push(
		' * 混合比例以调色单为准；左边预览直接使用这里的 color-mix()/gradient。'
	);
	lines.push(' */');
	lines.push(':root {');
	for (const card of sheet.cards) {
		const declaration =
			card.kind === 'gradient' && card.gradientExpression
				? card.gradientExpression
				: card.expression || buildColorMixExpression(card);
		lines.push(`\t--grade-${card.id}: ${declaration};`);
		lines.push(
			`\t--grade-${card.id}-opacity: ${card.opacity === undefined ? 1 : card.opacity};`
		);
	}
	lines.push('}');
	lines.push('');
	for (const card of sheet.cards) {
		lines.push(`.grade-preview-swatch[data-card-id="${card.id}"] {`);
		lines.push(`\tbackground: var(--grade-${card.id});`);
		lines.push(`\topacity: var(--grade-${card.id}-opacity);`);
		lines.push('}');
		lines.push('');
	}
	return lines.join('\n');
}

/*
	导出整张调色单的结果（CLI 报告 / 页面导出色号面板 / 无头校验共用）。
*/
export function summarizeSheet(sheet) {
	return sheet.cards.map(card => {
		if (card.kind === 'gradient') {
			const gradient = evaluateGradient(card);
			// 渐变卡片的“中点色号”取调色单上的中点混合语句（card.expression），
			// 这样比例控件改动后，导出报告与画布中点块同源同步。
			const midpoint = card.expression
				? evaluateCard(card)
				: gradient.midpoint;
			return {
				id: card.id,
				name: card.name,
				kind: 'gradient',
				midpoint,
				startLine: gradient.startLine,
				endLine: gradient.endLine
			};
		}
		return evaluateCard(card);
	});
}

/*
	场记核对用的纯文本报告：每张卡片的 oklch 行与十六进制。
*/
export function formatReport(sheet, results) {
	const out = [];
	out.push('grade-swatch-lab · 导出色号（调色脚本 / culori color-mix）');
	out.push(`调色单：${sheet.lab || 'grade-swatch/sheet.json'}`);
	out.push('');
	results.forEach((result, i) => {
		out.push(`[${i + 1}] ${result.name}（${result.id}）`);
		if (result.kind === 'gradient') {
			const m = result.midpoint;
			out.push(`  中点 oklch: ${m.oklchLine}`);
			out.push(`  中点 hex  : ${m.hex}`);
			out.push(`  起点色号  : ${result.startLine}`);
			out.push(
				`  终点色号  : ${result.endLine}  （回到 10° 一侧，不停在 370）`
			);
		} else {
			out.push(`  oklch: ${result.oklchLine}`);
			out.push(`  hex  : ${result.hex}`);
			if (result.opacity !== 1) {
				out.push(`  alpha: ${result.opacity}`);
			}
		}
		out.push('');
	});
	return out.join('\n');
}

/*
	供页面/校验脚本读取的可序列化结果（不含颜色对象上的方法）。
*/
export function publicResults(results) {
	return results.map(result =>
		result.kind === 'gradient'
			? {
					id: result.id,
					name: result.name,
					kind: result.kind,
					midpointOklch: result.midpoint.oklchLine,
					midpointHex: result.midpoint.hex,
					startOklch: result.startLine,
					endOklch: result.endLine
				}
			: {
					id: result.id,
					name: result.name,
					kind: result.kind,
					oklch: result.oklchLine,
					hex: result.hex,
					hex8: result.hex8,
					alpha: result.opacity
				}
	);
}
