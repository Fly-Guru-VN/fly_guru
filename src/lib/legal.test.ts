import { test } from "node:test";
import assert from "node:assert/strict";
import { bookingConsentRecord, legalDocLocale, LEGAL_DOCS } from "@/lib/legal";

// Согласие в заявке (0075). Запуск: npm test

test("в заявку уходят время сервера и версии из констант", () => {
  const now = new Date("2026-12-10T05:00:00Z");
  assert.deepEqual(bookingConsentRecord(now), {
    consent_at: "2026-12-10T05:00:00.000Z",
    privacy_version: LEGAL_DOCS.privacy.version,
    terms_version: LEGAL_DOCS.terms.version,
  });
});

test("русский текст только на ru, остальные языки читают английский", () => {
  assert.equal(legalDocLocale("ru"), "ru");
  for (const l of ["en", "de", "es", "ko", "vi", "zh"]) assert.equal(legalDocLocale(l), "en");
});
