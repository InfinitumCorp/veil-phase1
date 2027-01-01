// Tests for the /CNDCTR/ command language, run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import url from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const C = await import(url.pathToFileURL(path.join(here, "../../../apps/cndctr/commands.mjs")).href);

const TZ = "Europe/Moscow";                      // UTC+3, no DST
const NOW = Date.UTC(2026, 10, 5, 18, 0);        // Thu 2026-11-05 21:00 in Moscow
const local = (ms, tz = TZ) => { const p = C.zonedParts(ms, tz); return `${p.y}-${p.m}-${p.d} ${p.h}:${String(p.mi).padStart(2, "0")} ${C.DAYS[p.weekday]}`; };

test("times parse", () => {
  for (const [i, o] of [["9", "09:00"], ["9am", "09:00"], ["9:30", "09:30"], ["9:30 pm", "21:30"], ["12am", "00:00"],
                        ["12pm", "12:00"], ["21:15", "21:15"], ["noon", "12:00"], ["midnight", "00:00"]]) {
    assert.equal(C.parseTime(i), o, i);
  }
  for (const bad of ["25", "9:75", "13pm", "0am", "soon"]) assert.equal(C.parseTime(bad), null, bad);
});

test("an action with no schedule runs now", () => {
  const c = C.parseCommand("remind me to call Sam", NOW, TZ);
  assert.deepEqual(c, { kind: "task", schedule: { type: "once", at: NOW }, action: { type: "remind", text: "call Sam" } });
});

test("relative times", () => {
  assert.equal(C.parseCommand("in 20 minutes remind me to stretch", NOW, TZ).schedule.at, NOW + 20 * 60_000);
  assert.equal(C.parseCommand("in 2h note x", NOW, TZ).schedule.at, NOW + 2 * 3_600_000);
  assert.equal(C.parseCommand("in 3 days note x", NOW, TZ).schedule.at, NOW + 3 * 86_400_000);
});

test("'in N days' keeps the local clock time across a daylight-saving change", () => {
  const ny = "America/New_York";
  const before = Date.UTC(2026, 2, 7, 14, 0, 30);           // Sat 2026-03-07 09:00:30 EST; clocks go forward on the 8th
  const at = C.parseCommand("in 1 day note x", before, ny).schedule.at;
  assert.equal(local(at, ny), "2026-3-8 9:00 sunday");
  assert.equal(at, Date.UTC(2026, 2, 8, 13, 0, 30));      // 23 h later, seconds kept
  const fall = Date.UTC(2026, 9, 31, 13, 0);                // Sat 2026-10-31 09:00 EDT; clocks go back on Nov 1
  assert.equal(local(C.parseCommand("in 2 days note x", fall, ny).schedule.at, ny), "2026-11-2 9:00 monday");
  // Hours stay elapsed time.
  assert.equal(C.parseCommand("in 24 hours note x", before, ny).schedule.at, before + 86_400_000);
});

test("'at' is the next time that clock time comes round, in the user's zone", () => {
  assert.equal(local(C.parseCommand("at 10pm note x", NOW, TZ).schedule.at), "2026-11-5 22:00 thursday");
  assert.equal(local(C.parseCommand("at 9 note x", NOW, TZ).schedule.at), "2026-11-6 9:00 friday");
});

test("tomorrow defaults to 9:00", () => {
  assert.equal(local(C.parseCommand("tomorrow note x", NOW, TZ).schedule.at), "2026-11-6 9:00 friday");
  assert.equal(local(C.parseCommand("tomorrow at 8am ask scalvs news", NOW, TZ).schedule.at), "2026-11-6 8:00 friday");
});

