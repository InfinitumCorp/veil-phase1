// /CNDCTR/ — Infinitum's automation console, in VEIL's side panel.
//
// Give it commands in plain English, now or on a schedule ("every weekday at
// 9 remind me to check the board"). "@cndctr ..." in VEIL's address bar opens
// the panel and runs the command. Tasks belong to your Cumulus://ID account,
// so sign-in is required to run them.
//
// Actions: remind (posts to your activity feed), note (saves a note), and ask
// SCALVS.ai (asks on your behalf and posts the answer).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { json, readBody, jsonStore, randomToken, listen, runMain } from "../../infinitum-common/http.mjs";
import { createInfinitumApp } from "../../infinitum-common/app-server.mjs";
import { parseCommand, nextRun, describeSchedule, describeAction, validTimeZone, HELP } from "./commands.mjs";
import { createAtRest } from "../../infinitum-common/store.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_TASKS = 50;
const MAX_ACTIVITY = 50;
const MAX_NOTES = 200;
const NOTES_PAGE = 20;
// Longer than SCALVS.ai's own model deadline (90 s), so its answer or its error
// normally arrives first; a SCALVS.ai that stops answering still can't hold the
// scheduler (one pass at a time) or a command request open forever.
const SCALVS_TIMEOUT_MS = 100_000;
// Scheduled questions to SCALVS.ai asked at the same time by one scheduler pass.
const ASK_CONCURRENCY = 4;
// SCALVS.ai takes 20 questions a minute from one person (429 beyond that).
// Scheduled questions refused that way are asked again once its window has
// cleared, this many times: the most tasks one person can have (50) needs two.
const RATE_RETRY_MS = 61_000;
const RATE_RETRIES = 3;

