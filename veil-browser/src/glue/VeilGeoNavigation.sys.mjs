/* Firefox wiring for VeilGeoBlock (patch 0008).
 *
 * Started by VeilBrowser.init(). Idle unless veil.geosite.extraBlocking is
 * true. When it is, geosite.dat is read from the profile's veil-geo folder
 * (or, failing that, from the veil-geo folder the build installs: GreD,
 * which is Contents/Resources on macOS and the binary's folder elsewhere),
 * checked
 * against the SHA-256 pinned in geo-lock.json, and top-level http(s)
 * navigations to hosts in the extra ad and tracker categories are cancelled
 * before the request is sent. Subresources are never touched, so web
 * content sees exactly what stock Tor Browser shows it.
 */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  GeoBlocker: "moz-src:///browser/components/veil/VeilGeoBlock.sys.mjs",
  PREF: "moz-src:///browser/components/veil/VeilGeoBlock.sys.mjs",
  GEOSITE_FILENAME: "moz-src:///browser/components/veil/VeilGeoBlock.sys.mjs",
  pinnedGeositeHash: "moz-src:///browser/components/veil/VeilGeoBlock.sys.mjs",
});

// geo-lock.json is copied into the component's chrome content by patch 0008.
const LOCK_URL = "chrome://browser/content/veil/geo/geo-lock.json";
const GEO_DIR = "veil-geo";
const MAX_BYTES = 32 * 1024 * 1024;
const STATUS_TOPIC = "veil-geo-block-status";

let blocker = null;

function readLock() {
  try {
    const xhr = new XMLHttpRequest();        // chrome:// is local
    xhr.open("GET", LOCK_URL, false);
    xhr.overrideMimeType("application/json");
    xhr.send();
    return JSON.parse(xhr.responseText);
  } catch {
    return null;
  }
}

function candidates() {
  const dirs = [];
  try {
    dirs.push(PathUtils.join(PathUtils.profileDir, GEO_DIR));
  } catch {}
  // tor-browser-build patch 0002 installs veil-geo/ in GreD. XCurProcD (the
  // binary's folder) is the same place except on macOS, where it is
  // Contents/MacOS; it stays as a fallback for hand-placed lists.
  for (const key of ["GreD", "XCurProcD"]) {
    try {
      const dir = PathUtils.join(Services.dirsvc.get(key, Ci.nsIFile).path, GEO_DIR);
      if (!dirs.includes(dir)) dirs.push(dir);
    } catch {}
  }
  return dirs.map(d => PathUtils.join(d, lazy.GEOSITE_FILENAME));
}

async function readList() {
  for (const path of candidates()) {
    try {
      const info = await IOUtils.stat(path);
      if (info.type !== "regular" || info.size > MAX_BYTES) continue;
      return await IOUtils.read(path);
    } catch {
      // Not there; try the next place.
    }
  }
  return null;
}

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
}

const requestObserver = {
  observe(subject) {
    if (!blocker) return;
    let channel;
    try {
      channel = subject.QueryInterface(Ci.nsIHttpChannel);
    } catch {
      return;
    }
    const info = channel.loadInfo;
    const topLevel = !!info &&
      info.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_DOCUMENT;
    if (!topLevel) return;
    if (blocker.check(channel.URI.spec, { topLevel }).block) {
      channel.cancel(Cr.NS_ERROR_BLOCKED_BY_POLICY);   // never sent; shows Firefox's blocked page
    }
  },
};

const prefObserver = {
  observe() {
    blocker?.refresh();
  },
};

export const VeilGeoNavigation = {
  init() {
    if (blocker) return;
    blocker = new lazy.GeoBlocker({
      readPref: () => Services.prefs.getBoolPref(lazy.PREF, false),
      readList,
      sha256,
      expectedSha256: lazy.pinnedGeositeHash(readLock()),
      onStatus: (status, detail) => Services.obs.notifyObservers(null, STATUS_TOPIC, detail ? `${status}: ${detail}` : status),
    });
    Services.prefs.addObserver(lazy.PREF, prefObserver);
    Services.obs.addObserver(requestObserver, "http-on-modify-request");
    blocker.refresh();
  },

  get status() {
    return blocker ? blocker.status : "off";
  },

  uninit() {
    if (!blocker) return;
    Services.prefs.removeObserver(lazy.PREF, prefObserver);
    Services.obs.removeObserver(requestObserver, "http-on-modify-request");
    blocker.reset();
    blocker = null;
  },
};
