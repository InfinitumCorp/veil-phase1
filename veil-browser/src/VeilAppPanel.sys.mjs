/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { Services } from "resource://gre/modules/Services.sys.mjs";

const lazy = {
  AppMenuButton: module.require("resource:///components/AppMenuButton.sys.mjs"),
  CustomizableUI: module.require("resource:///modules/CustomizableUI.sys.mjs"),
};

const VeilAppPanel = {
  _initialized: false,
  _panel: null,
  _appMenuButton: null,
  
  init() {
    if (this._initialized) {
      return;
    }
    
    this._appMenuButton = lazy.AppMenuButton;
    this._panel = document.getElementById("veil-app-panel");
    
    if (!this._panel) {
      this._createPanel();
    }
    
    this._initialized = true;
  },
  
  _createPanel() {
    const panel = document.createElement("panel")
      .setAttribute("id", "veil-app-panel")
      .setAttribute("type", "arrow")
      .setAttribute("class", "veil-panel")
      .setAttribute("role", "dialog");
    
    const vbox = document.createElement("vbox")
      .setAttribute("class", "veil-panel-content");
    
    const header = document.createElement("hbox")
      .setAttribute("class", "veil-panel-header");
    
    const title = document.createElement("label")
      .setAttribute("value", "VEIL Control Panel")
      .setAttribute("class", "veil-panel-title");
    
    header.appendChild(title);
    vbox.appendChild(header);
    
    const content = document.createElement("vbox")
      .setAttribute("class", "veil-panel-body");
    
    // Add status indicator
    const statusBox = document.createElement("hbox")
      .setAttribute("class", "veil-status-box");
    
    const statusIcon = document.createElement("image")
      .setAttribute("id", "veil-status-icon")
      .setAttribute("class", "veil-status-icon");
    
    const statusLabel = document.createElement("label")
      .setAttribute("id", "veil-status-label")
      .setAttribute("value", "Initializing...");
    
    statusBox.appendChild(statusIcon);
    statusBox.appendChild(statusLabel);
    content.appendChild(statusBox);
    
    // Add network status
    const networkBox = document.createElement("hbox")
      .setAttribute("class", "veil-network-box");
    
    const networkLabel = document.createElement("label")
      .setAttribute("value", "Network Status:");
    
    const networkStatus = document.createElement("label")
      .setAttribute("id", "veil-network-status")
      .setAttribute("value", "Checking...");
    
    networkBox.appendChild(networkLabel);
    networkBox.appendChild(networkStatus);
    content.appendChild(networkBox);
    
    vbox.appendChild(content);
    panel.appendChild(vbox);
    
    document.getElementById("mainPopupSet").appendChild(panel);
  },
  
  showPanel() {
    this.init();
    
    if (!this._panel) {
      this._createPanel();
    }
    
    this._panel.openPopup();
    this._updateStatus();
  },
  
  hidePanel() {
    if (this._panel) {
      this._panel.hidePopup();
    }
  },
  
  _updateStatus() {
    const statusIcon = document.getElementById("veil-status-icon");
    const statusLabel = document.getElementById("veil-status-label");
    const networkStatus = document.getElementById("veil-network-status");
    
    if (!statusIcon || !statusLabel || !networkStatus) {
      return;
    }
    
    // Check if Tor is active
    const torActive = Services.prefs.getBoolPref("veil.tor.active", false);
    
    if (torActive) {
      statusIcon.setAttribute("src", "chrome://veil/skin/icons/tor-active.svg");
      statusLabel.setAttribute("value", "Tor Active");
      networkStatus.setAttribute("value", "Traffic routed through Tor");
    } else {
      statusIcon.setAttribute("src", "chrome://veil/skin/icons/tor-inactive.svg");
      statusLabel.setAttribute("value", "Tor Inactive");
      networkStatus.setAttribute("value", "Direct connection");
    }
  },
};

VeilAppPanel.init();

export default VeilAppPanel;
