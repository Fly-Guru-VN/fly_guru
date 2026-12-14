import assert from "node:assert/strict";
import test from "node:test";
import {
  sendBookingNotification,
  sendInstructorsBookingAlert,
  sendShiftReminder,
  sendStaffMessage,
} from "./telegram";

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
      location: "nhatrang",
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
      location: "nhatrang",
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

const chatOf = (body: string) => JSON.parse(body).chat_id as string;
const NO_PQ = { TELEGRAM_PHUQUOC_CHAT_ID: "", TELEGRAM_PHUQUOC_INSTRUCTORS_CHAT_ID: "" };

const booking = (location: "nhatrang" | "phuquoc") => () =>
  sendBookingNotification({
    serviceName: "Полёт в тандеме (взрослый)",
    clientName: "Guest",
    contact: "0900000000",
    // Метка нарочно нячангская: точку решает сама заявка, а не метка.
    src: "instagram",
    location,
  });

test("заявка Фукуока помечена точкой и без чата Фукуока уходит в общий чат", async () => {
  const env = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "111", ...NO_PQ };
  const phuQuoc = await captureTelegram(env, booking("phuquoc"));
  assert.deepEqual(phuQuoc.map(chatOf), ["111"]);
  assert.match(phuQuoc[0], /Точка: Фукуок/);

  const [plain] = await captureTelegram(env, booking("nhatrang"));
  assert.doesNotMatch(plain, /Фукуок/);
});

test("с чатом Фукуока его заявка уходит в оба чата, нячангская только в общий", async () => {
  const env = {
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_CHAT_ID: "111, 222",
    TELEGRAM_PHUQUOC_CHAT_ID: "333,111",
  };
  const phuQuoc = await captureTelegram(env, booking("phuquoc"));
  assert.deepEqual(phuQuoc.map(chatOf).sort(), ["111", "222", "333"], "без дублей");
  const nhatrang = await captureTelegram(env, booking("nhatrang"));
  assert.deepEqual(nhatrang.map(chatOf).sort(), ["111", "222"]);
});

test("запись уходит в группу инструкторов своей точки", async () => {
  const alert = (location: "nhatrang" | "phuquoc") => () =>
    sendInstructorsBookingAlert({
      bookingNo: 1,
      serviceName: "Тандем",
      scheduledTime: "10:00",
      preferredDate: "2026-12-09",
      location,
    });
  const noPq = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_INSTRUCTORS_CHAT_ID: "nt", ...NO_PQ };
  assert.equal((await captureTelegram(noPq, alert("phuquoc"))).length, 0, "в Нячанг не уходит");
  assert.deepEqual((await captureTelegram(noPq, alert("nhatrang"))).map(chatOf), ["nt"]);

  const withPq = { ...noPq, TELEGRAM_PHUQUOC_INSTRUCTORS_CHAT_ID: "pq" };
  assert.deepEqual((await captureTelegram(withPq, alert("phuquoc"))).map(chatOf), ["pq"]);
  assert.deepEqual((await captureTelegram(withPq, alert("nhatrang"))).map(chatOf), ["nt"]);
});

test("напоминание о смене: группа Фукуока по своей точке, без неё не сбой", async () => {
  const base = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_INSTRUCTORS_CHAT_ID: "nt", ...NO_PQ };
  let result: boolean | null = true;
  const none = await captureTelegram(base, async () => {
    result = await sendShiftReminder("close", "phuquoc");
  });
  assert.equal(result, null);
  assert.equal(none.length, 0);

  const pq = await captureTelegram(
    { ...base, TELEGRAM_PHUQUOC_INSTRUCTORS_CHAT_ID: "pq" },
    async () => {
      result = await sendShiftReminder("close", "phuquoc");
    },
  );
  assert.equal(result, true);
  assert.deepEqual(pq.map(chatOf), ["pq"]);
  assert.doesNotMatch(pq[0], /у бара/, "бар на выходе есть только в Нячанге");

  const nt = await captureTelegram(base, async () => {
    await sendShiftReminder("close");
  });
  assert.deepEqual(nt.map(chatOf), ["nt"]);
  assert.match(nt[0], /у бара на выходе/);
});

test("служебное сообщение про Фукуок уходит и в его чат", async () => {
  const env = {
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_CHAT_ID: "111",
    TELEGRAM_PHUQUOC_CHAT_ID: "333",
  };
  const pq = await captureTelegram(env, () => sendStaffMessage("отмена", "phuquoc"));
  assert.deepEqual(pq.map(chatOf).sort(), ["111", "333"]);
  const nt = await captureTelegram(env, () => sendStaffMessage("отмена"));
  assert.deepEqual(nt.map(chatOf), ["111"]);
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
      location: "nhatrang",
    }),
  );
  assert.match(withTime, /Время: 14:30 \(бронь, ждёт предоплату\)/);

  const [noTime] = await captureTelegram(env, () =>
    sendBookingNotification({
      serviceName: null,
      clientName: "Гость",
      contact: "0900000000",
      location: "nhatrang",
    }),
  );
  assert.doesNotMatch(noTime, /Время:/);
});
