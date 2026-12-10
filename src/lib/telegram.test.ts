import assert from "node:assert/strict";
import test from "node:test";
import { sendBookingNotification, sendInstructorsBookingAlert, sendShiftReminder } from "./telegram";

test("напоминание возвращает true только после успешного ответа Telegram", async () => {
  const oldToken = process.env.TELEGRAM_BOT_TOKEN;
  const oldChat = process.env.TELEGRAM_INSTRUCTORS_CHAT_ID;
  const oldFetch = globalThis.fetch;
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_INSTRUCTORS_CHAT_ID = "test-chat";

  let requestUrl = "";
  let requestBody = "";
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    requestBody = String(init?.body ?? "");
    return new Response("", { status: 200 });
  };

  try {
    assert.equal(await sendShiftReminder("open"), true);
    assert.match(requestBody, /Открытие смены/);
    assert.match(requestBody, /test-chat/);
    // Напоминалка уходит своей картинкой, а не текстом с превью сайта.
    assert.match(requestUrl, /sendPhoto$/);
    assert.match(requestBody, /tg\/shift-open\.jpg/);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = oldToken;
    if (oldChat === undefined) delete process.env.TELEGRAM_INSTRUCTORS_CHAT_ID;
    else process.env.TELEGRAM_INSTRUCTORS_CHAT_ID = oldChat;
  }
});

test("ошибка Telegram не выдаётся за успешную отправку", async () => {
  const oldToken = process.env.TELEGRAM_BOT_TOKEN;
  const oldChat = process.env.TELEGRAM_INSTRUCTORS_CHAT_ID;
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_INSTRUCTORS_CHAT_ID = "test-chat";
  globalThis.fetch = async () => new Response("bad chat", { status: 400 });
  console.error = () => undefined;

  try {
    assert.equal(await sendShiftReminder("close"), false);
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
    if (oldToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = oldToken;
    if (oldChat === undefined) delete process.env.TELEGRAM_INSTRUCTORS_CHAT_ID;
    else process.env.TELEGRAM_INSTRUCTORS_CHAT_ID = oldChat;
  }
});

test("длинная заявка уходит текстом, но без чужого превью", async () => {
  const oldToken = process.env.TELEGRAM_BOT_TOKEN;
  const oldChat = process.env.TELEGRAM_CHAT_ID;
  const oldFetch = globalThis.fetch;
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_CHAT_ID = "test-chat";

  let requestUrl = "";
  let requestBody = "";
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    requestBody = String(init?.body ?? "");
    return new Response("", { status: 200 });
  };

  try {
    // Подпись под фото у Telegram — до 1024 символов. Гость с длинным
    // комментарием в этот предел не влезает, а резать текст заявки нельзя:
    // тогда сообщение уходит текстом и без картинки вовсе.
    await sendBookingNotification({
      serviceName: null,
      clientName: "Гость",
      contact: "0900000000",
      comment: "я".repeat(1100),
    });
    assert.match(requestUrl, /sendMessage$/);
    assert.match(requestBody, /"is_disabled":true/);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = oldToken;
    if (oldChat === undefined) delete process.env.TELEGRAM_CHAT_ID;
    else process.env.TELEGRAM_CHAT_ID = oldChat;
  }
});

test("заявка уходит в каждый рабочий чат из списка через запятую", async () => {
  const oldToken = process.env.TELEGRAM_BOT_TOKEN;
  const oldChat = process.env.TELEGRAM_CHAT_ID;
  const oldFetch = globalThis.fetch;
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  // David и СММщик: каждому в личку, пробел после запятой не мешает.
  process.env.TELEGRAM_CHAT_ID = "111, 222";

  const chats: string[] = [];
  globalThis.fetch = async (_input, init) => {
    chats.push(JSON.parse(String(init?.body ?? "{}")).chat_id);
    return new Response("", { status: 200 });
  };

  try {
    await sendBookingNotification({
      serviceName: "Тандем",
      clientName: "Гость",
      contact: "0900000000",
    });
    assert.deepEqual(chats.sort(), ["111", "222"]);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = oldToken;
    if (oldChat === undefined) delete process.env.TELEGRAM_CHAT_ID;
    else process.env.TELEGRAM_CHAT_ID = oldChat;
  }
});

// Перехватить отправку в Telegram: вернуть тексты всех запросов.
async function captureTelegram(
  env: Record<string, string>,
  send: () => Promise<void>,
): Promise<string[]> {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const oldFetch = globalThis.fetch;
  Object.assign(process.env, env);
  const bodies: string[] = [];
  globalThis.fetch = async (_input, init) => {
    bodies.push(String(init?.body ?? ""));
    return new Response("", { status: 200 });
  };
  try {
    await send();
  } finally {
    globalThis.fetch = oldFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  return bodies;
}

test("заявка с баннера Фукуока помечена точкой в чате админов", async () => {
  const env = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "111" };
  const [phuQuoc] = await captureTelegram(env, () =>
    sendBookingNotification({
      serviceName: "Полёт в тандеме (взрослый)",
      clientName: "Guest",
      contact: "0900000000",
      src: "phuquoc-banner",
    }),
  );
  assert.match(phuQuoc, /Точка: Фукуок/);

  // Без метки сообщение как раньше.
  const [plain] = await captureTelegram(env, () =>
    sendBookingNotification({ serviceName: null, clientName: "Гость", contact: "0900000000" }),
  );
  assert.doesNotMatch(plain, /Фукуок/);
});

test("заявка Фукуока не уходит в группу инструкторов Нячанга", async () => {
  const env = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_INSTRUCTORS_CHAT_ID: "test-chat" };
  const alert = (src: string | null) => () =>
    sendInstructorsBookingAlert({
      bookingNo: 1,
      serviceName: "Тандем",
      scheduledTime: "10:00",
      preferredDate: "2026-12-09",
      src,
    });
  assert.equal((await captureTelegram(env, alert("phuquoc-banner"))).length, 0);
  assert.equal((await captureTelegram(env, alert("instagram"))).length, 1);
  assert.equal((await captureTelegram(env, alert(null))).length, 1);
});

test("время брони из формы помечено как ждущее предоплату", async () => {
  const env = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "111" };
  const [withTime] = await captureTelegram(env, () =>
    sendBookingNotification({
      serviceName: null,
      clientName: "Гость",
      contact: "0900000000",
      preferredDate: "2026-12-12",
      preferredTime: "14:30",
    }),
  );
  assert.match(withTime, /Время: 14:30 \(бронь, ждёт предоплату\)/);

  const [noTime] = await captureTelegram(env, () =>
    sendBookingNotification({ serviceName: null, clientName: "Гость", contact: "0900000000" }),
  );
  assert.doesNotMatch(noTime, /Время:/);
});
