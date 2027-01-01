// /CNDCTR/ command language: plain-English commands and schedules.
//
//   help · list · notes · notes 2 · cancel 2 · delete note 2
//   [when] <action>
//
// when:   now · in 10 minutes · in 2 hours · in 3 days · in 2 weeks · at 9 · at 9:30pm
//         at noon · today at 6pm · tomorrow [at 8am] · on friday [at 5pm]
//         next monday [at 9] · every day|daily [at 9] · every weekday|weekend [at 9]
//         every monday [at 9] · every hour|hourly · every 30 minutes · every 2 hours
//         Also as "remind me <when> to <text>".
// action: remind me to <text> · note <text> · ask scalvs|scalus <question>
//
// A comma may follow the when part ("every monday, remind me to ...").
// Times are the user's local time (an IANA time zone such as Europe/Moscow).

export const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000 };

// ---- time zones -------------------------------------------------------------

export function validTimeZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** Wall-clock parts of an instant in a time zone. */
const formatters = new Map();   // one per zone: building one is far slower than using it

export function zonedParts(ms, tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric",
      day: "numeric", hour: "numeric", minute: "numeric", weekday: "long" });
    if (formatters.size >= 64) formatters.clear();
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, weekday: DAYS.indexOf(p.weekday.toLowerCase()) };
}

function offsetAt(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Math.floor(ms / MS.minute) * MS.minute;
}

/** The instant a wall-clock time happens in a time zone. A time that happens
 *  twice (clocks go back) is the first of the two. A time the clocks skip
 *  (spring forward) is read with the offset from before the change, so it
 *  moves forward by the jump and stays on the same day even when the jump is
 *  at midnight: 02:30 on a 02:00 -> 03:00 night is 03:30, in every zone
 *  (west of UTC it was 01:30, an hour early). */
export function zonedToUtc(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  // The offsets on either side of any clock change near this time.
  const before = guess - offsetAt(guess - MS.day, tz);
  const after = guess - offsetAt(guess + MS.day, tz);
  const real = [before, after].filter(t => t + offsetAt(t, tz) === guess);
  // Neither offset gives this wall-clock time: the clocks skipped it.
  return real.length ? Math.min(...real) : before;
}

/** Next run strictly after `after` (ms) for a schedule. */
export function nextRun(schedule, after, tz) {
  if (schedule.type === "once") return schedule.at > after ? schedule.at : null;
  if (schedule.type === "interval") return after + schedule.every;
  if (schedule.type === "hourly") {
    // The minute is local: in UTC+5:30 or +5:45 the top of the hour is not
    // the top of a UTC hour. Every zone offset is a whole number of quarter
    // hours, so step in quarters and take the first local match.
    const quarter = 15 * MS.minute;
    const base = Math.floor(after / quarter) * quarter + (schedule.minute % 15) * MS.minute;
    for (let k = 0; k < 12; k++) {
      const t = base + k * quarter;
      if (t > after && zonedParts(t, tz).mi === schedule.minute) return t;
    }
    return null;
  }
  const [hh, mm] = schedule.time.split(":").map(Number);
  const start = zonedParts(after, tz);
  for (let k = 0; k <= 8; k++) {
    const day = new Date(Date.UTC(start.y, start.m - 1, start.d + k));
    const t = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hh, mm, tz);
    if (t <= after) continue;
    // The weekday of the date asked for, not of the instant it resolved to.
    const wd = day.getUTCDay();
    if (schedule.type === "daily") return t;
    if (schedule.type === "weekdays" && wd >= 1 && wd <= 5) return t;
    if (schedule.type === "weekends" && (wd === 0 || wd === 6)) return t;
    if (schedule.type === "weekly" && wd === schedule.day) return t;
  }
  return null;
}

// ---- parsing -----------------------------------------------------------------

