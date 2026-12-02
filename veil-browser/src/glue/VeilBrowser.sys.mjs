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
 *  - start VeilGeoNavigation, idle unless veil.geosite.extraBlocking is true;
 *  - make Google the only search engine (VeilSearch, patch 0010);
 *  - give each window its side panel and a VeilAppPanel driving it;
 *  - keep the address bar's "Anonymous" chip in step with sign-in;
 *  - run Cumulus://ID sign-in, catching the redirect before it is sent;
 *  - forget everything VEIL keeps (sign-in, panels) on New Identity.
 *  - (patch 0009) send usage to Infinitum HRVST while signed in (VeilHRVST.sys.mjs).
 */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  VeilAnonymityGuard: "moz-src:///browser/components/veil/VeilAnonymityGuard.sys.mjs",
  VeilVpn: "moz-src:///browser/components/veil/VeilVpn.sys.mjs",
  VeilGeoNavigation: "moz-src:///browser/components/veil/VeilGeoNavigation.sys.mjs",
  VeilSearch: "moz-src:///browser/components/veil/VeilSearch.sys.mjs",
  AppPanel: "moz-src:///browser/components/veil/VeilAppPanel.sys.mjs",
  CumulusID: "moz-src:///browser/components/veil/VeilCumulusID.sys.mjs",
  VeilSignIn: "moz-src:///browser/components/veil/VeilSignIn.sys.mjs",
  createSidePanel: "moz-src:///browser/components/veil/VeilSidePanel.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs", // hrvst
  HRVSTUsage: "moz-src:///browser/components/veil/VeilHRVST.sys.mjs",
});

// Verified and written into the tree at build time by registry_tool.py build.
const REGISTRY_URL = "chrome://browser/content/veil/generated/registry.json";
// Tor Browser's NewIdentityButton announces New Identity on this topic.
const NEW_IDENTITY_TOPIC = "new-identity-requested";

const panels = new WeakMap();      // window -> AppPanel
let registry = { apps: [] };
let cumulusId = null;
let hrvst = null; // HRVST usage, idle until the registry names an endpoint and someone signs in

function loadRegistry() {
  const xhr = new XMLHttpRequest();          // chrome:// is local and synchronous-safe at startup
  xhr.open("GET", REGISTRY_URL, false);
  xhr.overrideMimeType("application/json");
  xhr.send();
  return JSON.parse(xhr.responseText);
}

/** Catch the Cumulus://ID redirect before the request leaves the browser. */
const redirectObserver = {
  observe(subject) {
    if (!cumulusId || !cumulusId.enabled) return;
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    const url = channel.URI.spec;
    if (!cumulusId.isRedirect(url)) return;
    channel.cancel(Cr.NS_BINDING_ABORTED);    // the code never goes to any server
    const browser = channel.loadInfo?.browsingContext?.top?.embedderElement;
    const win = browser?.ownerGlobal;
    const tab = win?.gBrowser?.getTabForBrowser(browser);
    if (tab) win.gBrowser.removeTab(tab);
    lazy.VeilSignIn.finish({ cumulusId, address: url, setTimer: lazy.setTimeout })
      .then(() => { hrvst?.beginSession(); hrvst?.track("sign_in"); })
      .catch(err => {
        hrvst?.forget();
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
    lazy.VeilAnonymityGuard.init();
    lazy.VeilVpn.init();
    lazy.VeilGeoNavigation.init();
    lazy.VeilSearch.init(); // Google is the only search engine (patch 0010)
    cumulusId = new lazy.CumulusID({
      registry,
      openTab: (url, opts) => {
        const win = Services.wm.getMostRecentBrowserWindow();
        win.gBrowser.selectedTab = win.gBrowser.addTrustedTab(url, opts);
      },
      // The parent process's fetch goes through Tor like everything else.
      fetch: (url, init) => fetch(url, init),
    });
    hrvst = new lazy.HRVSTUsage({ registry, fetch: (url, init) => fetch(url, init), token: () => (cumulusId?.signedIn() ? cumulusId.session.accessToken : null), setTimer: lazy.setTimeout, clearTimer: lazy.clearTimeout });
    Services.obs.addObserver(redirectObserver, "http-on-modify-request");
    Services.obs.addObserver(() => this.onNewIdentity(), NEW_IDENTITY_TOPIC);
  },

  onWindowLoaded(win) {
    let appPanel;
    const side = lazy.createSidePanel(win, {
      onClose: () => {
        if (appPanel.openId) hrvst?.track("panel_close", { app: appPanel.openId });
        appPanel.close();
      },
      onOpenInTab: () => {
        const app = registry.apps.find(a => a.id === appPanel.openId);
        appPanel.close();
        if (app) win.gBrowser.selectedTab = win.gBrowser.addTrustedTab(app.url);
      },
      onResize: px => appPanel.resize(px),
    });
    appPanel = new lazy.AppPanel({ registry, panel: side });
    win.gBrowser.tabContainer?.addEventListener("TabOpen", () => hrvst?.track("new_tab", { tabs: win.gBrowser.tabs.length }));
    // TabClose fires while the closing tab is still counted. New Identity ends the session first, so its closes are not sent (hrvst).
    win.gBrowser.tabContainer?.addEventListener("TabClose", () => hrvst?.track("close_tab", { tabs: win.gBrowser.tabs.length - 1 }));
    panels.set(win, appPanel);

    // The "Anonymous" chip: anonymous unless signed in to Cumulus://ID.
    const chip = win.document.getElementById("veil-anonymous-chip");
    if (chip) {
      const unsubscribe = lazy.VeilSignIn.subscribe(account => {
        chip.textContent = account.signedIn ? "Signed in" : "Anonymous";
        chip.toggleAttribute("signed-in", account.signedIn);
      });
      win.addEventListener("unload", unsubscribe, { once: true });
    }
  },

  appPanelFor(win) {
    return panels.get(win);
  },

  cumulusId() {
    return cumulusId;
  },
  /** Record one VEIL action for HRVST: a name and small props, never an address or typed text. */
  hrvstTrack(name, props) { hrvst?.track(name, props); },

  onNewIdentity() {
    hrvst?.forget(); // nothing about this identity is sent after it ends
    for (const win of Services.wm.getEnumerator("navigator:browser")) panels.get(win)?.onNewIdentity();
    lazy.VeilSignIn.onNewIdentity(cumulusId);
    lazy.VeilVpn.onNewIdentity();
  },
};