test("recurring schedules and their next runs", () => {
  const daily = C.parseCommand("every day at 9 remind me to plan", NOW, TZ).schedule;
  assert.deepEqual(daily, { type: "daily", time: "09:00" });
  assert.equal(local(C.nextRun(daily, NOW, TZ)), "2026-11-6 9:00 friday");

  const wk = C.parseCommand("every weekday at 9 remind me to check the board", NOW, TZ).schedule;
  const fri = C.nextRun(wk, NOW, TZ);
  assert.equal(local(fri), "2026-11-6 9:00 friday");
  assert.equal(local(C.nextRun(wk, fri, TZ)), "2026-11-9 9:00 monday");   // skips the weekend

  const mon = C.parseCommand("every monday at 10 ask scalus weekly AI news", NOW, TZ).schedule;
  assert.deepEqual(mon, { type: "weekly", day: 1, time: "10:00" });
  assert.equal(local(C.nextRun(mon, NOW, TZ)), "2026-11-9 10:00 monday");

  const hourly = C.parseCommand("every hour note ping", NOW, TZ).schedule;
  assert.equal(C.nextRun(hourly, NOW, TZ), NOW + 3_600_000);
});

test("daylight-saving time zones keep the wall-clock time", () => {
  const ny = "America/New_York";                 // DST ended Sun 2026-11-01
  const before = Date.UTC(2026, 9, 30, 12);      // Fri Oct 30
  const s = { type: "daily", time: "09:00" };
  let t = before;
  for (let i = 0; i < 4; i++) {
    t = C.nextRun(s, t, ny);
    assert.equal(C.zonedParts(t, ny).h, 9);
  }
});

test("a time skipped by the spring-forward change runs just after it, the same in every zone", () => {
  // 02:30 doesn't exist in New York on Sun 2025-03-09 (02:00 -> 03:00 EDT), nor
  // 01:30 in London on Sun 2025-03-30: both run an hour later, never an hour early.
  const ny = "America/New_York", ldn = "Europe/London", stj = "America/St_Johns";
  assert.equal(C.zonedToUtc(2025, 3, 9, 2, 30, ny), Date.UTC(2025, 2, 9, 7, 30));    // 03:30 EDT
  assert.equal(C.zonedToUtc(2025, 3, 30, 1, 30, ldn), Date.UTC(2025, 2, 30, 1, 30)); // 02:30 BST
  assert.equal(C.zonedToUtc(2025, 3, 9, 2, 30, stj), Date.UTC(2025, 2, 9, 6, 0));    // 03:30 NDT
  const s = { type: "daily", time: "02:30" };
  const t = C.nextRun(s, Date.UTC(2025, 2, 8, 12), ny);
  assert.equal(local(t, ny), "2025-3-9 3:30 sunday");
  assert.equal(local(C.nextRun(s, t, ny), ny), "2025-3-10 2:30 monday");
  // Times that exist are unchanged, on both sides of the change.
  assert.equal(C.zonedToUtc(2025, 3, 9, 1, 30, ny), Date.UTC(2025, 2, 9, 6, 30));
  assert.equal(C.zonedToUtc(2025, 3, 9, 3, 0, ny), Date.UTC(2025, 2, 9, 7, 0));
});

test("a time that happens twice when the clocks go back runs at the first of the two", () => {
  const ny = "America/New_York";                 // Sun 2026-11-01 01:00-02:00 happens twice
  assert.equal(C.zonedToUtc(2026, 11, 1, 1, 30, ny), Date.UTC(2026, 10, 1, 5, 30)); // 01:30 EDT
  const s = { type: "daily", time: "01:30" };
  const first = C.nextRun(s, Date.UTC(2026, 9, 31, 12), ny);
  assert.equal(first, Date.UTC(2026, 10, 1, 5, 30));
  assert.equal(local(C.nextRun(s, first, ny), ny), "2026-11-2 1:30 monday");      // not again at 01:30 EST
});

test("actions", () => {
  assert.deepEqual(C.parseAction("note: buy milk"), { type: "note", text: "buy milk" });
  assert.deepEqual(C.parseAction("ask SCALVS.ai what is Tor?"), { type: "ask", text: "what is Tor?" });
  assert.deepEqual(C.parseAction("remind me stand up"), { type: "remind", text: "stand up" });
  assert.equal(C.parseAction("launch rockets"), null);
});

