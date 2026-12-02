/* Chrome's internal addresses in Firefox's urlbar (patch 0011).
 *
 * chrome://settings, chrome://history, chrome://extensions and the other
 * well-known Chrome names open the matching VEIL page (VeilChromeAddress has
 * the list). Names VEIL deliberately lacks (passwords, sync, profiles, the Web
 * Store) show a one-line reason and open nothing.
 *
 * Privacy: while such an address is typed this provider has the highest
 * priority, so nothing typed reaches search suggestions, history matching or
 * the search engine, and nothing is added to history.
 *
 * Same provider API as VeilUrlbarProvider (Firefox ESR 153).
 */
import {
  UrlbarProvider,
  UrlbarUtils,
} from "moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs";
import * as VeilChromeAddress from "moz-src:///browser/components/veil/VeilChromeAddress.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  UrlbarResult: "chrome://browser/content/urlbar/UrlbarResult.mjs",
});

const DYNAMIC_TYPE = "veilChromeAddress";
const PRIORITY = 99; // just under the app commands (100), above everything else

const VIEW_TEMPLATE = {
  attributes: { selectable: true },
  children: [
    { name: "label", tag: "span", attributes: { class: "urlbarView-title" } },
  ],
};

export class VeilChromeUrlbarProvider extends UrlbarProvider {
  get name() {
    return "VeilChromeAddress";
  }

  get type() {
    return UrlbarUtils.PROVIDER_TYPE.HEURISTIC;
  }

  #suggestion(queryContext) {
    if (queryContext.sapName && queryContext.sapName != "urlbar") {
      return null;
    }
    return VeilChromeAddress.suggestion(queryContext.searchString);
  }

  async isActive(queryContext) {
    return !!this.#suggestion(queryContext);
  }

  getPriority(queryContext) {
    return this.#suggestion(queryContext) ? PRIORITY : 0;
  }

  async startQuery(queryContext, addCallback) {
    const s = this.#suggestion(queryContext);
    if (!s) {
      return;
    }
    addCallback(this, new lazy.UrlbarResult({
      type: UrlbarUtils.RESULT_TYPE.DYNAMIC,
      source: UrlbarUtils.RESULT_SOURCE.OTHER_LOCAL,
      heuristic: true,
      suggestedIndex: 0,
      payload: { dynamicType: DYNAMIC_TYPE, label: s.label, input: queryContext.searchString },
    }));
  }

  getViewTemplate(_result) {
    return VIEW_TEMPLATE;
  }

  getViewUpdate(result) {
    return { label: { textContent: result.payload.label } };
  }

  onEngagement(queryContext, controller, details) {
    const { result } = details;
    if (result?.providerName != this.name) {
      return;
    }
    const win = controller.browserWindow;
    VeilChromeAddress.run(
      result.payload.input,
      url => { win.gBrowser.selectedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); },
      pane => win.PlacesCommandHook.showPlacesOrganizer(pane)
    );
    controller.view.close();
    controller.input.handleRevert();
  }
}
