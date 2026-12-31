import { joinEvent, server } from './rsvp.mjs';
import { createEvent } from './social.mjs';
import { expect, test } from './hooks.mjs';
import { isolated, newUser } from './support.mjs';

// Names that could scramble the words around them (#270). Only a browser orders text, so here.

/** A Hebrew name, and how its letters lie on screen. */
const HEBREW = '\u05E2\u05D3\u05D4';
const HEBREW_SHOWN = '\u05D4\u05D3\u05E2';
/** A name with a closer that would end the isolate around it, then "write backwards". */
const hostile = (name) => `${name}\u2069\u202E`;

const named = (name) => ({ user: { ...newUser('rtl'), global_name: name } });

/** An element's characters in the order they are on screen, left to right. It must be one line. */
const onScreen = (locator) =>
  locator.evaluate((el) => {
    const boxes = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.length; i += 1) {
        if (/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(node.data[i])) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        boxes.push([range.getBoundingClientRect().x, node.data[i]]);
      }
    }
    return boxes
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => c)
      .join('');
  });

/** The host line of the card for `title`. */
const hostLine = (page, title) =>
  page
    .getByRole('link', { name: new RegExp(`^${title}`) })
    .locator('span', { hasText: 'Hosted by' });

test('87. a right-to-left name stays before the "·" and the number that follow it', async ({
  join,
}) => {
  const con = server('5 Con');
  const host = await join('host', [con], { discoverable: [con.name], ...named(HEBREW) });
  const guest = await join('guest', [con], { discoverable: [con.name] });
  const title = `${HEBREW} 7`;
  await createEvent(host, { title, audience: { guilds: [con.name] } });

  await guest.page.goto('/');
  await expect
    .poll(() => onScreen(hostLine(guest.page, title)))
    .toBe(`Hosted by ${HEBREW_SHOWN} \u00B7 5 Con`);
});

test('88. a name with hidden characters stays in its place, on a card and in a confirmation', async ({
  join,
}) => {
  const con = server('5 Con');
  const host = await join('host', [con], { discoverable: [con.name], ...named(hostile('Ada')) });
  const guest = await join('guest', [con], { discoverable: [con.name], ...named(hostile('Bo')) });
  const id = await createEvent(host, { title: 'In order', audience: { guilds: [con.name] } });

  await guest.page.goto('/');
  await expect
    .poll(() => onScreen(hostLine(guest.page, 'In order')))
    .toBe('Hosted by Ada \u00B7 5 Con');

  await joinEvent(guest, id, 'Joined');
  await host.page.reload();
  await host.page.getByRole('button', { name: `Remove ${isolated('Bo\u202E')}` }).click();
  const heading = host.page.getByRole('alertdialog').getByRole('heading');
  await expect.poll(() => onScreen(heading)).toBe('Remove Bo?');
});

test('89. a name too long for its line is cut off at its end, whichever way it reads', async ({
  join,
}) => {
  // The first letter, then enough of a wide one to overflow, then the last: 32, Discord's most.
  const long = (first, filler, last) => `${first}${filler.repeat(30)}${last}`;
  for (const name of [long('\u05D0', '\u05DE', '\u05EA'), long('A', 'm', 'z')]) {
    const me = await join('long', [], named(name));
    await me.page.setViewportSize({ width: 375, height: 700 });
    await me.page.goto('/you');
    const heading = me.page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText(name);
    /** Whether the first and the last letter are inside the heading's box. */
    const inside = await heading.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const text = el.firstChild;
      return [0, text.length - 1].map((i) => {
        const range = document.createRange();
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        const letter = range.getBoundingClientRect();
        return letter.left >= box.left - 1 && letter.right <= box.right + 1;
      });
    });
    expect(inside).toEqual([true, false]);
  }
});
