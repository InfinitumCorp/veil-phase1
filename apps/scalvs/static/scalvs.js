"use strict";
(async () => {
  const feed = document.getElementById("feed");
  const history = [];               // this conversation, in this page only
  let busy = false;
  let queued = null;                // a prompt from the address bar that came while busy

  // The server reads only the last 20 messages, 4000 characters each, and
  // takes at most 64 KiB. Sending the whole conversation would, after enough
  // long answers, be refused as "too long" on every question from then on.
  const MAX_MESSAGES = 20, MAX_CHARS = 4000, MAX_BYTES = 60 * 1024;
  const size = messages => new TextEncoder().encode(JSON.stringify({ messages })).length;
  // A cut must not leave half of an emoji (a lone surrogate) behind.
  const head = (text, n) => text.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");
  const tail = (text, n) => text.slice(-n).replace(/^[\uDC00-\uDFFF]/, "");
  // A long answer keeps its start and its end: "continue" has to see where
  // it stopped, which the first 4000 characters alone don't show.
  const GAP = "\n[…]\n", HEAD_CHARS = 1500;
  function fit({ role, content }) {
    if (content.length <= MAX_CHARS) return content;
    if (role !== "assistant") return head(content, MAX_CHARS);
    return head(content, HEAD_CHARS) + GAP + tail(content, MAX_CHARS - HEAD_CHARS - GAP.length);
  }
  function recent() {
    const messages = history.slice(-MAX_MESSAGES).map(m => ({ role: m.role, content: fit(m) }));
    while (messages.length > 1 && (messages[0].role !== "user" || size(messages) > MAX_BYTES)) messages.shift();
    return messages;
  }

  async function ask(text) {
    if (busy) return;
    busy = true;
    Infinitum.bubble(feed, "user", text);
    history.push({ role: "user", content: text });
    // The server reads only the first 4000 characters of a message; say so
    // instead of answering a cut question as if it were whole.
    if (text.length > MAX_CHARS) Infinitum.bubble(feed, "notice", `Your question is ${text.length} characters long. SCALVS.ai reads only the first ${MAX_CHARS}.`);
    const waiting = Infinitum.bubble(feed, "app", "Thinking…");
    waiting.classList.add("thinking");
    try {
      const r = await Infinitum.api("/api/ask", { messages: recent() });
      waiting.remove();
      if (r.notice) {
        Infinitum.bubble(feed, "notice", r.notice);
        history.pop();
      } else {
        Infinitum.bubble(feed, "app", r.reply);
        history.push({ role: "assistant", content: r.reply });
      }
    } catch (err) {
      waiting.remove();
      Infinitum.bubble(feed, "app error", err.message);
      history.pop();
    } finally {
      busy = false;
      if (queued) { const next = queued; queued = null; ask(next); }
    }
  }

  // While an answer is coming, a new question stays in the box instead of
  // being cleared and dropped.
  Infinitum.composer(document.getElementById("ask"), document.getElementById("q"), text => {
    if (busy) return false;
    ask(text);
    return true;
  });
  Infinitum.api("/api/me").then(({ user }) => Infinitum.renderWho(document.getElementById("who"), user)).catch(() => {});

  const prompt = Infinitum.takePrompt();      // from "@scalvs …" in the address bar
  if (prompt) ask(prompt);
  // "@scalvs …" again while SCALVS.ai is open: asked now, or after the answer that is coming.
  Infinitum.onNewPrompt(text => { if (busy) queued = text; else ask(text); });
})();
