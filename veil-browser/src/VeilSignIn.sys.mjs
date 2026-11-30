/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { Services } from "resource://gre/modules/Services.sys.mjs";

const lazy = {
  RemotePageChild: module.require("resource:///modules/remotepagemanager/RemotePageChild.sys.mjs"),
  RemotePageAccessManager: module.require("resource:///modules/remotepagemanager/RemotePageAccessManager.sys.mjs"),
};

const BROWSER_DELAY_MS = 500;

export class VeilSignIn {
  static get registeredPages() {
    return ["veil-home"];
  }

  static get messages() {
    return [
      "VeilSignIn:Init",
      "VeilSignIn:Login",
      "VeilSignIn:Logout",
      "VeilSignIn:Status",
    ];
  }

  static get chromeHandles() {
    return ["veil-signin"];
  }

  static get remotePageAccessManager() {
    return {
      "veil-signin": {
        messages: [
          "VeilSignIn:Init",
          "VeilSignIn:Login",
          "VeilSignIn:Logout",
          "VeilSignIn:Status",
        ],
      },
    };
  }

  static get browserChromeHandles() {
    return ["veil-signin"];
  }

  static get browserChromeMessages() {
    return [
      "VeilSignIn:Login",
      "VeilSignIn:Logout",
    ];
  }

  static get browserChromeHandlers() {
    return {
      "veil-signin": {
        messages: [
          "VeilSignIn:Login",
          "VeilSignIn:Logout",
        ],
        handler: (msg) => {
          switch (msg.name) {
            case "VeilSignIn:Login":
              this.handleLogin(msg.data);
              break;
            case "VeilSignIn:Logout":
              this.handleLogout(msg.data);
              break;
          }
        },
      },
    };
  }

  static handleLogin(data) {
    // TODO: Implement Cumulus://ID login flow
    console.log("VeilSignIn: Login requested", data);
  }

  static handleLogout(data) {
    // TODO: Implement logout flow
    console.log("VeilSignIn: Logout requested", data);
  }

  static async init() {
    // Register the sign-in page
    const { RemotePageChild } = lazy;
    const { RemotePageAccessManager } = lazy;

    RemotePageChild.registerRemotePage({
      uri: "veil-home",
      remoteType: "privileged",
      remoteSubframes: false,
    });

    RemotePageAccessManager.registerAccessManager({
      "veil-home": {
        messages: [
          "VeilSignIn:Init",
          "VeilSignIn:Login",
          "VeilSignIn:Logout",
          "VeilSignIn:Status",
        ],
      },
    });

    // Set up browser chrome handlers
    const { browserChromeHandles, browserChromeMessages, browserChromeHandlers } = this;
    for (const handle of browserChromeHandles) {
      for (const message of browserChromeMessages) {
        Services.obs.addObserver(browserChromeHandlers[handle].handler, message);
      }
    }

    console.log("VeilSignIn initialized");
  }

  static async shutdown() {
    // Unregister the sign-in page
    const { RemotePageChild } = lazy;
    RemotePageChild.unregisterRemotePage("veil-home");

    // Clean up observers
    const { browserChromeHandles, browserChromeMessages, browserChromeHandlers } = this;
    for (const handle of browserChromeHandles) {
      for (const message of browserChromeMessages) {
        Services.obs.removeObserver(browserChromeHandlers[handle].handler, message);
      }
    }

    console.log("VeilSignIn shutdown");
  }
}

VeilSignIn.init().catch(console.error);

export default VeilSignIn;
