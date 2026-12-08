#!/usr/bin/env node
/*
 * grade-swatch-lab · 调色台导出脚本（右边导出走的就是这个脚本）
 *
 * 读取 grade-swatch/sheet.json 这张调色单，用仓库里的 culori
 * color-mix() 求值每张卡片，输出场记要看的两行色号：
 *
 *   oklch(...)  ↔  #hex
 *
 * 同时把当前比例对应的样式表那一行写回 grade-swatch/stylesheet.css。
 *
 * 用法：
 *   node scripts/grade-swatch-export.mjs            导出 + 写回样式表
 *   node scripts/grade-swatch-export.mjs --json     输出机器可读 JSON
 *   node scripts/grade-swatch-export.mjs --check    对照调色单 expected 校验
 *   node scripts/grade-swatch-export.mjs --no-write  只导出，不写样式表
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
	summarizeSheet,
	renderStylesheet,
	formatReport,
	publicResults
} from '../grade-swatch/grade-swatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const sheetPath = path.join(root, 'grade-swatch', 'sheet.json');
const stylesheetPath = path.join(root, 'grade-swatch', 'stylesheet.css');

const args = new Set(process.argv.slice(2));
const asJson = args.has('--json');
const check = args.has('--check');
const writeBack = !args.has('--no-write');

const readSheet = async () => JSON.parse(await readFile(sheetPath, 'utf8'));

function checkResults(sheet, results) {
	const failures = [];
	sheet.cards.forEach((card, i) => {
		const result = results[i];
		const expected = card.expected;
		if (!expected) {
			return;
		}
		const actualOklch =
			result.kind === 'gradient'
				? result.midpoint.oklchLine
				: result.oklchLine;
		const actualHex =
			result.kind === 'gradient' ? result.midpoint.hex : result.hex;
		if (actualOklch !== expected.oklch) {
			failures.push(
				`${card.id}: oklch 不一致\n  expected ${expected.oklch}\n  actual   ${actualOklch}`
			);
		}
		if (actualHex !== expected.hex) {
			failures.push(
				`${card.id}: hex 不一致\n  expected ${expected.hex}\n  actual   ${actualHex}`
			);
		}
	});
	return failures;
}

const main = async () => {
	const sheet = await readSheet();
	const results = summarizeSheet(sheet);

	if (asJson) {
		console.log(
			JSON.stringify(
				{
					sheet: path.relative(root, sheetPath),
					results: publicResults(results)
				},
				null,
				2
			)
		);
	} else {
		console.log(formatReport(sheet, results));
	}

	if (writeBack) {
		const css = renderStylesheet(sheet);
		await writeFile(stylesheetPath, css, 'utf8');
		if (!asJson) {
			console.log(`样式表已写回：${path.relative(root, stylesheetPath)}`);
		}
	}

	if (check) {
		const failures = checkResults(sheet, results);
		if (failures.length) {
			console.error('校验未通过：');
			failures.forEach(failure => console.error('  - ' + failure));
			process.exitCode = 1;
			return;
		}
		if (!asJson) {
			console.log('校验通过：三张卡片的 oklch 行与十六进制全部对得上。');
		}
	}
};

main().catch(error => {
	console.error(error && error.stack ? error.stack : String(error));
	process.exit(1);
});
