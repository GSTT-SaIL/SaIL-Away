// Public tools (docs/ARCHITECTURE.md "Public tools"). "courses": the staff
// course list at /public/courses/#<token>, data from
// /api/public/courses/upcoming with the token in X-Link. The dev seed's link
// (1735000036) has a known token.
const { test, expect } = require("@playwright/test");
const { PB } = require("./helpers");

const DEV_LINK = "DevCoursesLink00000000000000000000000000";
const URL = `${PB}/api/public/courses/upcoming`;

test("courses: the route only answers a valid link, and sends only the card fields", async ({ request }) => {
  expect((await request.get(URL)).status()).toBe(404);
  expect((await request.get(URL, { headers: { "X-Link": "x".repeat(40) } })).status()).toBe(404);
  const res = await request.get(URL, { headers: { "X-Link": DEV_LINK } });
  // 200 with Eventbrite reachable; 502/503 without - never "not valid".
  expect(res.status()).not.toBe(404);
  if (res.ok()) {
    const d = await res.json();
    for (const c of d.courses) expect(Object.keys(c).sort()).toEqual(
      ["end", "image", "name", "online", "price_max", "price_min", "sold_out", "start", "summary", "url", "venue"]);
  }
});

test("courses: the page says so when the link is wrong", async ({ page }) => {
  const res = await page.goto("/public/courses/#" + "y".repeat(40));
  expect(res.status()).toBe(200);
  await expect(page.locator("#out")).toContainText("isn't valid");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
});

// The printable flyer (public/courses/flyer.html#<token>): the same list,
// the next six with places, one code that opens the course list itself.
test("courses: the flyer says so when the link is wrong, and can't be downloaded", async ({ page }) => {
  await page.goto("public/courses/flyer.html#" + "y".repeat(40));
  await expect(page.locator("#status")).toContainText("isn't valid");
  await expect(page.locator("#download-image-btn")).toBeDisabled();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
});

test("courses: the flyer's code opens the staff course list with the same link", async ({ page }) => {
  await page.goto("public/courses/flyer.html#" + "z".repeat(40));
  const target = await page.evaluate(() => BOOK_URL);
  expect(target).toMatch(/\/public\/courses\/#z{40}$/);
  await expect(page.locator("#programme-qr svg")).toHaveCount(1);
});

// The public course list (public/upcoming/): no link, public tickets only,
// never the staff code.
const OPEN = `${process.env.SUPABASE_URL}/functions/v1/api/public/courses/open`;
test("courses: the public list needs no link and never carries the staff code", async ({ request }) => {
  const res = await request.get(OPEN, { headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY } });
  expect([200, 502, 503]).toContain(res.status());
  if (!res.ok()) return;
  const d = await res.json();
  for (const c of d.courses) {
    expect(c.url).not.toMatch(/discount=/);
    expect(c.tickets.length).toBeGreaterThan(0);
  }
});

test("courses: the public page lists courses with plain Eventbrite links", async ({ page }) => {
  await page.goto("public/upcoming/");
  await expect(page.locator("#count")).toHaveText(/\d+ of \d+ course/, { timeout: 30_000 });
  expect(await page.locator("a.book").count()).toBeGreaterThan(0);
  for (const href of await page.locator("a.book").evaluateAll(a => a.map(x => x.href))) expect(href).not.toMatch(/discount=/);
});
