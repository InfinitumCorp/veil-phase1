// Shared front-end helpers for Infinitum apps in VEIL's side panel.
"use strict";

const Infinitum = (() => {
  /** A request typed in VEIL's address bar arrives as #prompt=... (never sent to a server). */
  function takePrompt() {
    const prompt = readPrompt();
    // A link on another site must not run commands as the signed-in person.
    return openedByAnotherSite() ? "" : prompt;
  }

  /** The server marks a page that another site opened or linked to. */
  function openedByAnotherSite() {
    try {
      if (document.documentElement.hasAttribute("data-cross-site")) return true;
    } catch { /* no document: the timing entry below still says */ }
    try {
      return performance.getEntriesByType("navigation")[0].serverTiming.some(t => t.name === "cross-site");
    } catch {
      return false;
    }
  }

  function readPrompt() {
    const m = /^#prompt=(.*)$/.exec(location.hash);
    if (!m) return "";
    history.replaceState(null, "", location.pathname + location.search);
    try { return decodeURIComponent(m[1]).slice(0, 2000); } catch { return ""; }
  }

  /**
   * A request typed in the address bar while the app is already open in the
   * panel: VEIL loads the same address with a new #prompt=..., which only
   * changes the fragment, so the page isn't reloaded and takePrompt() at
   * start-up never sees it. fn gets each such prompt.
   */
  function onNewPrompt(fn) {
    // A later change comes from VEIL itself: another site that opened this
    // page lost its handle on it when the page loaded.
    window.addEventListener("hashchange", () => {
      const prompt = readPrompt();
      if (prompt) fn(prompt);
    });
  }

  /** Sign in with Cumulus://ID right in the panel; it comes back here signed in. */
  function signIn() {
    location.href = "/auth/login";
  }
  window.addEventListener("message", e => {
    if (e.origin === location.origin && e.data && e.data.type === "infinitum:signed-in") location.reload();
  });
  try {
    new BroadcastChannel("infinitum-auth").onmessage = e => {
      if (e.data && e.data.type === "infinitum:signed-in") location.reload();
    };
  } catch { /* old browser: the message above still works */ }

  async function api(path, body) {
    const r = await fetch(path, body === undefined
      ? { credentials: "same-origin" }
      : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
    return data;
  }

  /** Header: "Sign in" button, or the user's name and "Sign out". */
  function renderWho(el, user) {
    el.replaceChildren();
    if (user) {
      const name = document.createElement("span");
      name.className = "who";
      name.textContent = user.name || user.email;
      const out = document.createElement("a");
      out.className = "link-button";
      out.href = "/auth/logout";
      out.textContent = "Sign out";
      el.append(name, out);
    } else {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "link-button";
      b.textContent = "Sign in with Cumulus://ID";
      b.addEventListener("click", signIn);
      el.append(b);
    }
  }

  function bubble(feed, kind, text) {
    feed.querySelector(".empty")?.remove();
    const d = document.createElement("div");
    d.className = `msg ${kind}`;
    d.textContent = text;
    feed.append(d);
    feed.scrollTop = feed.scrollHeight;
    return d;
  }

  /**
   * Enter sends, Shift+Enter adds a line; the box grows with its text.
   * onSend may return false (not a promise) to decline the text, for example
   * while an answer is still coming: the text then stays in the box.
   */
  function composer(form, textarea, onSend) {
    const button = form.querySelector(".send");
    const sync = () => {
      button.disabled = !textarea.value.trim();
      textarea.style.height = "auto";
      textarea.style.height = Math.min(textarea.scrollHeight, 140) + "px";
    };
    textarea.addEventListener("input", sync);
    textarea.addEventListener("keydown", e => {
      // Enter that confirms an input-method candidate (Chinese, Japanese,
      // Korean...) is part of typing, not a send.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    });
    form.addEventListener("submit", e => {
      e.preventDefault();
      const text = textarea.value.trim();
      if (!text) return;
      textarea.value = "";
      sync();
      if (onSend(text) === false) {
        textarea.value = text;
        sync();
      }
    });
    sync();
  }

  return { takePrompt, onNewPrompt, signIn, api, renderWho, bubble, composer };
})();
