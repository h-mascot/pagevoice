import PageVoiceCore
import PDFKit
import Vision
import WebKit

struct LoadedText: Equatable {
    let title: String?
    let text: String
}

enum ImportError: LocalizedError, Equatable {
    case noArticle, unreachable(String), noTextInScan, lockedPDF, scannedPDF, unreadablePDF, largePDF

    var errorDescription: String? {
        switch self {
        case .noArticle: return "There's no article on this page."
        case .unreachable(let reason): return "This page couldn't be opened. \(reason)"
        case .noTextInScan: return "No text was found. Try again in better light, with the page filling the frame."
        case .lockedPDF: return "This PDF is password-protected. Remove the password and try again."
        case .scannedPDF: return "This PDF is made of pictures, so it has no text to read. Scan the pages with the camera instead."
        case .unreadablePDF: return "This file isn't a PDF PageVoice can open."
        case .largePDF: return "This PDF is larger than 50 MB. Use a smaller one."
        }
    }
}

// Same limits as lib/pv-pdf.js.
private let largestPDF = 50 * 1024 * 1024
private let fewestPDFCharacters = 24

func readPDF(at url: URL) async throws -> String {
    try await Task.detached(priority: .userInitiated) {
        if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > largestPDF { throw ImportError.largePDF }
        guard let document = PDFDocument(url: url) else { throw ImportError.unreadablePDF }
        guard !document.isLocked else { throw ImportError.lockedPDF }
        let text = joinPDFPages((0..<document.pageCount).map { document.page(at: $0)?.string ?? "" })
        guard text.filter({ !$0.isWhitespace }).count >= fewestPDFCharacters else { throw ImportError.scannedPDF }
        return text
    }.value
}

struct ScannedImage: @unchecked Sendable {
    let image: CGImage
    let orientation: CGImagePropertyOrientation

    init?(_ picture: UIImage?) {
        guard let picture, let image = picture.cgImage else { return nil }
        self.image = image
        orientation = switch picture.imageOrientation {
        case .up: .up
        case .down: .down
        case .left: .left
        case .right: .right
        case .upMirrored: .upMirrored
        case .downMirrored: .downMirrored
        case .leftMirrored: .leftMirrored
        case .rightMirrored: .rightMirrored
        @unknown default: .up
        }
    }
}

func recognizeScans(_ scans: [ScannedImage]) async throws -> String {
    try await Task.detached(priority: .userInitiated) {
        let pages = try scans.map { try recognizeText(VNImageRequestHandler(cgImage: $0.image, orientation: $0.orientation)) }
        let text = pages.filter { !$0.isEmpty }.joined(separator: "\n\n")
        guard !text.isEmpty else { throw ImportError.noTextInScan }
        return text
    }.value
}

// Opens a saved link out of sight and finds its article.
@MainActor
final class ArticleLoader: NSObject, WKNavigationDelegate {
    private struct Article: Decodable { let title: String; let text: String }

    private static let step = Duration.milliseconds(400)
    private static let stepsWhileLoading = 50
    private static let stepsOnceLoaded = 10

    private let script = try! String(contentsOf: Bundle.main.url(forResource: "extract-article", withExtension: "js")!, encoding: .utf8)
    private var isLoaded = false
    private var isPDF = false
    private var failure: ImportError?

    func load(_ url: URL) async throws -> LoadedText {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        // Pages lay out their text only when the view has a size.
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: configuration)
        web.navigationDelegate = self
        if url.isFileURL { web.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent()) } else { web.load(URLRequest(url: url)) }
        defer { web.stopLoading() }

        var steps = 0, stepsSinceLoaded = 0
        while steps < Self.stepsWhileLoading, stepsSinceLoaded < Self.stepsOnceLoaded {
            try await Task.sleep(for: Self.step)
            if isPDF { return try await loadPDF(url) }
            if let failure { throw failure }
            steps += 1
            if isLoaded { stepsSinceLoaded += 1 }
            // Some pages never finish loading, so start looking half-way through the wait.
            guard isLoaded || steps > Self.stepsWhileLoading / 2 else { continue }
            if let found = try? await web.evaluateJavaScript("\(script); JSON.stringify(pageVoiceArticle())") as? String,
               let article = try? JSONDecoder().decode(Article.self, from: Data(found.utf8)), !article.text.isEmpty {
                return LoadedText(title: article.title.isEmpty ? nil : article.title, text: article.text)
            }
        }
        throw isLoaded ? ImportError.noArticle : ImportError.unreachable("It took too long to load.")
    }

    private func loadPDF(_ url: URL) async throws -> LoadedText {
        let (file, _) = try await URLSession.shared.download(from: url)
        defer { try? FileManager.default.removeItem(at: file) }
        return LoadedText(title: makeTitle(fromFileName: url.lastPathComponent), text: try await readPDF(at: file))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { isLoaded = true }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard response.isForMainFrame else { return .allow }
        if response.response.mimeType == "application/pdf" {
            isPDF = true
            return .cancel
        }
        if let status = (response.response as? HTTPURLResponse)?.statusCode, status >= 400 {
            failure = .unreachable("The site answered with error \(status).")
            return .cancel
        }
        return .allow
    }

    private func failed(_ error: Error) {
        // A redirect cancels the page before it; that is not a failure.
        guard (error as NSError).code != NSURLErrorCancelled, !isPDF else { return }
        failure = failure ?? .unreachable(error.localizedDescription)
    }
}
