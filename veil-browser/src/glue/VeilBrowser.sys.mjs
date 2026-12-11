/* VEIL browser hub: wires VEIL's modules into Tor Browser (patches 0002-0006).
 *
 * Called from Tor Browser (patch 0002):
 *   VeilBrowser.init()               BrowserGlue._beforeUIStartup, before any window
 *   VeilBrowser.onWindowLoaded(win)  browser-init.js onLoad, for each browser window
 *
 * The address-bar provider for @scalvs / @cndctr is registered by Firefox's
 * own provider list (UrlbarProvidersManager, patch 0006), not from here.
 *
 * Responsibilities:
 *  - load the signed app registry bundled with the browser;
 *  - start the anonymity guard (fail closed if Tor settings are weakened);
 *  - start VeilVpn, which stays idle unless veil.vpn.enabled is true;
 *  - give each window its side panel and a VeilAppPanel driving it;
 *  - keep the address bar's "Anonymous" chip in step with sign-in;
 *  - run Cumulus://ID sign-in, catching the redirect before it is sent;
 *  - forget everything VEIL keeps (sign-in, panels) on New Identity.
 */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  VeilAnonymityGuard: "moz-src:///browser/components/veil/VeilAnonymityGuard.sys.mjs",
  VeilVpn: "moz-src:///browser/components/veil/VeilVpn.sys.mjs",
  AppPanel: "moz-src:///browser/components/veil/VeilAppPanel.sys.mjs",
  appEntry: "moz-src:///browser/components/veil/VeilAppPanel.sys.mjs",
  CumulusID: "moz-src:///browser/components/veil/VeilCumulusID.sys.mjs",
  VeilSignIn: "moz-src:///browser/components/veil/VeilSignIn.sys.mjs",
  createSidePanel: "moz-src:///browser/components/veil/VeilSidePanel.sys.mjs",
});

// Verified and written into the tree at build time by registry_tool.py build.
const REGISTRY_URL = "chrome://browser/content/veil/generated/registry.json";
// Tor Browser's NewIdentityButton announces New Identity on this topic.
const NEW_IDENTITY_TOPIC = "new-identity-requested";

const panels = new WeakMap();      // window -> AppPanel
let registry = { apps: [] };
let cumulusId = null;

// Never throws: a missing or damaged registry must not stop init() before the
// protections it starts. VEIL then runs with no apps and says so in the console.
function loadRegistry() {
  try {
    const xhr = new XMLHttpRequest();        // chrome:// is local and synchronous-safe at startup
    xhr.open("GET", REGISTRY_URL, false);
    xhr.overrideMimeType("application/json");
    xhr.send();
    const parsed = JSON.parse(xhr.responseText);
    if (!Array.isArray(parsed?.apps)) throw new Error("registry has no apps list");
    return parsed;
  } catch (err) {
    console.error("VEIL: app registry not loaded; running without apps.", err);
    return { apps: [] };
  }
}

/** Catch the Cumulus://ID redirect before the request leaves the browser. */
const redirectObserver = {
  observe(subject) {
    if (!cumulusId || !cumulusId.enabled) return;
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    const url = channel.URI.spec;
    if (!cumulusId.isRedirect(url)) return;
    channel.cancel(Cr.NS_BINDING_ABORTED);    // the code never goes to any server
    // Only a tab's own navigation is a sign-in redirect. A page that loads the
    // address as an image, script or frame must not finish (or spoil) a
    // sign-in, and must not get its tab closed.
    if (channel.loadInfo?.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
    const browser = channel.loadInfo?.browsingContext?.top?.embedderElement;
    const win = browser?.ownerGlobal;
    const tab = win?.gBrowser?.getTabForBrowser(browser);
    if (tab) win.gBrowser.removeTab(tab);
    lazy.VeilSignIn.finish({ cumulusId, address: url }).catch(err => {
      Services.obs.notifyObservers(null, "veil-sign-in-failed", err.message);
    });
  },
};

export const VeilBrowser = {
  get registry() {
    return registry;
  },

  init() {
    registry = loadRegistry();
    // First: New Identity must always reach VEIL's own state (panels,
    // sign-in, VPN), even if a later startup step fails.
    Services.obs.addObserver(() => this.onNewIdentity(), NEW_IDENTITY_TOPIC);
    lazy.VeilAnonymityGuard.init();
    lazy.VeilVpn.init();
    // A sign-in setup the browser can't use leaves sign-in off; it must not
    // stop the rest of VEIL from starting.
    try {
      cumulusId = new lazy.CumulusID({
        registry,
        openTab: (url, opts) => {
          const win = Services.wm.getMostRecentBrowserWindow();
          win.gBrowser.selectedTab = win.gBrowser.addTrustedTab(url, opts);
        },
        // The parent process's fetch goes through Tor like everything else.
        fetch: (url, init) => fetch(url, init),
      });
    } catch (err) {
      cumulusId = null;
      console.error("VEIL: Cumulus://ID sign-in is not available in this build.", err);
    }
    Services.obs.addObserver(redirectObserver, "http-on-modify-request");
  },

  onWindowLoaded(win) {
    let appPanel;
    const side = lazy.createSidePanel(win, {
      onClose: () => appPanel.close(),
      onOpenInTab: () => {
        // The same checked address the panel loads (https, no credentials):
        // a trusted tab must never open an unchecked registry value.
        let entry = null;
        try {
          entry = lazy.appEntry(registry, appPanel.openId);
        } catch (err) {
          console.error("VEIL: app can't be opened in a tab.", err);
        }
        appPanel.close();
        if (entry) win.gBrowser.selectedTab = win.gBrowser.addTrustedTab(entry.url);
      },
      onResize: px => appPanel.resize(px),
    });
    appPanel = new lazy.AppPanel({ registry, panel: side });
    panels.set(win, appPanel);

    // The "Anonymous" chip: anonymous unless signed in to Cumulus://ID.
    const chip = win.document.getElementById("veil-anonymous-chip");
    if (chip) {
      // VeilSignIn always sends an object; only signedIn says who is signed in.
      const show = account => {
        const signedIn = account?.signedIn === true;
        chip.textContent = signedIn ? "Signed in" : "Anonymous";
        chip.toggleAttribute("signed-in", signedIn);
      };
      const unsubscribe = lazy.VeilSignIn.subscribe(show);
      // subscribe() only reports changes: a window opened after signing in
      // would otherwise say "Anonymous".
      show(lazy.VeilSignIn.account?.());
      win.addEventListener("unload", unsubscribe, { once: true });
    }
  },

  appPanelFor(win) {
    return panels.get(win);
  },

  cumulusId() {
    return cumulusId;
  },

  /** Every step runs even if an earlier one throws: one broken window must
   * not leave the user signed in or the VPN session in place. */
  onNewIdentity() {
    const step = (what, fn) => {
      try {
        fn();
      } catch (err) {
        console.error(`VEIL: New Identity could not reset ${what}.`, err);
      }
    };
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      step("an app panel", () => panels.get(win)?.onNewIdentity());
    }
    step("sign-in", () => lazy.VeilSignIn.onNewIdentity(cumulusId));
    step("the VPN", () => lazy.VeilVpn.onNewIdentity());
  },
};
