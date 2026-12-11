// Tests for the @infinitum/i18n runtime used by VEIL's start page, run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import url from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "../../../veil-chrome/src/i18n");
const { baseLanguage, directionOf, detectLocale, format, createI18n } =
  await import(url.pathToFileURL(path.join(src, "i18n.js")).href);
const { default: shipped } = await import(url.pathToFileURL(path.join(src, "catalogs.js")).href);

const CATALOGS = {
  en: { "nav.home": "Home", "{0} of {1} tabs": "{0} of {1} tabs", Apps: "Apps" },
  ru: { "nav.home": "Главная", "{0} of {1} tabs": "{0} из {1} вкладок", Apps: "Приложения" },
  ar: { Apps: "التطبيقات" },
};
const make = (locale, extra = {}) => createI18n({ catalogs: CATALOGS, locale, autoApply: false, ...extra });

test("language tags reduce to their base language", () => {
  assert.equal(baseLanguage("pt-BR"), "pt");
  assert.equal(baseLanguage("zh_Hans_CN"), "zh");
  assert.equal(baseLanguage(" RU "), "ru");
  assert.equal(baseLanguage(null), "");
  assert.equal(directionOf("ar-EG"), "rtl");
  assert.equal(directionOf("ru"), "ltr");
});

test("detectLocale follows the browser's preferences, then the fallback", () => {
  assert.equal(detectLocale({ supported: ["en", "ru"], languages: ["de-DE", "ru-RU"] }), "ru");
  assert.equal(detectLocale({ supported: ["en", "ru"], languages: ["de"] }), "en");
  assert.equal(detectLocale({ supported: ["en", "ru"], languages: [], fallback: "ru" }), "ru");
});

test("translations fall back to English, then to the key", () => {
  const i18n = make("ru");
  assert.equal(i18n.locale, "ru");
  assert.equal(i18n.t("nav.home"), "Главная");
  assert.equal(make("ar").t("nav.home"), "Home");
  assert.equal(i18n.t("missing.key"), "missing.key");
  assert.equal(make("ar").dir, "rtl");
});

test("lookup translates exact English text and {0}-style patterns", () => {
  const i18n = make("ru");
  assert.equal(i18n.lookup("Apps"), "Приложения");
  assert.equal(i18n.lookup("3 of 5 tabs"), "3 из 5 вкладок");
  assert.equal(i18n.lookup("Not in the catalog"), null);
  assert.equal(make("en").lookup("Apps"), null);                // English is the source: nothing to do
});

test("page text naming an Object method is not 'translated' into function source", () => {
  const i18n = make("ru");
  for (const text of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
    assert.equal(i18n.lookup(text), null, text);
    assert.equal(i18n.t(text), text, text);
    assert.equal(i18n.has(text), false, text);
  }
});

test("format fills own placeholders only", () => {
  assert.equal(format("{n} tabs", { n: 3 }), "3 tabs");
  assert.equal(format("{n} tabs", {}), "{n} tabs");
  assert.equal(format("{constructor} / {toString}", {}), "{constructor} / {toString}");
  assert.equal(format("{0}", null), "{0}");
});

test("setLocale switches only to supported languages and notifies subscribers", () => {
  const i18n = make("en");
  const seen = [];
  const off = i18n.subscribe(code => seen.push(code));
  i18n.setLocale("xx");
  assert.equal(i18n.locale, "en");
  i18n.setLocale("ru-RU");
  assert.equal(i18n.locale, "ru");
  off();
  i18n.setLocale("ar");
  assert.deepEqual(seen, ["ru"]);
});

test("the shipped catalogs cover every English string in every language", () => {
  const english = Object.keys(shipped.en);
  assert.ok(english.length > 0);
  for (const [code, catalog] of Object.entries(shipped)) {
    for (const key of english) assert.equal(typeof catalog[key], "string", `${code}: ${key}`);
    // A {0} placeholder in the English text must survive translation.
    for (const key of english.filter(k => /\{\d+\}/.test(k))) {
      for (const p of key.match(/\{\d+\}/g)) assert.ok(catalog[key].includes(p), `${code}: ${key} lost ${p}`);
    }
  }
});
