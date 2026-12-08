import parse from '../parse.js';
import { getMode } from '../modes.js';
import { interpolate } from '../interpolate/interpolate.js';
import {
	fixupHueLonger,
	fixupHueIncreasing,
	fixupHueDecreasing
} from '../fixup/hue.js';
// Ensure every color mode/parser is registered even when this engine is
// imported directly (e.g. `src/color-mix.js`) without `src/index.js`.
import '../bootstrap/all.js';

/*
	color-mix()
	===========

	Parses and evaluates the CSS `color-mix()` function:

		color-mix( <color-interpolation-method> , <color> <percentage>? , <color> <percentage>? )

	The percentage normalization follows CSS Values 5 §6.1
	("Normalizing Mix Percentages") with forced normalization, and the
	two-color interpolation uses culori's `interpolate()` in the requested
	color space. Cylindrical spaces default to the shorter hue arc, which
	is also the CSS Color 4 default for color-mix().

	The module is registered as a parser with `useParser()` from
	`src/index.js` (and `src/bootstrap/css.js`), so `parse('color-mix(...)')`
	returns the evaluated color just like any other color syntax.
*/

const SPACE_TO_MODE = {
	srgb: 'rgb',
	'srgb-linear': 'lrgb',
	'display-p3': 'p3',
	'a98-rgb': 'a98',
	'prophoto-rgb': 'prophoto',
	rec2020: 'rec2020',
	'xyz-d50': 'xyz50',
	'xyz-d65': 'xyz65',
	xyz: 'xyz65',
	lab: 'lab',
	lch: 'lch',
	oklab: 'oklab',
	oklch: 'oklch',
	hsl: 'hsl',
	hwb: 'hwb'
};

const HUE_OVERRIDES = {
	// 'shorter' (the default) uses the mode definition's own fixup, which
	// for oklch/lch is fixupHueShorter.
	longer: { h: { fixup: fixupHueLonger } },
	increasing: { h: { fixup: fixupHueIncreasing } },
	decreasing: { h: { fixup: fixupHueDecreasing } }
};

const clamp01 = value => Math.max(0, Math.min(1, value));