test("management commands and errors", () => {
  assert.deepEqual(C.parseCommand("help", NOW, TZ), { kind: "help" });
  assert.deepEqual(C.parseCommand("List", NOW, TZ), { kind: "list" });
  assert.deepEqual(C.parseCommand("cancel #2", NOW, TZ), { kind: "cancel", n: 2 });
  assert.equal(C.parseCommand("launch rockets", NOW, TZ).kind, "error");
  assert.equal(C.parseCommand("at 25 note x", NOW, TZ).kind, "error");
  assert.equal(C.parseCommand("", NOW, TZ).kind, "error");
  assert.equal(C.parseCommand("x".repeat(1001), NOW, TZ).kind, "error");
});

test("schedules read back in plain English", () => {
  assert.equal(C.describeSchedule({ type: "weekly", day: 1, time: "10:00" }, TZ), "every Monday at 10:00");
  assert.equal(C.describeSchedule({ type: "once", at: NOW }, TZ), "on 2026-11-05 at 21:00");
  assert.ok(C.validTimeZone("Europe/Moscow"));
  assert.ok(!C.validTimeZone("Mars/Olympus"));
});

test("every hour runs at the top of the local hour, also in half- and quarter-hour time zones", () => {
  const hourly = { type: "hourly", minute: 0 };
  const at = (h, mi) => Date.UTC(2026, 11, 10, h, mi);
  // Asia/Kolkata is UTC+5:30: 06:00 UTC is 11:30 there, the next top of the hour is 12:00 = 06:30 UTC.
  assert.equal(C.nextRun(hourly, at(6, 0), "Asia/Kolkata"), at(6, 30));
  // Asia/Kathmandu is UTC+5:45: 06:00 UTC is 11:45 there; 12:00 there is 06:15 UTC.
  assert.equal(C.nextRun(hourly, at(6, 0), "Asia/Kathmandu"), at(6, 15));
  // Whole-hour zones are unchanged, and the result is strictly after.
  assert.equal(C.nextRun(hourly, at(6, 0), "Europe/Moscow"), at(7, 0));
  assert.equal(C.nextRun(hourly, at(6, 59), "UTC"), at(7, 0));
});

test("a comma may follow the when part", () => {
  const same = (withComma, without) =>
    assert.deepEqual(C.parseCommand(withComma, NOW, TZ), C.parseCommand(without, NOW, TZ), withComma);
  same("every monday, remind me to file reports", "every monday remind me to file reports");
  same("every monday at 10, note weekly review", "every monday at 10 note weekly review");
  same("every weekday, note standup", "every weekday note standup");
  same("daily, note water", "daily note water");
  same("hourly, note stretch", "hourly note stretch");
  same("tomorrow, note x", "tomorrow note x");
  same("tomorrow at 8am, note x", "tomorrow at 8am note x");
  same("at 6pm, note x", "at 6pm note x");
  same("in 20 minutes, remind me to stretch", "in 20 minutes remind me to stretch");
  same("now, note x", "now note x");
  assert.equal(C.parseCommand("every monday, remind me to x", NOW, TZ).kind, "task");
  // A comma inside the action text stays in it.
  assert.equal(C.parseCommand("note milk, eggs", NOW, TZ).action.text, "milk, eggs");
});

test("today at a time, and a time already gone is refused", () => {
  // NOW is Thursday 21:00 in Moscow.
  const c = C.parseCommand("today at 11pm remind me to lock up", NOW, TZ);
  assert.equal(local(c.schedule.at), "2026-11-5 23:00 thursday");
  assert.equal(c.action.text, "lock up");
  assert.equal(C.parseCommand("today, note x", NOW, TZ).schedule.at, NOW);
  for (const text of ["today at 9am note x", "today at 9pm note x"]) {
    const past = C.parseCommand(text, NOW, TZ);
    assert.equal(past.kind, "error", text);
    assert.match(past.message, /already passed today/);
  }
  assert.match(C.parseCommand("today at 25 note x", NOW, TZ).message, /understand the time/);
});

