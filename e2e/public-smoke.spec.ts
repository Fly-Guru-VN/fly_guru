import { expect, test } from "@playwright/test";

// Дымовые проверки публичного сайта. Язык браузера пришпилен к русскому: с
// появлением семи языков гость с английским браузером уезжает на /en, и тест
// молча проверял бы уже другую версию страницы. Поведение самих языков —
// в e2e/locales.spec.ts.
test.use({ locale: "ru-RU" });

const publicPages = [
  { path: "/", name: "главная" },
  { path: "/training", name: "обучение" },
  { path: "/tandem", name: "тандем" },
  { path: "/club", name: "клуб" },
  { path: "/prices", name: "цены" },
  { path: "/reviews", name: "отзывы" },
  { path: "/contacts", name: "контакты" },
  { path: "/shop", name: "магазин" },
  { path: "/shop/lift5", name: "карточка доски" },
  { path: "/shop/blowfish", name: "карточка аксессуара" },
  { path: "/journal", name: "журнал" },
  { path: "/privacy", name: "политика конфиденциальности" },
  { path: "/terms", name: "правила катания" },
];

for (const pageInfo of publicPages) {
  test(`${pageInfo.name}: страница открывается`, async ({ page }) => {
    const browserErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });
    page.on("pageerror", (error) => browserErrors.push(error.message));

    const response = await page.goto(pageInfo.path, {
      waitUntil: "domcontentloaded",
    });

    expect(response, `Нет HTTP-ответа для ${pageInfo.path}`).not.toBeNull();
    expect(response?.status(), `HTTP ${response?.status()} на ${pageInfo.path}`).toBeLessThan(400);
    await expect(page).toHaveTitle(/FlyGuru/i);
    await expect(page.locator("body")).toBeVisible();
    await expect(page.locator("main")).toBeVisible();
    await page.waitForTimeout(100);
    expect(browserErrors, `Ошибки браузера на ${pageInfo.path}`).toEqual([]);
  });
}

test("клиентский переход сохраняет чистый URL и не ломает hydration", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.locator('a[href="/training"]:visible').first().click();

  await expect(page).toHaveURL(/\/training$/);
  await expect(page).toHaveTitle(/Обучение.*FlyGuru/i);
  await expect(page.locator("main")).toBeVisible();
  await page.waitForTimeout(100);
  expect(browserErrors, "Ошибки браузера при SPA-переходе").toEqual([]);
});

test("публичные страницы получают защитные заголовки", async ({ request }) => {
  const response = await request.get("/training");

  expect(response.status()).toBeLessThan(400);
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response.headers()["referrer-policy"]).toBe(
    "strict-origin-when-cross-origin",
  );
  expect(response.headers()["permissions-policy"]).toContain("microphone=()");
  expect(response.headers()["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
});

test("кабинет администратора закрыт, включая поддельный locale-заголовок", async ({
  request,
}) => {
  for (const headers of [undefined, { "x-next-intl-locale": "ru" }]) {
    const response = await request.get("/admin", {
      headers,
      maxRedirects: 0,
    });

    expect(response.status()).toBe(307);
    expect(response.headers().location).toBe("/login?next=%2Fadmin");
  }
});

test("Telegram Mini App сохраняет узкое разрешение iframe", async ({ request }) => {
  const response = await request.get("/member");

  expect(response.status()).toBeLessThan(400);
  expect(response.headers()["content-security-policy"]).toContain(
    "frame-ancestors 'self' https://web.telegram.org",
  );
  expect(response.headers()["x-frame-options"]).toBeUndefined();
});

test("журнал: несуществующий пост отдаёт 404, а не пустую страницу", async ({ page }) => {
  const response = await page.goto("/journal/takogo-posta-net", {
    waitUntil: "domcontentloaded",
  });
  expect(response?.status()).toBe(404);
});

test("шапка на ПК: «Журнал» в ряду, «Отзывы» и вход — в меню «☰»", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const header = page.locator("header");
  await expect(header.locator('nav a[href="/journal"]:visible')).toHaveCount(1);
  await expect(header.locator('nav a[href="/reviews"]:visible')).toHaveCount(0);
  await header.locator('button[aria-controls="desktop-more-menu"]').click();
  const menu = header.locator("#desktop-more-menu");
  await expect(menu.locator('a[href="/reviews"]')).toBeVisible();
  await expect(menu.locator('a[href="/login"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

// Документы и согласия (10.12.2026). Заявку с согласием тест НЕ шлёт: dev-сервер
// смотрит в боевую базу. Проверяем только отказы, они до базы не доходят.
test("документы: на de открывается английский текст", async ({ page }) => {
  await page.goto("/de/privacy", { waitUntil: "domcontentloaded" });
  await expect(page.locator("article h1")).toHaveText("FlyGuru Privacy Policy");
  await expect(page.locator("article")).toHaveAttribute("lang", "en");
  await expect(page.locator("article")).not.toContainText("[publication date]");
});

test("заявка и магазин без согласия отклоняются сервером", async ({ request }) => {
  const booking = await request.post("/api/bookings", {
    data: { clientName: "e2e", contact: "0901234567" },
  });
  expect(booking.status()).toBe(400);
  expect((await booking.json()).error).toBe("consent_required");
  const shop = await request.post("/api/shop-inquiry", {
    data: { clientName: "e2e", contact: "0901234567" },
  });
  expect(shop.status()).toBe(400);
  expect((await shop.json()).error).toBe("consent_required");
});

test("форма записи без галочек не отправляется", async ({ page }) => {
  let sent = false;
  await page.route("**/api/bookings", (route) => {
    sent = true;
    return route.abort();
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator("main").getByRole("button", { name: "Записаться" }).first().click();
  const form = page.getByRole("dialog").locator("form");
  await form.locator("#clientName").fill("e2e");
  await form.locator("#contact").fill("0901234567");
  await form.locator('button[type="submit"]').click();
  await expect(form.locator('input[type="checkbox"]').first()).toHaveAttribute("aria-invalid", "true");
  expect(sent).toBe(false);
});

test("баннер cookie: выбор запоминается и открывается снова из подвала", async ({ page }) => {
  await page.goto("/contacts", { waitUntil: "networkidle" });
  const banner = page.getByRole("region", { name: "Cookie" });
  await expect(banner).toBeVisible();
  await banner.getByRole("button", { name: "Отказаться" }).click();
  await expect(banner).toHaveCount(0);
  await page.reload({ waitUntil: "networkidle" });
  await expect(banner).toHaveCount(0);
  await page.locator("footer").getByRole("button", { name: "Настройки cookie" }).click();
  await expect(banner).toBeVisible();
});