export function createConductor({ publicUrl, issuer, clientSecret, dataDir, frameAncestors,
                                  scalvsUrl = process.env.SCALVS_INTERNAL_URL || "", scalvsToken = process.env.SCALVS_SERVICE_TOKEN || "",
                                  tickMs = 10_000, now = () => Date.now(), fetchImpl = fetch,
                                  scalvsTimeoutMs = SCALVS_TIMEOUT_MS, rateRetryMs = RATE_RETRY_MS,
                                  env = k => process.env[k], inf512Log = console }) {
  const store = jsonStore(path.join(dataDir, "accounts.json"), { accounts: {} });
  // Notes, task text and activity-feed lines are the user's own words, so they
  // are sealed at rest under the /CNDCTR/ environment's master key; each
  // envelope binds the task or entry id it belongs to. Schedules/timestamps
  // stay plaintext so due-task scans don't decrypt every account.
  const atRest = createAtRest({ env, product: "cndctr", log: inf512Log });
  let entrySeq = 0;
  const entryId = () => `${Date.now()}-${entrySeq++}`;
  // A hand-edited store without an accounts table gets an empty one; one that
  // isn't an object stops start-up (as a damaged file does), rather than every
  // request and every scheduler pass failing.
  if (store.get().accounts === undefined) store.get().accounts = {};
  const table = store.get().accounts;
  if (!table || typeof table !== "object" || Array.isArray(table)) {
    throw new Error(`${path.join(dataDir, "accounts.json")}: "accounts" is not an object; restore it from backup`);
  }
  const account = sub => {
    const accounts = store.get().accounts;
    // An own property only: a subject such as "__proto__" or "constructor"
    // must get its own account, not Object.prototype or a shared built-in.
    // (An entry that isn't an account at all, e.g. null, is replaced too.)
    if (!Object.hasOwn(accounts, sub) || !accounts[sub] || typeof accounts[sub] !== "object" || Array.isArray(accounts[sub])) {
      Object.defineProperty(accounts, sub, { value: { tz: "UTC", tasks: [], notes: [], activity: [] },
                                             enumerable: true, writable: true, configurable: true });
    }
    subOf.set(accounts[sub], sub);
    return repair(accounts[sub]);
  };

  // An account from a hand-edited or old store: missing lists are made empty,
  // and a task that can't be described is dropped with a note to its owner
  // (as the scheduler does once it is due). Otherwise one such task made the
  // panel (/api/state) and "list" fail with a 500 until it came due.
  const repair = acct => {
    for (const key of ["tasks", "notes", "activity"]) if (!Array.isArray(acct[key])) acct[key] = [];
    if (typeof acct.tz !== "string" || !validTimeZone(acct.tz)) acct.tz = "UTC";
    const readable = task => {
      try {
        return !!task && typeof task === "object" && typeof task.action?.type === "string" &&
               typeof describeAction(openTask(task).action) === "string" && typeof describeSchedule(task.schedule, acct.tz) === "string";
      } catch (err) {
        // Sealed text that this environment's key can't open is not damage:
        // dropping it would delete every task under a mistyped or rotated
        // INF512_MASTER_KEY. Fail the request instead and keep the store.
        if (err?.code === "INF512_OPEN") throw err;
        return false;
      }
    };
    const kept = acct.tasks.filter(readable);
    for (let n = acct.tasks.length - kept.length; n > 0; n--) {
      console.error("[cndctr] dropped a damaged task: it can't be read");
      log(acct, "A scheduled task couldn't be read and was removed.", "error");
    }
    if (kept.length !== acct.tasks.length) {
      acct.tasks = kept;
      store.save();
    }
    return acct;
  };

  // Sealed-in-store, plaintext-in-memory. Everything here writes sealed text
  // into the account record; every read path opens it again. Values written by
  // older builds were stored as plaintext and pass through both ways.
  const openText = (purpose, id, stored) => atRest.open(purpose, id, stored);
  const openTask = t => t && ({ ...t, action: t.action && { ...t.action, text: openText("task-text", t.id, t.action.text) } });
  const openNoteEntry = e => e && ({ ...e, text: openText("note-text", e.id, e.text) });
  const openActivityEntry = e => e && ({ ...e, text: openText("activity-text", e.id, e.text) });

  const sealTaskAction = task => ({
    ...task,
    action: { ...task.action, text: atRest.seal("task-text", task.id, task.action.text) },
  });

  const log = (acct, text, kind = "info") => {
    const id = entryId();
    acct.activity.unshift({ id, at: now(), kind, text: atRest.seal("activity-text", id, text) });
    acct.activity.length = Math.min(acct.activity.length, MAX_ACTIVITY);
    return text;
  };

  // The Cumulus://ID subject each account belongs to, for SCALVS.ai's per-person rate limit.
  const subOf = new WeakMap();

  /** {answer, limited}: `limited` means SCALVS.ai refused it for coming too soon. */
  async function askScalvs(question, sub) {
    if (!scalvsUrl) return { answer: "SCALVS.ai isn't linked to /CNDCTR/ on this server." };
    try {
      const r = await fetchImpl(`${scalvsUrl}/api/ask`, { method: "POST", signal: AbortSignal.timeout(scalvsTimeoutMs),
        headers: { "Content-Type": "application/json", "X-Service-Token": scalvsToken, ...(sub ? { "X-On-Behalf-Of": sub } : {}) },
        body: JSON.stringify({ messages: [{ role: "user", content: question }] }) });
      const data = await r.json().catch(() => null);
      // Text only: JSON of another shape (null, an object for a reply) must
      // not become "[object Object]", a thrown TypeError, or "couldn't be reached".
      const text = key => (data && typeof data === "object" && typeof data[key] === "string" && data[key]) || "";
      if (!r.ok) return { answer: `SCALVS.ai couldn't answer: ${text("error") || r.status}`, limited: r.status === 429 };
      return { answer: text("reply") || text("notice") || "(No answer.)" };
    } catch {
      return { answer: "SCALVS.ai couldn't be reached." };
    }
  }

  // The Cumulus://ID account was deleted: nothing of it runs again. Notes and
  // the activity feed stay.
  function cancelAll(sub) {
    const accounts = store.get().accounts;
    if (!Object.hasOwn(accounts, sub) || !Array.isArray(accounts[sub]?.tasks)) return;
    accounts[sub].tasks = [];
    delete accounts[sub].asking;
    store.save();
  }

  async function perform(acct, task, { mayRetry = false } = {}) {
    // Returns the activity line it logged: a scheduled task may log meanwhile,
    // so acct.activity[0] is not necessarily this task's line. With `mayRetry`,
    // a rate-limited question logs nothing and returns null: ask it again.
    const a = openTask(task).action;
    if (a.type === "remind") return log(acct, `Reminder: ${a.text}`, "remind");
    if (a.type === "note") {
      // Full: the new note is refused, never an old one silently erased. The
      // line keeps its text, as a scheduled task is gone once it has run.
      if (acct.notes.length >= MAX_NOTES) {
        return log(acct, `Not saved, you have ${MAX_NOTES} notes already. Delete one ("notes", then "delete note 1") and try again: ${a.text}`, "error");
      }
      const id = entryId();
      acct.notes.unshift({ id, at: now(), text: atRest.seal("note-text", id, a.text) });
      return log(acct, `Saved note: ${a.text}`, "note");
    }
    if (a.type === "ask") {
      const { answer, limited } = await askScalvs(a.text, subOf.get(acct));
      if (limited && mayRetry) return null;
      return log(acct, `SCALVS.ai — ${a.text}\n${answer}`, "ask");
    }
    return "";
  }

  /** Run every task that is due. Exposed for tests. */
  function tick() {
    // Passes may overlap: a pass picks its due tasks and advances their
    // schedules synchronously before it awaits anything, so a later pass
    // never runs the same task again, and a reminder that comes due while an
    // earlier pass waits on SCALVS.ai is not held up behind that question.
    return runDue();
  }
  // A failed save (disk full, file locked) must not stop due tasks from
  // running: they have already left the list, so they would be lost.
  const trySave = () => {
    try { store.save(); } catch (err) { console.error("[cndctr] couldn't save:", err?.message || err); }
  };

  // A scheduled question stays in its account's `asking` list until its answer
  // (or error) is logged. A one-off task has already left the task list by
  // then, so without this a restart while SCALVS.ai was answering lost the
  // question without a word.
  const answered = (acct, entry) => {
    const at = Array.isArray(acct.asking) ? acct.asking.indexOf(entry) : -1;
    if (at >= 0) acct.asking.splice(at, 1);
    if (!acct.asking?.length) delete acct.asking;
  };
  // At start-up, whatever is still listed was cut off: tell its owner. It is
  // not asked again, as no task runs twice.
  function reportUnanswered() {
    let changed = false;
    for (const acct of Object.values(store.get().accounts)) {
      if (!acct || typeof acct !== "object" || !Array.isArray(acct.asking)) continue;
      if (!Array.isArray(acct.activity)) acct.activity = [];
      for (const entry of [...acct.asking]) {
        let question;
        try { question = openText("task-text", entry.id, entry.text); } catch (err) {
          // Kept until the right key is back, like a sealed task.
          if (err?.code === "INF512_OPEN") { console.error("[cndctr] kept an unanswered question:", err.message); continue; }
        }
        if (typeof question === "string") {
          log(acct, `/CNDCTR/ restarted before SCALVS.ai answered, so ask again if you still need it: ${question}`, "error");
        }
        answered(acct, entry);
        changed = true;
      }
    }
    if (changed) trySave();
  }
  reportUnanswered();
  async function runDue() {
    const t = now();
    // Take every due task and advance its schedule first, all at once, and
    // save that: a slow action (or a crash during one) can't make a task run
    // twice, and nothing is cancelled half-way through being picked.
    const due = [];
    for (const [sub, acct] of Object.entries(store.get().accounts)) {
      if (!acct || typeof acct !== "object" || !Array.isArray(acct.tasks)) continue;
      subOf.set(acct, sub);
      // An account from an old store may lack the lists its actions write to:
      // without them the pass failed after due tasks had left everyone's list.
      // (account() repairs it too, but only once its owner opens the panel.)
      for (const key of ["notes", "activity"]) if (!Array.isArray(acct[key])) acct[key] = [];
      if (typeof acct.tz !== "string" || !validTimeZone(acct.tz)) acct.tz = "UTC";
      for (const task of [...acct.tasks]) {
        if (!task || typeof task !== "object") { acct.tasks = acct.tasks.filter(x => x !== task); continue; }
        if (task.next === null || !(task.next <= t)) continue;
        // Its text must open before it is taken: a one-off task leaves the
        // list when taken, so one the key can't open would be lost. It stays
        // due, untouched, until the right key is back.
        try { openTask(task); } catch (err) {
          if (err?.code === "INF512_OPEN") { console.error("[cndctr] skipped a due task:", err.message); continue; }
        }
        try {
          if (!task.action || typeof task.action.type !== "string") throw new Error("task has no readable action");
          task.next = task.schedule?.type === "once" ? null : nextRun(task.schedule, t, acct.tz);
        } catch (err) {
          // A damaged task (a hand-edited or old store) is dropped with a note
          // to its owner; it must not stop anyone else's tasks.
          acct.tasks = acct.tasks.filter(x => x !== task);
          console.error("[cndctr] dropped a damaged task:", err?.message || err);
          log(acct, "A scheduled task couldn't be read and was removed.", "error");
          continue;
        }
        if (task.next === null) acct.tasks = acct.tasks.filter(x => x !== task);
        const job = { acct, task };
        if (task.action.type === "ask") {
          job.entry = { id: task.id, text: task.action.text };
          if (!Array.isArray(acct.asking)) acct.asking = [];
          acct.asking.push(job.entry);
        }
        due.push(job);
      }
    }
    if (!due.length) return;
    trySave();
    // The tasks are already taken: one that fails to run (an account whose
    // notes or activity a hand-edited store made unusable) must not throw
    // the rest of this pass away with it.
    const attempt = async (acct, task, options) => {
      // Deleted while this pass was waiting on an earlier question.
      if (app.auth.isDeleted(subOf.get(acct))) return undefined;
      try {
        return await perform(acct, task, options);
      } catch (err) {
        console.error("[cndctr] a scheduled task failed:", err?.message || err);
        return undefined;
      }
    };
    // Reminders and notes first: they must not wait behind questions to
    // SCALVS.ai, which can take a minute or more each.
    for (const { acct, task } of due) if (task.action.type !== "ask") await attempt(acct, task);
    trySave();
    // Questions a few at a time, so one account's slow answer doesn't hold up
    // everyone else's, without flooding SCALVS.ai.
    let asks = due.filter(({ task }) => task.action.type === "ask");
    for (let round = 0; asks.length; round++) {
      // Their schedules have already moved on, so a rate-limited question
      // that isn't asked again here is never answered. The rest go first.
      const refused = [];
      const worker = async () => {
        for (let job = asks.shift(); job; job = asks.shift()) {
          if (await attempt(job.acct, job.task, { mayRetry: round < RATE_RETRIES }) === null) { refused.push(job); continue; }
          // Saved with its answer, not after the whole round: a restart while
          // another question waits must not lose this one.
          answered(job.acct, job.entry);
          trySave();
        }
      };
      await Promise.all(Array.from({ length: Math.min(ASK_CONCURRENCY, asks.length) }, worker));
      if (!refused.length) break;
      await new Promise(resolve => setTimeout(resolve, rateRetryMs));
      // A recurring task cancelled during the wait is not asked. (A one-off
      // left the list when it came due.)
      asks = [];
      for (const job of refused) {
        if (job.task.next === null || job.acct.tasks.includes(job.task)) asks.push(job);
        else answered(job.acct, job.entry);
      }
      if (!asks.length) trySave();
    }
  }

  const timer = tickMs ? setInterval(() => tick().catch(err => console.error("[cndctr]", err)), tickMs) : null;
  timer?.unref();

  // The task numbers each person last saw (the panel's list or "list"), so
  // "cancel 2" cancels the task shown as 2 even if a one-off task has run and
  // left the list since (which shifted every later number by one). In memory
  // only: after a restart, numbers are positions again.
  const shown = new WeakMap();                       // account -> [task id]
  const remember = acct => shown.set(acct, acct.tasks.map(t => t?.id));
  // The same for notes, newest first: a note saved since the person last typed
  // "notes" (by a scheduled task, say) shifts every position by one, and a
  // deletion can't be undone, so only the numbers they saw count. "notes" takes
  // the numbering; "notes 2" and on show older notes under that same numbering.
  const shownNotes = new WeakMap();                  // account -> {ids, seen: Set of numbers}

  const view = acct => (remember(acct), {
    tz: acct.tz,
    tasks: acct.tasks.map((t, i) => ({ n: i + 1, text: `${describeAction(openTask(t).action)} ${describeSchedule(t.schedule, acct.tz)}`,
                                       next: t.next })),
    activity: acct.activity.slice(0, 20).map(openActivityEntry),
  });

  // A person whose browser is now in another zone: "every day at 9" means 9
  // where they are, so recurring tasks move to the new local time straight
  // away (not one run later). One-off tasks keep their moment; a task already
  // due is left for the scheduler.
  function moveZone(acct, tz) {
    acct.tz = tz;
    const t = now();
    for (const task of Array.isArray(acct.tasks) ? acct.tasks : []) {
      if (!task || task.schedule?.type === "once" || !(task.next > t)) continue;
      try { task.next = nextRun(task.schedule, t, tz); } catch { /* damaged: the scheduler drops it */ }
    }
  }

  // `extra.hint` is set apart from the reply: the panel matches the reply against
  // the activity feed, so as not to show a reminder twice.
  async function run(acct, text, extra = {}) {
    const c = parseCommand(text, now(), acct.tz);
    if (c.kind === "help") return HELP;
    if (c.kind === "error") return c.message;
    if (c.kind === "list") {
      remember(acct);
      if (!acct.tasks.length) return "No scheduled tasks.";
      return acct.tasks.map((t, i) => `${i + 1}. ${describeAction(openTask(t).action)}, ${describeSchedule(t.schedule, acct.tz)}`).join("\n");
    }
    if (c.kind === "notes") {
      let list = shownNotes.get(acct);
      if (c.page === 1 || !list) shownNotes.set(acct, list = { ids: acct.notes.map(n => n.id), seen: new Set() });
      if (!list.ids.length) return "No notes yet.";
      const pages = Math.ceil(list.ids.length / NOTES_PAGE);
      if (c.page < 1 || c.page > pages) return `There's no page ${c.page} of notes. Type "notes" to see them.`;
      const byId = new Map(acct.notes.map(n => [n.id, n]));
      const lines = [];
      for (let i = (c.page - 1) * NOTES_PAGE; i < Math.min(c.page * NOTES_PAGE, list.ids.length); i++) {
        const note = byId.get(list.ids[i]);
        if (!note) continue;                          // deleted since it was numbered
        list.seen.add(i + 1);
        lines.push(`${i + 1}. ${openNoteEntry(note).text}`);
      }
      if (c.page < pages) lines.push(`Older notes: type "notes ${c.page + 1}".`);
      return lines.join("\n") || "Those notes were deleted.";
    }
    if (c.kind === "delete-note") {
      const list = shownNotes.get(acct);
      if (!list) return `Type "notes" first, so you can see which note is ${c.n}.`;
      const id = list.seen.has(c.n) ? list.ids[c.n - 1] : undefined;
      const at = id === undefined ? -1 : acct.notes.findIndex(n => n.id === id);
      if (at < 0) return `There's no note ${c.n}. Type "notes" to see them.`;
      const [note] = acct.notes.splice(at, 1);
      return `Deleted the note: ${openNoteEntry(note).text}`;
    }
    if (c.kind === "cancel") {
      const ids = shown.get(acct);
      const id = ids && ids[c.n - 1];
      const task = ids && id !== undefined ? acct.tasks.find(t => t.id === id)
                 : ids && c.n > ids.length ? undefined : acct.tasks[c.n - 1];
      if (!task) return `There's no task ${c.n}. Type "list" to see them.`;
      acct.tasks.splice(acct.tasks.indexOf(task), 1);
      remember(acct);
      return `Cancelled: ${describeAction(openTask(task).action)}.`;
    }
    // A task: run it now, or schedule it.
    const task = sealTaskAction({ id: randomToken(9), schedule: c.schedule, action: c.action, created: now(),
                                  next: c.schedule.type === "once" ? c.schedule.at : nextRun(c.schedule, now(), acct.tz) });
    if (c.schedule.type === "once" && c.schedule.at <= now()) {
      if (c.hint) extra.hint = c.hint;
      return perform(acct, task);
    }
    if (acct.tasks.length >= MAX_TASKS) return `You have ${MAX_TASKS} tasks already. Cancel one first.`;
    acct.tasks.push(task);
    return `Scheduled: I'll ${describeAction(c.action)} ${describeSchedule(c.schedule, acct.tz)}.`;
  }

  const app = createInfinitumApp({
    name: "cndctr", publicUrl, issuer, clientId: "cndctr", clientSecret, dataDir, frameAncestors,
    staticDir: path.join(HERE, "static"), fetchImpl, onAccountDeleted: cancelAll,
    routes: ({ auth }) => [
      { method: "GET", path: "/api/state", handler: (req, res, ctx) => {
        const user = auth.user(ctx);
        json(res, 200, user ? { user, ...view(account(user.sub)) } : { user: null });
      } },
      { method: "POST", path: "/api/command", handler: async (req, res, ctx) => {
        if (!String(req.headers["content-type"] || "").startsWith("application/json")) return json(res, 415, { error: "Send JSON." });
        const user = auth.user(ctx);
        if (!user) return json(res, 401, { error: "Sign in with Cumulus://ID to run commands." });
        // Errors are JSON with the reason: the panel shows `error`, and a
        // plain-text body left it with only "Request failed (413)".
        let body;
        try { body = await readBody(req); } catch (err) {
          if (!err.status || err.status >= 500) throw err;
          return json(res, err.status, { error: err.status === 413 ? "That command is too long." : "Send a JSON object." });
        }
        // Deleted while the body arrived: don't make the account again.
        if (!auth.user(ctx)) return json(res, 401, { error: "Sign in with Cumulus://ID to run commands." });
        const acct = account(user.sub);
        if (typeof body.tz === "string" && body.tz !== acct.tz && validTimeZone(body.tz)) moveZone(acct, body.tz);
        // Text only: String() of an object such as {"toString": 1} throws (a 500).
        const extra = {};
        const reply = await run(acct, typeof body.text === "string" ? body.text : "", extra);
        store.save();
        json(res, 200, { reply, ...extra, ...view(acct) });
      } },
    ],
  });
  return { ...app, tick, run, account, stop: () => timer && clearInterval(timer) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMain("cndctr", async () => {
    const port = Number(process.env.CNDCTR_PORT || 8402);
    const conductor = createConductor({
      publicUrl: process.env.CNDCTR_URL || `http://localhost:${port}`, issuer: process.env.CID_ISSUER || "http://localhost:8400",
      clientSecret: process.env.CNDCTR_CLIENT_SECRET, dataDir: process.env.CNDCTR_DATA || path.join(HERE, "data"),
      frameAncestors: process.env.FRAME_ANCESTORS || "'none'",
    });
    try {
      console.log(`/CNDCTR/ on port ${await listen(conductor.server, port)}`);
    } catch (err) {
      conductor.stop();             // the scheduler would otherwise keep the process alive
      throw err;
    }
  });
}
