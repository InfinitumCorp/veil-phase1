import Foundation

public enum LeakBlock {
    /// Runs in the page before other scripts. It disables WebRTC, which can
    /// reveal a local address, and drops DNS prefetch hints. It does not
    /// itself open a connection.
    public static let userScript = """
    (function () {
      function reject() { return Promise.reject(new Error("blocked")); }
      function Blocked() { throw new Error("blocked"); }
      var names = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCDataChannel", "RTCIceCandidate", "RTCSessionDescription"];
      for (var i = 0; i < names.length; i++) {
        try {
          Object.defineProperty(window, names[i], { configurable: false, writable: false, value: Blocked });
        } catch (e) {}
      }
      if (navigator.mediaDevices) {
        try { navigator.mediaDevices.getUserMedia = reject; } catch (e) {}
        try { navigator.mediaDevices.getDisplayMedia = reject; } catch (e) {}
      }
      var hints = 'link[rel~="dns-prefetch"],link[rel~="preconnect"]';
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
      // Watch from the start of the document, not once it is parsed:
      // a hint in the parsed <head> is acted on before then. A link whose
      // rel is changed to a hint later is caught as well.
      strip(document);
      if (window.MutationObserver) {
        var observer = new MutationObserver(function (records) {
          for (var i = 0; i < records.length; i++) {
            if (records[i].type === "attributes") {
              strip(records[i].target);
              continue;
            }
            var added = records[i].addedNodes;
            for (var j = 0; j < added.length; j++) strip(added[j]);
          }
        });
        observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["rel"] });
      }
    })();
    """

    public static func isLocal(_ source: String) -> Bool {
        let forbidden = ["fetch(", "XMLHttpRequest", "WebSocket", "sendBeacon", "EventSource", "import("]
        return forbidden.allSatisfy { !source.contains($0) }
    }
}