/** "9", "9am", "9:30", "21:15", "9:30 pm", "noon", "midnight" -> "HH:MM" or null. */
export function parseTime(text) {
  const t = text.trim().toLowerCase();
  if (t === "noon") return "12:00";
  if (t === "midnight") return "00:00";
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
  if (!m) return null;
  let h = +m[1];
  const mi = m[2] ? +m[2] : 0;
  if (mi > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === "pm" ? 12 : 0);
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

const TIME_RE = String.raw`(noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)`;
const AT = new RegExp(String.raw`^at\s+${TIME_RE},?\s+(.*)$`, "i");
const AT_TAIL = new RegExp(String.raw`^(?:at\s+${TIME_RE},?\s+)?(.*)$`, "i");

// "remind me in 10 minutes to stretch": the when between "remind me" and "to".
// Only a whole when clause counts, so "remind me in person to …" stays text.
const DAY_RE = DAYS.join("|");
const WHEN_INSIDE = new RegExp(String.raw`^remind me (?<when>now|in \d{1,4} ?(?:minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)`
  + String.raw`|at ${TIME_RE}|every hour|hourly|every \d{1,4} ?(?:minutes?|mins?|m|hours?|hrs?|h)`
  + String.raw`|(?:today|tomorrow|(?:on|next) (?:${DAY_RE})|every day|daily|every weekday|every weekend|every (?:${DAY_RE}))(?:,? at ${TIME_RE})?)`
  + String.raw`,? to (?<what>.+)$`, "i");

// "remind me to call Sam at 5pm": a time written at the end is part of the text,
// so the reminder runs at once. The reply then suggests the command with the
// time first. A time may stand before or after the day ("at 5pm tomorrow").
const WHEN_AT_END = new RegExp(String.raw`^(?<what>.+?),? (?:(?<delay>in \d{1,4} ?(?:minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)|every hour|hourly)`
  + String.raw`|(?:at (?<early>${TIME_RE}) )?(?<day>today|tomorrow|(?:on|next) (?:${DAY_RE})|every day|daily|every weekday|every weekend|every (?:${DAY_RE}))(?:,? at (?<late>${TIME_RE}))?`
  + String.raw`|at (?<time>${TIME_RE}))$`, "i");

function timeFirstHint(text, now, tz) {
  const g = WHEN_AT_END.exec(text)?.groups;
  if (!g || (g.early && g.late)) return null;
  const time = g.early || g.late || g.time;
  const when = g.delay || [g.day, time && `at ${time}`].filter(Boolean).join(" ");
  const suggestion = `${when} remind me to ${g.what}`;
  // Only a command that would really wait: not a bad or already passed time.
  const c = parseCommand(suggestion, now, tz);
  if (c.kind !== "task" || (c.schedule.type === "once" && !(c.schedule.at > now))) return null;
  return `That reminder ran now. To get it later, put the time first: ${suggestion}`;
}

export function parseAction(text) {
  const t = text.trim().replace(/\s+/g, " ");
  let m;
  if ((m = /^remind me(?: to)? (.+)$/i.exec(t))) return { type: "remind", text: m[1] };
  if ((m = /^(?:save )?note:? (.+)$/i.exec(t))) return { type: "note", text: m[1] };
  if ((m = /^ask (?:scalvs|scalus)(?:\.ai)?:? (.+)$/i.exec(t))) return { type: "ask", text: m[1] };
  return null;
}

export function describeAction(a) {
  if (a.type === "remind") return `remind you to ${a.text}`;
  if (a.type === "note") return `save the note "${a.text}"`;
  return `ask SCALVS.ai: ${a.text}`;
}

/** Parse a command. `now` in ms, `tz` an IANA zone. */
export function parseCommand(input, now, tz) {
  const text = String(input || "").trim().replace(/\s+/g, " ");
  if (!text) return { kind: "error", message: "Type a command, or \"help\"." };
  if (text.length > 1000) return { kind: "error", message: "That command is too long (1000 characters at most)." };
  const lower = text.toLowerCase();
  if (lower === "help" || lower === "?") return { kind: "help" };
  if (lower === "list" || lower === "tasks") return { kind: "list" };
  let m;
  if ((m = /^notes(?: (\d{1,4}))?$/.exec(lower))) return { kind: "notes", page: m[1] === undefined ? 1 : +m[1] };
  if ((m = /^(?:cancel|delete|stop) (?:task )?#?(\d+)$/i.exec(text))) return { kind: "cancel", n: +m[1] };

  if ((m = /^(?:delete|remove) note #?(\d+)$/i.exec(text))) return { kind: "delete-note", n: +m[1] };

  // Read as "<when> remind me to <text>"; left alone, it ran at once with the
  // time words as the reminder.
  const inside = WHEN_INSIDE.exec(text);
  let line = inside ? `${inside.groups.when} remind me to ${inside.groups.what}` : text;

  // "in an hour", "in half an hour": same as "in 1 hour", "in 30 minutes".
  line = line.replace(/^in (?:(an?) (minute|hour|day|week)|half an hour),? /i,
    (_, a, unit) => (a ? `in 1 ${unit} ` : "in 30 minutes "));

  let schedule = null, rest = line, untimed = false;
  const once = at => ({ type: "once", at });

  if ((m = /^now,? (.+)$/i.exec(line))) {
    schedule = once(now); rest = m[1];
  } else if ((m = /^in (\d{1,4}) ?(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w),? (.+)$/i.exec(line))) {
    const u = m[2][0].toLowerCase();
    const n = +m[1];
    if (n < 1) return { kind: "error", message: "Use a time at least 1 minute from now." };
    if (u === "d" || u === "w") {
      // Days are calendar days in the user's zone: "in 1 day" at 9:00 is 9:00
      // tomorrow, also across a daylight-saving change (24 h would be 8:00 or 10:00).
      const p = zonedParts(now, tz);
      const day = new Date(Date.UTC(p.y, p.m - 1, p.d + (u === "w" ? 7 * n : n)));
      const at = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), p.h, p.mi, tz)
        + (now % MS.minute + MS.minute) % MS.minute;
      schedule = once(at);
    } else {
      schedule = once(now + n * (u === "m" ? MS.minute : MS.hour));
    }
    rest = m[3];
  } else if ((m = AT.exec(line))) {
    const time = parseTime(m[1]);
    if (!time) return { kind: "error", message: `I don't understand the time "${m[1]}".` };
    schedule = once(nextRun({ type: "daily", time }, now, tz)); rest = m[2];
  } else if ((m = /^tomorrow,? (.+)$/i.exec(line))) {
    const t = AT_TAIL.exec(m[1]);
    const time = t[1] ? parseTime(t[1]) : "09:00";
    if (!time) return { kind: "error", message: `I don't understand the time "${t[1]}".` };
    const p = zonedParts(now, tz);
    const day = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
    const [hh, mm] = time.split(":").map(Number);
    schedule = once(zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hh, mm, tz)); rest = t[2];
  } else if ((m = /^today,? (.+)$/i.exec(line))) {
    const t = AT_TAIL.exec(m[1]);
    let at = now;                                     // "today remind me ..." is now
    if (t[1]) {
      const time = parseTime(t[1]);
      if (!time) return { kind: "error", message: `I don't understand the time "${t[1]}".` };
      const p = zonedParts(now, tz);
      const [hh, mm] = time.split(":").map(Number);
      at = zonedToUtc(p.y, p.m, p.d, hh, mm, tz);
      // Not run at once, and not moved to another day without being asked.
      if (at <= now) return { kind: "error", message: `${time} has already passed today. Try "tomorrow at ${time} …".` };
    }
    schedule = once(at); rest = t[2];
  } else if ((m = /^(on|next) (sunday|monday|tuesday|wednesday|thursday|friday|saturday),? (.+)$/i.exec(line))) {
    const t = AT_TAIL.exec(m[3]);
    const time = t[1] ? parseTime(t[1]) : "09:00";
    if (!time) return { kind: "error", message: `I don't understand the time "${t[1]}".` };
    // "on friday" may be later today; "next friday" never is.
    let after = now;
    if (m[1].toLowerCase() === "next") {
      const p = zonedParts(now, tz);
      after = zonedToUtc(p.y, p.m, p.d, 23, 59, tz);
    }
    schedule = once(nextRun({ type: "weekly", day: DAYS.indexOf(m[2].toLowerCase()), time }, after, tz)); rest = t[2];
  } else if ((m = /^every (\d{1,4}) ?(minutes?|mins?|m|hours?|hrs?|h),? (.+)$/i.exec(line))) {
    const every = +m[1] * (m[2][0].toLowerCase() === "m" ? MS.minute : MS.hour);
    if (every < 5 * MS.minute) return { kind: "error", message: "Repeat at most every 5 minutes." };
    if (every > 7 * MS.day) return { kind: "error", message: "Repeat at least once a week, or use \"every monday …\"." };
    schedule = { type: "interval", every }; rest = m[3];
  } else if ((m = /^(?:every hour|hourly),? (.+)$/i.exec(line))) {
    schedule = { type: "hourly", minute: 0 }; rest = m[1];
  } else if ((m = /^(?:every day|daily|every weekday|every weekend|every (sunday|monday|tuesday|wednesday|thursday|friday|saturday)),? (.+)$/i.exec(line))) {
    const t = AT_TAIL.exec(m[2]);
    const time = t[1] ? parseTime(t[1]) : "09:00";
    if (!time) return { kind: "error", message: `I don't understand the time "${t[1]}".` };
    if (m[1]) schedule = { type: "weekly", day: DAYS.indexOf(m[1].toLowerCase()), time };
    else if (/^every weekday/i.test(line)) schedule = { type: "weekdays", time };
    else if (/^every weekend/i.test(line)) schedule = { type: "weekends", time };
    else schedule = { type: "daily", time };
    rest = t[2];
  } else {
    schedule = once(now); untimed = true;
  }

  const action = parseAction(rest);
  if (!action) {
    return { kind: "error", message: `I don't know how to "${rest}". Try "remind me to …", "note …" or "ask scalvs …", or type help.` };
  }
  const hint = untimed && action.type === "remind" ? timeFirstHint(action.text, now, tz) : null;
  return { kind: "task", schedule, action, ...(hint && { hint }) };
}

export function describeSchedule(s, tz) {
  const two = n => String(n).padStart(2, "0");
  if (s.type === "once") {
    const p = zonedParts(s.at, tz);
    return `on ${p.y}-${two(p.m)}-${two(p.d)} at ${two(p.h)}:${two(p.mi)}`;
  }
  if (s.type === "hourly") return "every hour";
  if (s.type === "interval") {
    const h = s.every / MS.hour;
    if (Number.isInteger(h)) return h === 1 ? "every hour" : `every ${h} hours`;
    return `every ${s.every / MS.minute} minutes`;
  }
  if (s.type === "daily") return `every day at ${s.time}`;
  if (s.type === "weekdays") return `every weekday at ${s.time}`;
  if (s.type === "weekends") return `every weekend at ${s.time}`;
  return `every ${DAYS[s.day][0].toUpperCase()}${DAYS[s.day].slice(1)} at ${s.time}`;
}

export const HELP = [
  "Commands run now, or on a schedule you write in plain English:",
  "  remind me to call Sam",
  "  in 20 minutes remind me to stretch",
  "  in an hour note check the build   (also: in half an hour)",
  "  at 6pm note pick up the drive",
  "  tomorrow at 8am ask scalvs what happened in markets overnight",
  "  today at 5pm remind me to send the report",
  "  on friday at 4pm remind me to back up the drive",
  "  every weekday at 9 remind me to check the board",
  "  every weekend at 10 remind me to water the plants",
  "  every 2 hours note stand up and stretch",
  "  every monday at 10 ask scalus summarize this week's AI news",
  "  remind me in 2 hours to check the oven (the time can follow \"remind me\")",
  "Manage them with: list · notes · notes 2 (older) · cancel 2 · delete note 2 · help",
].join("\n");
