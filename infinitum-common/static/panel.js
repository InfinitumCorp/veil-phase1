// Shared front-end helpers for Infinitum apps in VEIL's side panel.
"use strict";

const Infinitum = (() => {
  /** A request typed in VEIL's address bar arrives as #prompt=... (never sent to a server). */
  function takePrompt() {
    const m = /^#prompt=(.*)$/.exec(location.hash);
    if (!m) return "";
    history.replaceState(null, "", location.pathname + location.search);
    try { return decodeURIComponent(m[1]).slice(0, 2000); } catch { return ""; }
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

  /** Enter sends, Shift+Enter adds a line; the box grows with its text. */
  function composer(form, textarea, onSend) {
    const button = form.querySelector(".send");
    const sync = () => {
      button.disabled = !textarea.value.trim();
      textarea.style.height = "auto";
      textarea.style.height = Math.min(textarea.scrollHeight, 140) + "px";
    };
    textarea.addEventListener("input", sync);
    textarea.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    });
    form.addEventListener("submit", e => {
      e.preventDefault();
      const text = textarea.value.trim();
      if (!text) return;
      textarea.value = "";
      sync();
      onSend(text);
    });
    sync();
  }

  /**
   * Usage for Infinitum HRVST, with HRVST's official collector
   * (/static/common/hrvst-usage.js, copied unchanged from HRVST). The server
   * says where HRVST is and hands over the signed-in person's own Cumulus://ID
   * token; with no HRVST configured, or nobody signed in, nothing is sent.
   * Only an action name and ok/status/source go out: never a question, a
   * command, an answer or a name. The queue stays in memory (storage: null):
   * VEIL leaves no usage on the device, so New Identity or closing the browser
   * drops whatever was not yet sent.
   */
  const usage = (() => {
    let tracker = null;
    let settled = false;
    const early = [];
    fetch("/api/usage", { credentials: "same-origin" })
      .then(r => (r.ok ? r.json() : { app: null }))
      .then(cfg => {
        if (!cfg || !cfg.app || !cfg.token || !window.HRVSTUsage) return;
        const { token, exp } = cfg;
        tracker = window.HRVSTUsage.init({ app: cfg.app, endpoint: cfg.endpoint, storage: null,
                                           token: () => (Date.now() < exp ? token : null) });
        for (const [name, props] of early) tracker.track(name, props);
      })
      .catch(() => {})
      .finally(() => { settled = true; early.length = 0; });
    return {
      track(name, props) {
        if (tracker) tracker.track(name, props);
        else if (!settled && early.length < 20) early.push([name, props]);
      },
    };
  })();
  // app.open is in HRVST's event catalog: platform must be web, android, ios
  // or desktop, or HRVST drops the event. The panel is a web page.
  usage.track("app.open", { platform: "web" });

  return { takePrompt, signIn, api, renderWho, bubble, composer, usage };
})();
