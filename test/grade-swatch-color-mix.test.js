import test from 'node:test';
import assert from 'node:assert';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, formatCss, formatHex } from '../src/index.js';
import { parseColorMixExpression } from '../src/color-mix/parseColorMix.js';
import {
	evaluateCard,
	evaluateGradient,
	renderStylesheet,
	summarizeSheet,
	buildColorMixExpression
} from '../grade-swatch/grade-swatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sheet = JSON.parse(
	await readFile(path.join(here, '..', 'grade-swatch', 'sheet.json'), 'utf8')
);
const cardById = id => sheet.cards.find(card => card.id === id);

test('grade-swatch 卡片1：color-mix(in oklch, red 40%, blue) = #a300d9', () => {
	const input = 'color-mix(in oklch, red 40%, blue)';
	const color = parse(input);
	assert.deepEqual(color, {
		mode: 'oklch',
		l: 0.5223903764732266,
		c: 0.2910019547028352,
		h: -45.87523431832693
	});
	assert.equal(
		formatCss(color),
		'oklch(0.5223903764732266 0.2910019547028352 -45.87523431832693)'
	);
	assert.equal(formatHex(color), '#a300d9');
	// 专用解析入口与注册进 parse 的行为一致。
	assert.deepEqual(parseColorMixExpression(input), color);
});

test('grade-swatch 卡片2：#e23d28 25% + #1d4e89 75% in oklch = #5a49a0', () => {
	const input = 'color-mix(in oklch, #e23d28 25%, #1d4e89 75%)';
	const color = parse(input);
	assert.deepEqual(color, {
		mode: 'oklch',
		l: 0.46887161620146167,
		c: 0.13462244590259953,
		h: -70.96687250834637
	});
	assert.equal(
		formatCss(color),
		'oklch(0.46887161620146167 0.13462244590259953 -70.96687250834637)'
	);
	assert.equal(formatHex(color), '#5a49a0');
});

test('grade-swatch 卡片3：夜景渐变中点 350→10 短弧落在 360(=0) = #d2849c', () => {
	const input =
		'color-mix(in oklch, oklch(0.7 0.1 350) 50%, oklch(0.7 0.1 10) 50%)';
	const color = parse(input);
	assert.deepEqual(color, { mode: 'oklch', l: 0.7, c: 0.1, h: 360 });
	assert.equal(formatCss(color), 'oklch(0.7 0.1 360)');
	assert.equal(formatHex(color), '#d2849c');

	// 默认（省略 hue 方法）就是 shorter；显式 shorter 同结果。
	assert.equal(
		formatCss(
			parse(
				'color-mix(in oklch shorter hue, oklch(0.7 0.1 350) 50%, oklch(0.7 0.1 10) 50%)'
			)
		),
		'oklch(0.7 0.1 360)'
	);

	// 错误的长弧/直接数值插值会绕到 180，必须与我们的默认路径区分开。
	const longWay = parse(
		'color-mix(in oklch decreasing hue, oklch(0.7 0.1 350) 50%, oklch(0.7 0.1 10) 50%)'
	);
	assert.equal(longWay.h, 180);
});

test('grade-swatch 渐变端点色号回到 10° 一侧，不停在解包后的 370', () => {
	const gradient = evaluateGradient(cardById('night-gradient'), 32);
	assert.equal(gradient.midpoint.oklchLine, 'oklch(0.7 0.1 360)');
	assert.equal(gradient.midpoint.hex, '#d2849c');
	assert.equal(gradient.startLine, 'oklch(0.7 0.1 350)');
	assert.equal(gradient.endLine, 'oklch(0.7 0.1 10)');
	// 采样末端的插值对象可能带解包 hue=370，但转十六进制与 h=10 同色，
	// 而导出的终点色号使用原始停点 10。
	const lastSample = gradient.samples[gradient.samples.length - 1];
	assert.equal(lastSample.hex, formatHex(parse('oklch(0.7 0.1 10)')));
});

test('grade-swatch 比例归一：省略比例取剩余，等价写法同色', () => {
	const a = parse('color-mix(in oklch, red 40%, blue)');
	const b = parse('color-mix(in oklch, red 40%, blue 60%)');
	const c = parse('color-mix(in oklch, red, blue 60%)');
	assert.deepEqual(b, a);
	assert.deepEqual(c, a);

	// 两个比例都写但合计不足 100：按相对权重 50/50 混合，leftover 缩放 alpha。
	const leftover = parse('color-mix(in srgb, red 30%, blue 30%)');
	assert.deepEqual(leftover, {
		mode: 'rgb',
		r: 0.5,
		g: 0,
		b: 0.5,
		alpha: 0.6
	});
	assert.equal(formatCss(leftover), 'color(srgb 0.5 0 0.5 / 0.6)');

	// 合计超过 100 时按比例缩放且不产生 alpha 折减。
	const over = parse('color-mix(in oklch, red 80%, blue 80%)');
	const half = parse('color-mix(in oklch, red 50%, blue 50%)');
	assert.deepEqual(over, half);
	assert.equal(over.alpha, undefined);
});