test("a named weekday runs once", () => {
  const at = text => {
    const c = C.parseCommand(text, NOW, TZ);
    assert.equal(c.schedule.type, "once", text);
    return local(c.schedule.at);
  };
  assert.equal(at("on friday at 5pm remind me to call"), "2026-11-6 17:00 friday");
  assert.equal(at("On Monday, note x"), "2026-11-9 9:00 monday");
  // Today's weekday: later today with "on", next week once it has gone by or with "next".
  assert.equal(at("on thursday at 11pm note x"), "2026-11-5 23:00 thursday");
  assert.equal(at("on thursday at 8pm note x"), "2026-11-12 20:00 thursday");
  assert.equal(at("next thursday at 11pm note x"), "2026-11-12 23:00 thursday");
  assert.equal(at("next friday at midnight note x"), "2026-11-6 0:00 friday");
  assert.match(C.parseCommand("on friday at 13pm note x", NOW, TZ).message, /understand the time/);
});

test("weeks are calendar weeks, keeping the clock time across a DST change", () => {
  assert.equal(C.parseCommand("in 2 weeks remind me to pay", NOW, TZ).schedule.at, NOW + 14 * 86_400_000);
  const ny = "America/New_York";
  const before = Date.UTC(2026, 9, 30, 13, 0);              // Fri 09:00, clocks go back 1 Nov
  assert.equal(local(C.parseCommand("in 1w note x", before, ny).schedule.at, ny), "2026-11-6 9:00 friday");
});

test("deleting a note is its own command, apart from cancelling a task", () => {
    assert.deepEqual(C.parseCommand("delete note 2", NOW, TZ), { kind: "delete-note", n: 2 });
  assert.deepEqual(C.parseCommand("Remove note #3", NOW, TZ), { kind: "delete-note", n: 3 });
  assert.deepEqual(C.parseCommand("delete 2", NOW, TZ), { kind: "cancel", n: 2 });
  assert.equal(C.parseCommand("note delete note 2", NOW, TZ).action.type, "note");
  assert.equal(C.parseCommand("every day delete note 1", NOW, TZ).kind, "error");
});

test("the time can follow 'remind me': remind me <when> to <text>", () => {
  for (const when of ["now", "in 10 minutes", "in 2h", "in 3 days", "at 9", "at 9:30 pm", "at noon", "today", "today at 11pm",
                      "tomorrow", "tomorrow at 8am", "tomorrow, at 8", "on friday", "next monday at 5pm", "every hour", "hourly",
                      "every day at 9", "daily", "every weekday at 9", "every monday"]) {
    const after = C.parseCommand(`Remind me ${when} to call Sam`, NOW, TZ);
    assert.deepEqual(after, C.parseCommand(`${when} remind me to call Sam`, NOW, TZ), when);
    assert.deepEqual(after.action, { type: "remind", text: "call Sam" }, when);
  }
  assert.equal(C.parseCommand("remind me in 10 minutes, to stretch", NOW, TZ).schedule.at, NOW + 10 * 60_000);
  assert.equal(C.parseCommand("remind me every weekday at 9 to check the board", NOW, TZ).schedule.type, "weekdays");
});

test("every weekend runs on Saturday and Sunday only", () => {
  const r = C.parseCommand("every weekend at 10 remind me to water the plants", NOW, TZ);
  assert.equal(r.kind, "task");
  assert.deepEqual(r.schedule, { type: "weekends", time: "10:00" });
  assert.equal(C.describeSchedule(r.schedule, TZ), "every weekend at 10:00");
  let t = NOW;
  for (let i = 0; i < 6; i++) {
    t = C.nextRun(r.schedule, t, TZ);
    assert.ok([0, 6].includes(new Date(t + 3 * 3600_000).getUTCDay()), new Date(t).toISOString());  // Moscow is UTC+3
  }
});