/*
	Find the index of the `)` matching the `(` at `open`.
*/
function matchingParen(str, open) {
	let depth = 0;
	for (let i = open; i < str.length; i++) {
		if (str[i] === '(') {
			depth++;
		} else if (str[i] === ')') {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}
	return -1;
}

/*
	Split `str` on top-level commas (commas nested inside parentheses are
	ignored, e.g. the legacy `rgb(255, 0, 0)` syntax).
*/
function splitTopLevelCommas(str) {
	const parts = [];
	let depth = 0;
	let current = '';
	for (let i = 0; i < str.length; i++) {
		const ch = str[i];
		if (ch === '(') {
			depth++;
		} else if (ch === ')') {
			depth--;
		}
		if (ch === ',' && depth === 0) {
			parts.push(current.trim());
			current = '';
			continue;
		}
		current += ch;
	}
	if (current.trim() !== '') {
		parts.push(current.trim());
	}
	return parts;
}

/*
	Parse the `<color-interpolation-method>` prefix, e.g.
	`in oklch`, `in oklch shorter hue`, `in display-p3`, `oklch`.
*/
function parseInterpolationMethod(text) {
	let t = text
		.trim()
		.replace(/^in\s+/i, '')
		.trim();
	if (!t) {
		return undefined;
	}
	const tokens = t.split(/\s+/).map(token => token.toLowerCase());
	if (tokens[tokens.length - 1] === 'hue') {
		tokens.pop();
	}
	let hueInterpolation = 'shorter';
	if (
		tokens.length >= 2 &&
		['shorter', 'longer', 'increasing', 'decreasing'].includes(
			tokens[tokens.length - 1]
		)
	) {
		hueInterpolation = tokens.pop();
	}
	const space = tokens.join(' ');
	const mode = SPACE_TO_MODE[space];
	if (!mode || !getMode(mode)) {
		return undefined;
	}
	return { mode, hueInterpolation };
}

/*
	If the mix item ends with a top-level percentage (the mix weight),
	return its numeric value (in 0–100 units) and the remaining color
	text. Returns `null` when there is no trailing weight.
*/
function extractTrailingWeight(text) {
	const match =
		/^(?<rest>.*?)(?<num>[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)%\s*$/s.exec(
			text
		);
	if (!match) {
		return null;
	}
	const { rest, num } = match.groups;
	// The weight token must be separated from the color by whitespace,
	// or immediately follow a closing parenthesis (e.g. `color(...)25%`).
	const boundary = rest.length === 0 ? '' : rest[rest.length - 1];
	if (boundary !== '' && !/\s/.test(boundary) && boundary !== ')') {
		return null;
	}
	const value = Number(num);
	if (!Number.isFinite(value)) {
		return null;
	}
	return { value, colorText: rest.trim() };
}

/*
	Parse one `<color> <percentage>?` mix item.
*/
function parseMixItem(text) {
	const raw = text.trim();
	if (!raw) {
		return undefined;
	}
	let colorText = raw;
	let percentage = null;
	const weight = extractTrailingWeight(raw);
	if (weight) {
		percentage = weight.value;
		if (percentage < 0 || percentage > 100) {
			return undefined;
		}
		colorText = weight.colorText;
	}
	const color = parse(colorText);
	if (!color) {
		return undefined;
	}
	return { color, percentage };
}

/*
	Normalize mix percentages with forced normalization, per
	CSS Values 5 §6.1. Returns the normalized items (percentages in
	0–100 units) and `leftover` as a fraction in [0, 1] that is applied
	to the alpha channel of the result.
*/
function normalizeMixPercentages(items) {
	const specified = items
		.map(item => item.percentage)
		.filter(percentage => percentage !== null && percentage !== undefined);
	let specifiedSum = specified.reduce(
		(sum, percentage) => sum + percentage,
		0
	);
	if (specified.length === 0) {
		specifiedSum = 0;
	}
	// The specified sum is clamped to 100% when filling omitted weights.
	specifiedSum = Math.min(100, specifiedSum);

	const omittedCount = items.filter(
		item => item.percentage === null || item.percentage === undefined
	).length;

	const normalized = items.map(item => {
		if (item.percentage === null || item.percentage === undefined) {
			return {
				...item,
				percentage:
					omittedCount > 0 ? (100 - specifiedSum) / omittedCount : 0
			};
		}
		return { ...item, percentage: item.percentage };
	});

	// The leftover is derived from the filled sum BEFORE forced scaling,
	// e.g. `red 30%, blue 30%` fills to 60: the weights scale to 50/50
	// while the 40% leftover scales the result alpha by 0.6.
	const totalBeforeScale = normalized.reduce(
		(sum, item) => sum + item.percentage,
		0
	);
	const leftover =
		totalBeforeScale < 100 ? (100 - totalBeforeScale) / 100 : 0;

	if (totalBeforeScale > 100 || totalBeforeScale > 0) {
		// Forced normalization: scale every weight so they sum to 100.
		const scale = 100 / totalBeforeScale;
		normalized.forEach(item => {
			item.percentage *= scale;
		});
	}

	return { items: normalized, leftover };
}

/*
	Evaluate the normalized mix items in `mode`, folding them in list order
	with the stack algorithm from CSS Color 5 §3.3. For two items this is
	exactly `interpolate([a, b], mode, hueOverride)(p_b / (p_a + p_b))`,
	which is the same interpolation the browser performs for color-mix().
*/
function evaluateItems(method, rawItems) {
	const { mode, hueInterpolation } = method;
	const { items, leftover } = normalizeMixPercentages(rawItems);

	const overrides = HUE_OVERRIDES[hueInterpolation] || undefined;

	let current = items[0].color;
	let currentPercentage = items[0].percentage;

	for (let i = 1; i < items.length; i++) {
		const next = items[i];
		const combined = currentPercentage + next.percentage;
		const progress = combined > 0 ? next.percentage / combined : 0.5;
		const interpolator = interpolate(
			[current, next.color],
			mode,
			overrides
		);
		current = interpolator(progress);
		currentPercentage = combined;
	}

	// The unassigned "leftover" percentage mixes in the notation's
	// "none" value; for color-mix it scales the result alpha.
	const alphaMultiplier = 1 - leftover;
	if (alphaMultiplier !== 1) {
		const alpha = current.alpha === undefined ? 1 : current.alpha;
		current = { ...current, alpha: clamp01(alpha * alphaMultiplier) };
	}

	return current;
}

/*
	Parse and evaluate a `color-mix(...)` string. Returns the resulting
	color object in the interpolation space, or `undefined` when the
	syntax is not a valid color-mix() value.
*/
export function parseColorMixExpression(input) {
	if (typeof input !== 'string') {
		return undefined;
	}
	const str = input.trim();
	const head = /^color-mix\s*\(/i.exec(str);
	if (!head) {
		return undefined;
	}
	const open = head[0].length - 1;
	const close = matchingParen(str, open);
	if (close < 0 || str.slice(close + 1).trim() !== '') {
		return undefined;
	}

	const parts = splitTopLevelCommas(str.slice(open + 1, close));
	if (parts.length < 2) {
		return undefined;
	}

	let method;
	let itemParts;
	const firstAsMethod = parseInterpolationMethod(parts[0]);
	if (firstAsMethod) {
		method = firstAsMethod;
		itemParts = parts.slice(1);
	} else {
		// The newest spec draft makes the interpolation method optional,
		// defaulting to Oklab: `color-mix(red 40%, blue)`.
		const firstItem = parseMixItem(parts[0]);
		if (!firstItem) {
			return undefined;
		}
		method = { mode: 'oklab', hueInterpolation: 'shorter' };
		itemParts = parts;
	}

	// The color-mix() grammar takes exactly two mix items.
	if (itemParts.length !== 2) {
		return undefined;
	}

	const items = itemParts.map(parseMixItem);
	if (items.some(item => item === undefined)) {
		return undefined;
	}

	return evaluateItems(method, items);
}

/*
	Parser entry point for the `parsers` registry. Like every culori
	parser it receives `(color, parsedTokens)` and returns `undefined`
	for strings it does not handle.
*/
const parseColorMix = color => parseColorMixExpression(color);

export default parseColorMix;