test('grade-swatch 不透明度：混合保留 alpha，卡片单独 opacity 也能留住', () => {
	const alphaMix = parse(
		'color-mix(in oklch, oklch(0.7 0.1 350 / 0.5) 50%, oklch(0.7 0.1 10) 50%)'
	);
	assert.equal(alphaMix.alpha, 0.75);
	assert.match(formatCss(alphaMix), /\/ 0\.75\)$/);

	const card = cardById('title-main');
	const withOpacity = evaluateCard({ ...card, opacity: 0.8 });
	assert.equal(withOpacity.color.alpha, 0.8);
	assert.equal(withOpacity.hex8, `${withOpacity.hex}cc`);
	assert.match(withOpacity.oklchLine, /\/ 0\.8\)$/);

	// 三张上屏卡片本身不透明，色号必须是题目给的无 alpha 行与 6 位 hex。
	for (const id of ['title-main', 'guest-nameplate']) {
		const result = evaluateCard(cardById(id));
		assert.equal(result.opacity, 1);
		assert.doesNotMatch(result.oklchLine, /\//);
		assert.equal(result.hex.length, 7);
	}
	const gradientResult = summarizeSheet(sheet)[2];
	assert.equal(gradientResult.midpoint.hex, '#d2849c');
});

test('grade-swatch 旧写法不变：#ff0000 仍是 color(srgb 1 0 0)', () => {
	const red = parse('#ff0000');
	assert.deepEqual(red, { mode: 'rgb', r: 1, g: 0, b: 0 });
	assert.equal(formatCss(red), 'color(srgb 1 0 0)');
	assert.equal(formatHex(red), '#ff0000');
});

test('grade-swatch 旧写法不变：color(display-p3 1 0 0) 原样读出', () => {
	const p3 = parse('color(display-p3 1 0 0)');
	assert.deepEqual(p3, { mode: 'p3', r: 1, g: 0, b: 0 });
	assert.equal(formatCss(p3), 'color(display-p3 1 0 0)');
	assert.equal(formatHex(p3), '#ff0000');
});

test('grade-swatch 非法 color-mix 返回 undefined 而不是抛错', () => {
	const invalid = [
		'color-mix(in oklch, notacolor 40%, blue)',
		'color-mix(in bogus-space, red 40%, blue)',
		'color-mix(in oklch, red 120%, blue)',
		'color-mix(in oklch, red -10%, blue)',
		'color-mix(in oklch, red)',
		'color-mix(in oklch, red 40%, blue',
		'color-mix(red 40%)'
	];
	for (const input of invalid) {
		assert.equal(parse(input), undefined, input);
		assert.equal(parseColorMixExpression(input), undefined, input);
	}
	// 非 color-mix 字符串不受影响。
	assert.equal(parse('not a color'), undefined);
});

test('grade-swatch 调色单与样式表写回：比例生成的行与单子一致', () => {
	assert.equal(
		buildColorMixExpression(cardById('title-main')),
		'color-mix(in oklch, red 40%, blue)'
	);
	assert.equal(
		buildColorMixExpression(cardById('guest-nameplate')),
		'color-mix(in oklch, #e23d28 25%, #1d4e89 75%)'
	);
	const css = renderStylesheet(sheet);
	assert.match(
		css,
		/--grade-title-main: color-mix\(in oklch, red 40%, blue\);/
	);
	assert.match(
		css,
		/--grade-guest-nameplate: color-mix\(in oklch, #e23d28 25%, #1d4e89 75%\);/
	);
	assert.match(
		css,
		/--grade-night-gradient: linear-gradient\(in oklch shorter hue/
	);

	// 比例一改，生成的样式表行必须跟着变。
	const changed = {
		...cardById('title-main'),
		items: [
			{ color: 'red', percentage: 70 },
			{ color: 'blue', percentage: 30 }
		],
		expression: undefined
	};
	const expression = buildColorMixExpression(changed);
	assert.equal(expression, 'color-mix(in oklch, red 70%, blue 30%)');
	const changedCss = renderStylesheet({ cards: [changed] });
	assert.match(changedCss, /red 70%, blue 30%/);
	const changedColor = evaluateCard({ ...changed, expression }).color;
	assert.notEqual(formatHex(changedColor), '#a300d9');
});

test('grade-swatch 调色单三张卡片全部通过 expected 对账', () => {
	const results = summarizeSheet(sheet);
	assert.equal(results.length, 3);
	sheet.cards.forEach((card, i) => {
		const result = results[i];
		const oklch =
			result.kind === 'gradient'
				? result.midpoint.oklchLine
				: result.oklchLine;
		const hex =
			result.kind === 'gradient' ? result.midpoint.hex : result.hex;
		assert.equal(oklch, card.expected.oklch, `${card.id} oklch`);
		assert.equal(hex, card.expected.hex, `${card.id} hex`);
	});
});
