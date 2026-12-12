import Network
import SwiftUI
import WebKit

#if os(macOS)
import AppKit
typealias VeilRepresentable = NSViewRepresentable
#else
import UIKit
typealias VeilRepresentable = UIViewRepresentable
#endif

struct TabWebView: View {
    @ObservedObject var model: BrowserModel
    let tabID: UUID

    var body: some View {
        if let tab = model.tabs.first(where: { $0.id == tabID }), let url = tab.url {
            // One web view per tab and session. A view reused for another
            // tab kept showing the old page and reported it as the new one.
            WebRepresentable(model: model, tabID: tabID, url: url, generation: tab.loadGeneration)
                .id("\(tabID.uuidString)-\(model.sessionGeneration)")
        }
    }
}

struct PanelWebView: View {
    @ObservedObject var model: BrowserModel
    let url: URL
    let generation: Int

    var body: some View {
        // One web view per app and session: another app's panel starts at
        // generation 1 too, so a reused view never loaded it.
        WebRepresentable(model: model, tabID: nil, url: url, generation: generation)
            .id("\(model.panel?.appID ?? "")-\(model.sessionGeneration)")
    }
}

struct WebRepresentable: VeilRepresentable {
    @ObservedObject var model: BrowserModel
    var tabID: UUID?
    var url: URL
    var generation: Int

    func makeCoordinator() -> WebCoordinator {
        WebCoordinator(model: model, tabID: tabID)
    }

    #if os(macOS)
    func makeNSView(context: Context) -> WKWebView { makeView(context) }
    func updateNSView(_ view: WKWebView, context: Context) { update(view, context) }
    #else
    func makeUIView(context: Context) -> WKWebView { makeView(context) }
    func updateUIView(_ view: WKWebView, context: Context) { update(view, context) }
    #endif

    private func makeView(_ context: Context) -> WKWebView {
        let webView = WKWebView(frame: .zero, configuration: model.webConfiguration())
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.isInspectable = false
        // A link preview loads the page outside this web view's Tor proxy.
        webView.allowsLinkPreview = false
        #if os(iOS)
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        #endif
        context.coordinator.attach(webView, url: url, generation: generation)
        return webView
    }

    private func update(_ webView: WKWebView, _ context: Context) {
        context.coordinator.model = model
        context.coordinator.tabID = tabID
        context.coordinator.apply(order: model.tabOrder, webView: webView)
        context.coordinator.loadIfNeeded(webView, url: url, generation: generation)
    }
}