test("words after 'remind me' that are not a whole time stay the reminder", () => {
  for (const text of ["remind me to call Sam at 5pm", "remind me in person to sign", "remind me at the desk to sign",
                      "remind me tomorrow about the board", "remind me every time to lock up"]) {
    const c = C.parseCommand(text, NOW, TZ);
    assert.deepEqual(c.schedule, { type: "once", at: NOW }, text);
    assert.equal(c.action.text, text.replace(/^remind me (to )?/, ""), text);
  }
  assert.match(C.parseCommand("remind me at 25 to sleep", NOW, TZ).message, /don't understand the time "25"/);
});

test("a reminder with its time at the end still runs now, and suggests the time-first command", () => {
  for (const [typed, suggestion] of [
    ["remind me to call Sam at 11pm", "at 11pm remind me to call Sam"],
    ["remind me to call Sam tomorrow at 8am", "tomorrow at 8am remind me to call Sam"],
    ["remind me to call Sam at 5pm tomorrow", "tomorrow at 5pm remind me to call Sam"],
    ["remind me to stretch in 10 minutes", "in 10 minutes remind me to stretch"],
    ["remind me to back up the drive, on friday", "on friday remind me to back up the drive"],
    ["remind me to check the board every weekday at 9", "every weekday at 9 remind me to check the board"],
  ]) {
    const c = C.parseCommand(typed, NOW, TZ);
    assert.equal(c.schedule.at, NOW, typed);
    assert.equal(c.action.text, typed.slice("remind me to ".length), typed);
    assert.equal(c.hint, `That reminder ran now. To get it later, put the time first: ${suggestion}`, typed);
    // The suggested command is one that really waits.
    const s = C.parseCommand(suggestion, NOW, TZ).schedule;
    assert.ok(s.type !== "once" || s.at > NOW, suggestion);
  }
});

test("no time-first hint without a usable time at the end", () => {
  for (const typed of [
    "remind me to call Sam",
    "remind me to look at the logs",
    "remind me to call Sam at 99",
    "remind me to file the report today",             // "today" alone is now
    "remind me to call Sam today at 8am",             // already passed at 21:00
    "remind me to stretch in 0 minutes",
    "now remind me to call Sam at 11pm",              // asked for now
    "at 11pm remind me to call Sam at home",
    "note call Sam at 11pm",
  ]) {
    assert.equal(C.parseCommand(typed, NOW, TZ).hint, undefined, typed);
  }
});

test("every N minutes/hours repeats at that interval, within limits", () => {
  const c = C.parseCommand("every 30 minutes note ping", NOW, TZ);
  assert.equal(c.kind, "task");
  assert.deepEqual(c.schedule, { type: "interval", every: 30 * 60_000 });
  assert.equal(C.nextRun(c.schedule, NOW, TZ), NOW + 30 * 60_000);
  assert.equal(C.describeSchedule(c.schedule, TZ), "every 30 minutes");
  const h = C.parseCommand("remind me every 2 hours to stretch", NOW, TZ);
  assert.deepEqual(h.schedule, { type: "interval", every: 2 * 3_600_000 });
  assert.equal(h.action.text, "stretch");
  assert.equal(C.describeSchedule(h.schedule, TZ), "every 2 hours");
  assert.equal(C.parseCommand("every 2 minutes note x", NOW, TZ).kind, "error");
  assert.equal(C.parseCommand("every 200 hours note x", NOW, TZ).kind, "error");
  assert.equal(C.parseCommand("every hour note x", NOW, TZ).schedule.type, "hourly");
});

test("\"in an hour\" and \"in half an hour\" are read as times", () => {
  assert.equal(C.parseCommand("in an hour note x", NOW, TZ).schedule.at, NOW + 3_600_000);
  assert.equal(C.parseCommand("In half an hour remind me to stretch", NOW, TZ).schedule.at, NOW + 30 * 60_000);
  assert.equal(C.parseCommand("in a minute note x", NOW, TZ).schedule.at, NOW + 60_000);
  assert.deepEqual(C.parseCommand("in an hour note x", NOW, TZ).action, { type: "note", text: "x" });
});
