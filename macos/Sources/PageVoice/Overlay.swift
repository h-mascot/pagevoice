import AppKit
import PageVoiceCore
import SwiftUI

@MainActor
final class OverlayModel: ObservableObject {
    @Published var update = ReaderUpdate()
    @Published var message: String?
    @Published var speed: Double = 1

    var onTogglePause: () -> Void = {}
    var onStop: () -> Void = {}
    var onClose: () -> Void = {}
    var onSpeed: (Double) -> Void = { _ in }
}

struct OverlayView: View {
    @ObservedObject var model: OverlayModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let message = model.message {
                Text(message)
                    .font(.system(size: 13, weight: .medium))
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                if let notice = model.update.notice {
                    Label(notice, systemImage: "exclamationmark.triangle.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
                sentence
                controls
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(width: 480)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(.white.opacity(0.12)))
    }

    private var sentence: some View {
        Group {
            if model.update.phase == .failed {
                Text(model.update.error ?? "Couldn't read this text")
                    .foregroundStyle(.red)
            } else {
                Text(highlighted)
            }
        }
        .font(.system(size: 14))
        .lineLimit(3)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var highlighted: AttributedString {
        let sentence = model.update.sentence ?? ""
        var attributed = AttributedString(sentence)
        attributed.foregroundColor = .primary
        if let range = model.update.wordRange, let swiftRange = Range(range, in: sentence),
           let lower = AttributedString.Index(swiftRange.lowerBound, within: attributed),
           let upper = AttributedString.Index(swiftRange.upperBound, within: attributed) {
            attributed[lower..<upper].backgroundColor = .accentColor.opacity(0.35)
            attributed[lower..<upper].font = .system(size: 14, weight: .semibold)
        }
        return attributed
    }

    private var controls: some View {
        HStack(spacing: 10) {
            Button(action: model.onTogglePause) {
                Image(systemName: model.update.phase == .paused ? "play.fill" : "pause.fill")
            }
            .help(model.update.phase == .paused ? "Resume" : "Pause")
            .disabled(![.loading, .playing, .paused].contains(model.update.phase))
            Button(action: model.onStop) { Image(systemName: "stop.fill") }
                .help("Stop")
            if model.update.phase == .loading { ProgressView().controlSize(.small) }
            Spacer()
            if model.update.total > 1 {
                Text("\(model.update.index + 1)/\(model.update.total)")
                    .font(.system(size: 11).monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            Button { model.onSpeed(model.speed - AppSettings.speedStep) } label: { Image(systemName: "minus") }
                .disabled(model.speed <= AppSettings.speedRange.lowerBound)
                .help("Slower")
            Text(AppSettings.speedLabel(model.speed))
                .font(.system(size: 12).monospacedDigit())
                .frame(width: 38)
            Button { model.onSpeed(model.speed + AppSettings.speedStep) } label: { Image(systemName: "plus") }
                .disabled(model.speed >= AppSettings.speedRange.upperBound)
                .help("Faster")
            Button(action: model.onClose) { Image(systemName: "xmark") }
                .help("Close")
        }
        .buttonStyle(.borderless)
        .font(.system(size: 13, weight: .medium))
    }
}

final class FirstMouseHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class OverlayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class OverlayController {
    let model = OverlayModel()
    private let panel: OverlayPanel
    private var hideWork: DispatchWorkItem?

    init() {
        panel = OverlayPanel(contentRect: NSRect(x: 0, y: 0, width: 480, height: 90),
                             styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.isMovableByWindowBackground = true
        panel.contentView = FirstMouseHostingView(rootView: OverlayView(model: model))
    }

    func show(_ update: ReaderUpdate) {
        model.message = nil
        model.update = update
        switch update.phase {
        case .idle:
            hide()
        case .finished:
            present()
            scheduleHide(after: 2)
        case .failed:
            present()
            scheduleHide(after: 5)
        case .loading, .playing, .paused:
            cancelHide()
            present()
        }
    }

    func flash(_ message: String, for seconds: TimeInterval = 2) {
        model.message = message
        present()
        scheduleHide(after: seconds)
    }

    func showProgress(_ message: String) {
        cancelHide()
        model.message = message
        present()
    }

    func hide() {
        cancelHide()
        panel.orderOut(nil)
    }

    private func present() {
        guard let content = panel.contentView else { return }
        content.layoutSubtreeIfNeeded()
        let size = content.fittingSize
        let screen = NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? NSScreen.main
        guard let frame = screen?.visibleFrame else { return }
        let origin = NSPoint(x: frame.midX - size.width / 2, y: frame.minY + 72)
        if !panel.isVisible || panel.frame.size != size {
            panel.setFrame(NSRect(origin: panel.isVisible ? NSPoint(x: panel.frame.minX, y: panel.frame.minY) : origin, size: size), display: true)
        }
        panel.orderFrontRegardless()
    }

    private func scheduleHide(after seconds: TimeInterval) {
        cancelHide()
        let work = DispatchWorkItem { [weak self] in self?.panel.orderOut(nil) }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    private func cancelHide() {
        hideWork?.cancel()
        hideWork = nil
    }
}