@MainActor
final class WebCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    var model: BrowserModel
    var tabID: UUID?
    private var loadedGeneration = -1
    private var appliedOrder = 0
    private var downloads: [ObjectIdentifier: UUID] = [:]
    /// WKDownload holds its delegate weakly, and switching tabs drops this
    /// coordinator. It keeps itself until its downloads have ended.
    private var retainedForDownloads: WebCoordinator?
    /// The identity this web view belongs to. A download that is still being
    /// set up when New Identity is chosen must not start.
    private let identity: Int

    init(model: BrowserModel, tabID: UUID?) {
        self.model = model
        self.tabID = tabID
        self.identity = model.identityGeneration
    }

    /// Loads need Tor ready AND this view's own data store proxied. A view
    /// made while browsing was paused got a store with no proxy; once Tor is
    /// up the model rebuilds the views, but an update pass can run first, and
    /// that view must not load directly in the meantime.
    private func mayLoad(_ webView: WKWebView) -> Bool {
        model.gate.allowsLoads && !webView.configuration.websiteDataStore.proxyConfigurations.isEmpty
    }

    func attach(_ webView: WKWebView, url: URL, generation: Int) {
        // An order given to this tab's earlier web view is not for this one.
        appliedOrder = model.tabOrder?.token ?? 0
        guard mayLoad(webView) else { return }
        loadedGeneration = generation
        webView.load(URLRequest(url: url))
    }

    func loadIfNeeded(_ webView: WKWebView, url: URL, generation: Int) {
        guard generation != loadedGeneration else { return }
        guard mayLoad(webView) else { return }
        loadedGeneration = generation
        webView.load(URLRequest(url: url))
    }

    func apply(order: TabOrder?, webView: WKWebView) {
        guard let order, order.id == tabID, order.token != appliedOrder else { return }
        appliedOrder = order.token
        switch order.action {
        case .back where webView.canGoBack: webView.goBack()
        case .forward where webView.canGoForward: webView.goForward()
        case .reload: webView.reload()
        case .stop: webView.stopLoading()
        default: break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        // targetFrame is nil for a new window, which opens as a tab (main frame).
        let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        var decision = model.decideNavigation(url, isMainFrame: isMainFrame)
        if case .allow = decision, !mayLoad(webView) { decision = .cancel }
        // An upgraded address is loaded with webView.load, which replaces the
        // whole page: an http iframe must not get to navigate the tab.
        if case .redirect = decision, !isMainFrame { decision = .cancel }
        if navigationAction.shouldPerformDownload {
            // A download (<a download>) passes the same checks as a page:
            // https only, no local network, and only while Tor is ready.
            switch decision {
            case .allow:
                decisionHandler(.download)
            case .cancel:
                decisionHandler(.cancel)
            case .redirect(let replacement):
                decisionHandler(.cancel)
                // startDownload does not come back through this policy check.
                guard mayLoad(webView) else { return }
                webView.startDownload(using: URLRequest(url: replacement)) { [weak self] download in
                    download.delegate = self
                }
            }
            return
        }
        switch decision {
        case .allow:
            #if os(iOS)
            // A tapped link to another site can open the app that claims the
            // domain, which would fetch it without Tor. A load started by
            // VEIL itself never does that.
            if navigationAction.navigationType == .linkActivated,
               navigationAction.targetFrame?.isMainFrame ?? true,
               url.host?.lowercased() != webView.url?.host?.lowercased() {
                decisionHandler(.cancel)
                if navigationAction.targetFrame == nil {
                    model.openURL(url, newTab: true)
                } else {
                    webView.load(URLRequest(url: url))
                }
                return
            }
            #endif
            decisionHandler(.allow)
        case .cancel:
            decisionHandler(.cancel)
        case .redirect(let replacement):
            decisionHandler(.cancel)
            // Only the page itself is reloaded at the upgraded address: a
            // frame's http link must not navigate the whole tab.
            if navigationAction.targetFrame?.isMainFrame ?? true {
                webView.load(URLRequest(url: replacement))
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.canShowMIMEType {
            decisionHandler(.allow)
        } else {
            decisionHandler(.download)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        report(webView, loading: true)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if tabID == nil { model.panelFinishedLoading(webView.url) }
        report(webView, loading: false)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        report(webView, loading: false)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        report(webView, loading: false)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            model.openURL(url, newTab: true)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        model.toast = String(message.prefix(180))
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(false)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        completionHandler(nil)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    #if os(iOS)
    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }
    #endif

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let directory = DownloadDirectory.directory()
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let suggested = suggestedFilename.isEmpty ? (response.suggestedFilename ?? "download") : suggestedFilename
        let destination = DownloadDirectory.uniqueDestination(
            directory: directory,
            suggested: suggested,
            exists: { FileManager.default.fileExists(atPath: $0.path) }
        )
        guard identity == model.identityGeneration, SessionPaths.isWipeable(directory) else {
            completionHandler(nil)
            return
        }
        let item = DownloadItem(id: UUID(), filename: destination.lastPathComponent, path: destination, state: .running)
        downloads[ObjectIdentifier(download)] = item.id
        retainedForDownloads = self
        model.addDownload(item) { [weak self] in
            download.cancel { _ in }
            self?.forget(download)
        }
        completionHandler(destination)
    }

    /// A download follows server redirects on its own, outside
    /// decidePolicyFor; each hop must pass the same checks as a page. Not a
    /// main-frame navigation, so a hop to the sign-in redirect address is
    /// refused and never handled as a sign-in.
    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        guard let url = request.url, model.decideNavigation(url, isMainFrame: false) == .allow else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let id = forget(download) {
            model.updateDownload(id, state: .finished)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        // Resume data can contain the URL. It is not written to disk.
        if let id = forget(download) {
            model.updateDownload(id, state: .failed("The download stopped."))
        }
    }

    @discardableResult
    private func forget(_ download: WKDownload) -> UUID? {
        let id = downloads.removeValue(forKey: ObjectIdentifier(download))
        if downloads.isEmpty { retainedForDownloads = nil }
        return id
    }

    private func report(_ webView: WKWebView, loading: Bool) {
        guard let tabID else { return }
        model.notePage(tabID, title: webView.title, url: webView.url, back: webView.canGoBack, forward: webView.canGoForward, loading: loading)
    }
}
