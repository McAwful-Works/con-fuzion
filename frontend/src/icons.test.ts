// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { manifest } from '../vite.config';
import html from '../index.html?raw';
import svg from '../public/favicon.svg?raw';

/** The rendered PNGs as data URLs, by file name. */
const pngs = import.meta.glob<string>('../public/*.png', {
  query: '?inline',
  import: 'default',
  eager: true,
});

/** A PNG's width and height, from its header, as the manifest writes sizes. */
function pngSize(name: string) {
  const data = pngs[`../public/${name}`]?.split(',')[1] ?? '';
  const header = Uint8Array.from(atob(data.slice(0, 32)), (byte) => byte.charCodeAt(0));
  const view = new DataView(header.buffer);
  return `${view.getUint32(16)}x${view.getUint32(20)}`;
}

describe('app icons', () => {
  it('lists the install icons in the manifest with their sizes and purposes', () => {
    expect(manifest.icons?.map(({ src, sizes, purpose }) => [src, sizes, purpose])).toEqual([
      ['/icon-192.png', '192x192', undefined],
      ['/icon-512.png', '512x512', undefined],
      ['/icon-maskable-512.png', '512x512', 'maskable'],
      ['/apple-touch-icon.png', '180x180', undefined],
    ]);
  });

  it('ships each manifest icon at the size it declares', () => {
    for (const icon of manifest.icons ?? []) {
      expect(pngSize(icon.src.slice(1)), icon.src).toBe(icon.sizes);
    }
    expect(pngSize('favicon-32.png')).toBe('32x32');
  });

  it('links the favicons and the touch icon from index.html', () => {
    expect(html).toContain(
      '<link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32" />',
    );
    expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    expect(svg).toMatch(/^<svg xmlns=/);
  });
});
