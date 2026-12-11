import Foundation

public enum LeakBlock {
    /// Runs in the page before other scripts. It disables WebRTC, which can
    /// reveal a local address, and drops DNS prefetch hints. It does not
    /// itself open a connection.
    ///
    /// The same is done to every same-origin child frame the page can reach
    /// (an about:blank, srcdoc or javascript: iframe): WebKit may not run
    /// user scripts there, and such a frame's window would otherwise hand the
    /// page a working RTCPeerConnection. A frame is sealed when the page asks
    /// for its contentWindow or contentDocument and after every DOM insertion
    /// (which covers window[0] / frames[0]). Cross-origin frames load a real
    /// document and get this script themselves.
    public static let userScript = """
    (function () {
      var sealed = typeof WeakSet === "function" ? new WeakSet() : null;
      var names = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCDataChannel", "RTCIceCandidate", "RTCSessionDescription"];
      var hints = 'link[rel~="dns-prefetch"],link[rel~="preconnect"]';
      function reject() { return Promise.reject(new Error("blocked")); }
      function Blocked() { throw new Error("blocked"); }
      function strip(node) {
        if (!node) return;
        // A hint added on its own is the added node itself, which
        // querySelectorAll (descendants only) would not find.
        if (node.matches && node.matches(hints)) {
          if (node.parentNode) node.parentNode.removeChild(node);
          return;
        }
        if (!node.querySelectorAll) return;
        var links = node.querySelectorAll(hints);
        for (var j = 0; j < links.length; j++) {
          if (links[j].parentNode) links[j].parentNode.removeChild(links[j]);
        }
      }
      function sweep(win) {
        try {
          for (var i = 0; i < win.length; i++) seal(win[i]);
        } catch (e) {}
      }
      function wrapGetter(proto, prop, toWindow) {
        var d = proto && Object.getOwnPropertyDescriptor(proto, prop);
        if (!d || typeof d.get !== "function" || !d.configurable) return;
        var get = d.get;
        try {
          Object.defineProperty(proto, prop, {
            configurable: true, enumerable: d.enumerable, set: d.set,
            get: function () {
              var value = get.call(this);
              seal(toWindow(value));
              return value;
            }
          });
        } catch (e) {}
      }
      function sweepAfter(win, proto, method) {
        var original = proto && proto[method];
        if (typeof original !== "function") return;
        try {
          proto[method] = function () {
            try {
              return original.apply(this, arguments);
            } finally {
              sweep(win);
            }
          };
        } catch (e) {}
      }
      function sweepAfterSet(win, proto, prop) {
        var d = proto && Object.getOwnPropertyDescriptor(proto, prop);
        if (!d || typeof d.set !== "function" || !d.configurable) return;
        var set = d.set;
        try {
          Object.defineProperty(proto, prop, {
            configurable: true, enumerable: d.enumerable, get: d.get,
            set: function (value) {
              try {
                set.call(this, value);
              } finally {
                sweep(win);
              }
            }
          });
        } catch (e) {}
      }
      // Remembered by document, not by window: a frame keeps its window
      // object when it navigates (a new srcdoc or src), but the new document
      // comes with a fresh RTCPeerConnection and must be sealed again.
      function seal(win) {
        var doc;
        try {
          if (!win) return;
          doc = win.document;               // throws for a cross-origin frame
          if (!doc || (sealed && sealed.has(doc))) return;
          if (sealed) sealed.add(doc);
        } catch (e) {
          return;
        }
        for (var i = 0; i < names.length; i++) {
          try {
            Object.defineProperty(win, names[i], { configurable: false, writable: false, value: Blocked });
          } catch (e) {}
        }
        var media = win.navigator && win.navigator.mediaDevices;
        if (media) {
          try { media.getUserMedia = reject; } catch (e) {}
          try { media.getDisplayMedia = reject; } catch (e) {}
        }
        var frameTypes = ["HTMLIFrameElement", "HTMLFrameElement", "HTMLObjectElement"];
        for (var t = 0; t < frameTypes.length; t++) {
          var type = win[frameTypes[t]];
          var proto = type && type.prototype;
          wrapGetter(proto, "contentWindow", function (w) { return w; });
          wrapGetter(proto, "contentDocument", function (d) { return d && d.defaultView; });
        }
        var nodeProto = win.Node && win.Node.prototype;
        var elementProto = win.Element && win.Element.prototype;
        var documentProto = win.Document && win.Document.prototype;
        var nodeMethods = ["appendChild", "insertBefore", "replaceChild"];
        for (var n = 0; n < nodeMethods.length; n++) sweepAfter(win, nodeProto, nodeMethods[n]);
        var elementMethods = ["append", "prepend", "before", "after", "replaceWith", "insertAdjacentElement", "insertAdjacentHTML"];
        for (var m = 0; m < elementMethods.length; m++) sweepAfter(win, elementProto, elementMethods[m]);
        sweepAfter(win, documentProto, "write");
        sweepAfter(win, documentProto, "writeln");
        var shadowProto = win.ShadowRoot && win.ShadowRoot.prototype;
        sweepAfter(win, elementProto, "setHTMLUnsafe");
        sweepAfter(win, shadowProto, "setHTMLUnsafe");
        sweepAfterSet(win, elementProto, "innerHTML");
        sweepAfterSet(win, elementProto, "outerHTML");
        sweepAfterSet(win, shadowProto, "innerHTML");
        // Watch from the start of the document, not once it is parsed:
        // a hint in the parsed <head> is acted on before then. A link whose
        // rel is changed to a hint later is caught as well.
        strip(doc);
        if (win.MutationObserver) {
          var observer = new win.MutationObserver(function (records) {
            for (var i = 0; i < records.length; i++) {
              if (records[i].type === "attributes") {
                strip(records[i].target);
                continue;
              }
              var added = records[i].addedNodes;
              for (var j = 0; j < added.length; j++) strip(added[j]);
            }
            sweep(win);
          });
          observer.observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: ["rel"] });
        }
        // A frame that navigated (new srcdoc or src) and is read only as
        // window[0] is sealed when it loads: a capturing listener on the
        // document runs before the page's own load handler on the frame.
        try {
          doc.addEventListener("load", function () { sweep(win); }, true);
        } catch (e) {}
        sweep(win);
      }
      seal(window);
    })();
    """

    public static func isLocal(_ source: String) -> Bool {
        let forbidden = ["fetch(", "XMLHttpRequest", "WebSocket", "sendBeacon", "EventSource", "import("]
        return forbidden.allSatisfy { !source.contains($0) }
    }
}
