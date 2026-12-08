/*
	Compatibility entry point for the color-mix() engine:
	`import { parseColorMixExpression } from '../src/color-mix.js'`.
	The same parser is registered with culori's parser registry, so the
	usual `parse('color-mix(...)')` entry works from `../src/index.js`.
*/
export {
	parseColorMixExpression,
	default as parseColorMix
} from './color-mix/index.js';
