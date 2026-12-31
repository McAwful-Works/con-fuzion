import { expect, test } from "./hooks.mjs";
import { crowd } from "./rsvp.mjs";
import { createEvent, openFeed } from "./social.mjs";
import { isolated } from './support.mjs';

// Page titles and where the focus goes after a page change (#266), which unit tests can't see in full: jsdom has no
// idea whether a focus ring shows, or what the browser has scrolled into view.
test.describe.configure({ timeout: 90_000 });

const heading = (page, name) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const sidebar = (page) => page.getByRole("navigation", { name: "Main" });
const ringed = (locator) =>
  locator.evaluate((element) => element.matches(":focus-visible"));

test("73. each page has its own title, and a link moves the focus to its heading without a ring", async ({
  join,
}) => {
  const { con, host } = await crowd(join, 0);
  const title = `Titled ${host.user.id.slice(-6)}`;
  const id = await createEvent(host, {
    title,
    audience: { guilds: [con.name] },
  });
  const { page } = host;
  await page.setViewportSize({ width: 1280, height: 800 });

  await openFeed(host);
  await expect(page).toHaveTitle("Discover · Con-Fuzion");
  // The first load leaves the focus alone.
  expect(
    await page.evaluate(() => document.activeElement === document.body),
  ).toBe(true);

  // A click: the heading has the focus, and a mouse click doesn't draw a ring around it.
  await sidebar(page).getByRole("link", { name: "My plans" }).click();
  await expect(heading(page, "My plans")).toBeFocused();
  await expect(page).toHaveTitle("My plans · Con-Fuzion");
  expect(await ringed(heading(page, "My plans"))).toBe(false);

  // A meetup takes its name once it has loaded.
  await page.locator(`main a[href="/events/${id}"]`).first().click();
  await expect(heading(page, title)).toBeFocused();
  await expect(page).toHaveTitle(`${isolated(title)} · Con-Fuzion`);

  // Back, and Forward.
  await page.goBack();
  await expect(heading(page, "My plans")).toBeFocused();
  await expect(page).toHaveTitle("My plans · Con-Fuzion");
  await page.goForward();
  await expect(heading(page, title)).toBeFocused();

  // A page that isn't there says so.
  await page.goto("/nowhere");
  await expect(page).toHaveTitle("Page not found · Con-Fuzion");
  await expect(
    page.getByRole("heading", { level: 1, name: "Page not found" }),
  ).toBeVisible();

  // A change of the query only (a tab) keeps the focus on the tab.
  await page.goto("/plans");
  await expect(heading(page, "My plans")).toBeVisible();
  const tab = page.getByRole("button", { name: /^Hosting/ });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  await expect(tab).toBeFocused();
});

test("74. on desktop a meetup with errors moves the focus to the first one, in view", async ({
  join,
}) => {
  const { host } = await crowd(join, 0);
  const { page } = host;
  // Short, so that the first field with an error is out of view from the button.
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto("/events/new");
  await expect(heading(page, "New meetup")).toBeVisible();

  await page.getByRole("button", { name: "Create meetup" }).click();
  await expect(page.getByLabel("Title")).toBeFocused();
  await expect(page.getByLabel("Title")).toBeInViewport();
  await expect(
    page.getByRole("alert").filter({ hasText: "Give your event a title." }),
  ).toBeInViewport();

  await page.getByLabel("Title").fill("Errors in order");
  await page.getByLabel("Location", { exact: true }).fill("Hall B");
  await page.getByRole("button", { name: "Create meetup" }).click();
  // The start time: its quick times, whose group the message describes.
  await expect(page.getByRole("button", { name: "10:00 AM" })).toBeFocused();
  await expect(
    page.getByRole("alert").filter({ hasText: "Choose when it starts." }),
  ).toBeInViewport();

  await page.getByRole("button", { name: "Other…" }).click();
  await page
    .getByLabel("Starts")
    .fill(new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 16));
  await page.getByRole("button", { name: "Create meetup" }).click();
  // The audience, further down.
  await expect(
    page.getByRole("checkbox", { name: "All my friends" }),
  ).toBeFocused();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Choose at least one audience." }),
  ).toBeInViewport();
});
