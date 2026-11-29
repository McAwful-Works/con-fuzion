// Renders the placeholder app icons (#168, D-019): "CF" in the app's heading font, ink on the theme's coral. The
// hired artist's icons replace them under the same file names.
//
//   npm run icons
//
// It uses only what the repository already has: Playwright and its Chromium from e2e/ (run `npm ci` and
// `npx playwright install chromium` there once) and the font package the app ships. The same inputs give the
// same bytes: the theme colors in src/index.css, the font file, this script and the Chromium e2e/ locks.
//
// The letters are written into the SVG as outlines, because a favicon can't load the app's font. Chromium is the
// font reader: its PDF output draws each glyph of a variable font as plain path operators.

/* global document */

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';

const frontend = new URL('../', import.meta.url);
const { chromium } = createRequire(new URL('../e2e/package.json', frontend))('@playwright/test');

const TEXT = 'CF';
const FONT =
  '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-opsz-normal.woff2';
const SIZE = 512;
/** How much of the icon's width the letters take. */
const WIDTH = 0.72;
/** Smaller, so the letters stay inside a maskable icon's safe zone: a circle 80% of its width. */
const MASKABLE_WIDTH = 0.6;

/** A color of the light theme: the `@theme` block of src/index.css is the only copy. */
function themeColor(name) {
  const css = readFileSync(new URL('src/index.css', frontend), 'utf8');
  const theme = /@theme\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  const color = new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6});`, 'i').exec(theme)?.[1];
  if (!color) throw new Error(`src/index.css: no hex value for --color-${name} in @theme.`);
  return color;
}

/**
 * One letter's outline at weight 800 and the display optical size, in 1000ths of an em with y downwards: its
 * advance width, the box around its ink and its SVG path data.
 */
async function glyph(page, fontData, letter) {
  await page.setContent(`<style>
    @font-face { font-family: Icon; font-weight: 200 800; src: url(data:font/woff2;base64,${fontData}); }
    span { font: 800 96px Icon; font-variation-settings: 'opsz' 96; }
  </style><span>${letter}</span>`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const pdf = await page.pdf();
  const text = pdf.toString('latin1');

  // The PDF's font holds two glyphs: the "missing" box (g0) and the letter.
  const procs = /\/CharProcs\s*<<([^>]*)>>/.exec(text)?.[1] ?? '';
  const id = /\/g(?!0\s)\w+\s+(\d+) 0 R/.exec(procs)?.[1];
  const object = new RegExp(`\\n${id} 0 obj\\s*<<[^>]*/Length (\\d+)>>\\s*stream\\r?\\n`).exec(
    text,
  );
  if (!object) throw new Error(`No outline for "${letter}" in Chromium's PDF output.`);
  const start = object.index + object[0].length;
  const stream = inflateSync(pdf.subarray(start, start + Number(object[1]))).toString('latin1');

  const parts = /^\s*(\S+) 0 (\S+) (\S+) (\S+) (\S+) d1\s([\s\S]*?)\sf\s*$/.exec(stream);
  if (!parts) throw new Error(`Unexpected glyph drawing for "${letter}".`);
  const [advance, left, top, right, bottom] = parts.slice(1, 6).map(Number);

  // PDF writes the numbers before the operator, SVG after the command.
  const commands = { m: 'M', l: 'L', c: 'C', h: 'Z' };
  let numbers = [];
  let path = '';
  for (const token of parts[6].trim().split(/\s+/)) {
    if (token in commands) {
      path += commands[token] + numbers.join(' ');
      numbers = [];
    } else if (Number.isFinite(Number(token))) {
      numbers.push(Math.round(Number(token) * 100) / 100);
    } else {
      throw new Error(`Unexpected PDF operator "${token}" in "${letter}".`);
    }
  }
  return { advance, left, top, right, bottom, path };
}

/** The icon: a solid square with the letters centered on it, `width` of its width. */
function icon(glyphs, width) {
  let x = 0;
  const placed = glyphs.map((g) => {
    const at = { ...g, x };
    x += g.advance;
    return at;
  });
  const left = Math.min(...placed.map((g) => g.x + g.left));
  const right = Math.max(...placed.map((g) => g.x + g.right));
  const top = Math.min(...placed.map((g) => g.top));
  const bottom = Math.max(...placed.map((g) => g.bottom));

  const scale = (SIZE * width) / (right - left);
  const round = (n) => Math.round(n * 10000) / 10000;
  const dx = round(SIZE / 2 - (scale * (left + right)) / 2);
  const dy = round(SIZE / 2 - (scale * (top + bottom)) / 2);
  const paths = placed.map(
    (g) => `    <path${g.x ? ` transform="translate(${g.x} 0)"` : ''} d="${g.path}"/>`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}">
  <!-- Rendered by scripts/make-icons.mjs. Don't edit it: run "npm run icons". -->
  <rect width="${SIZE}" height="${SIZE}" fill="${themeColor('accent')}"/>
  <g fill="${themeColor('accent-ink')}" transform="translate(${dx} ${dy}) scale(${round(scale)})">
${paths.join('\n')}
  </g>
</svg>
`;
}

function write(name, data) {
  writeFileSync(new URL(`public/${name}`, frontend), data);
  console.log(`public/${name}`);
}

const fontData = readFileSync(new URL(`node_modules/${FONT}`, frontend)).toString('base64');
// A fixed color profile, so the screen's own can't change the pixels.
const browser = await chromium.launch({ args: ['--force-color-profile=srgb'] });
try {
  const page = await browser.newPage();
  const glyphs = [];
  for (const letter of TEXT) glyphs.push(await glyph(page, fontData, letter));

  const standard = icon(glyphs, WIDTH);
  const maskable = icon(glyphs, MASKABLE_WIDTH);
  write('favicon.svg', standard);

  const pngs = [
    ['favicon-32.png', 32, standard],
    ['apple-touch-icon.png', 180, standard],
    ['icon-192.png', 192, standard],
    ['icon-512.png', 512, standard],
    ['icon-maskable-512.png', 512, maskable],
  ];
  for (const [name, size, svg] of pngs) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<style>body { margin: 0 } svg { display: block; width: ${size}px; height: ${size}px }</style>${svg}`,
    );
    write(name, await page.screenshot());
  }
} finally {
  await browser.close();
}
