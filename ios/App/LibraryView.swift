import PageVoiceCore
import PhotosUI
import SwiftUI
import VisionKit

struct LibraryView: View {
    @EnvironmentObject private var model: AppModel
    @State private var showsCamera = false
    @State private var showsPhotos = false
    @State private var showsFiles = false
    @State private var showsText = false
    @State private var showsSettings = false
    @State private var photos: [PhotosPickerItem] = []

    var body: some View {
        NavigationStack {
            Group {
                if model.library.items.isEmpty { empty } else { list }
            }
            .navigationTitle("PageVoice")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Settings", systemImage: "gearshape") { showsSettings = true }
                }
                ToolbarItem(placement: .topBarTrailing) { addMenu }
            }
            .safeAreaInset(edge: .bottom) {
                if model.currentID != nil { MiniPlayer() }
            }
            .overlay {
                if model.isScanning {
                    ProgressView("Reading the page…").padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                }
            }
        }
        .sheet(isPresented: $model.showsPlayer) { PlayerView() }
        .sheet(isPresented: $showsSettings) { SettingsView() }
        .sheet(isPresented: $showsText) { AddTextView() }
        .fullScreenCover(isPresented: $showsCamera) {
            DocumentCamera { pages in
                showsCamera = false
                Task { await model.add(scans: pages) }
            }
            .ignoresSafeArea()
        }
        .photosPicker(isPresented: $showsPhotos, selection: $photos, maxSelectionCount: 20, selectionBehavior: .ordered, matching: .images)
        .onChange(of: photos) { _, chosen in
            guard !chosen.isEmpty else { return }
            photos = []
            Task { await addPhotos(chosen) }
        }
        .fileImporter(isPresented: $showsFiles, allowedContentTypes: [.pdf]) { result in
            if case .success(let file) = result { Task { await model.add(pdf: file) } }
        }
        .alert("PageVoice", isPresented: Binding(get: { model.problem != nil }, set: { if !$0 { model.problem = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(model.problem ?? "") }
    }

    private var addMenu: some View {
        Menu("Add", systemImage: "plus") {
            if VNDocumentCameraViewController.isSupported {
                Button("Scan Pages", systemImage: "doc.viewfinder") { showsCamera = true }
            }
            Button("Choose Photos", systemImage: "photo.on.rectangle") { showsPhotos = true }
            Button("Choose a PDF", systemImage: "doc.richtext") { showsFiles = true }
            Button("Paste Text or a Link", systemImage: "doc.on.clipboard") { showsText = true }
        }
    }

    private var empty: some View {
        ContentUnavailableView {
            Label("Nothing to listen to yet", systemImage: "waveform")
        } description: {
            Text("In Safari or any app, tap Share and choose PageVoice. Or tap + to scan a page.")
        }
    }

    private var list: some View {
        List(model.library.items) { item in
            Button {
                model.open(item.id)
                model.showsPlayer = true
            } label: { LibraryRow(item: item) }
                .swipeActions {
                    Button("Delete", systemImage: "trash", role: .destructive) { model.remove(item.id) }
                }
        }
        .listStyle(.plain)
    }

    private func addPhotos(_ chosen: [PhotosPickerItem]) async {
        var scans: [ScannedImage] = []
        for photo in chosen {
            if let data = try? await photo.loadTransferable(type: Data.self), let scan = ScannedImage(UIImage(data: data)) { scans.append(scan) }
        }
        if scans.isEmpty { model.problem = "Those photos couldn't be opened." } else { await model.add(scans: scans) }
    }
}

private struct LibraryRow: View {
    @EnvironmentObject private var model: AppModel
    let item: SavedItem

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(item.title).font(.body.weight(.medium)).foregroundStyle(item.finished ? .secondary : .primary).lineLimit(2)
                Text(detail).font(.footnote).foregroundStyle(item.error == nil ? Color.secondary : .red)
            }
            Spacer(minLength: 0)
            if model.loading.contains(item.id) { ProgressView() }
            else if item.id == model.currentID { Image(systemName: "speaker.wave.2.fill").foregroundStyle(.tint) }
            else if item.finished { Image(systemName: "checkmark").foregroundStyle(.secondary) }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var detail: String {
        if let error = item.error { return error }
        if model.loading.contains(item.id) { return "Getting the text…" }
        var parts = [item.url?.host(), item.finished ? "Finished" : nil].compactMap { $0 }
        if item.position > 0 { parts.append("Stopped at sentence \(item.position + 1)") }
        return parts.isEmpty ? item.addedAt.formatted(date: .abbreviated, time: .omitted) : parts.joined(separator: " · ")
    }
}

private struct AddTextView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @FocusState private var isTyping: Bool

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .focused($isTyping)
                .onAppear { isTyping = true }
                .accessibilityIdentifier("text to add")
                .padding(.horizontal)
                .overlay(alignment: .topLeading) {
                    if text.isEmpty {
                        Text("Type or paste text, or a link to an article").foregroundStyle(.tertiary).padding(.horizontal, 21).padding(.top, 8).allowsHitTesting(false)
                    }
                }
                .navigationTitle("Add Text")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") {
                            model.add(text: text)
                            dismiss()
                        }
                        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    ToolbarItem(placement: .bottomBar) { PasteButton(payloadType: String.self) { text += $0.joined(separator: "\n") } }
                }
        }
    }
}

private struct DocumentCamera: UIViewControllerRepresentable {
    let finished: ([ScannedImage]) -> Void

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let camera = VNDocumentCameraViewController()
        camera.delegate = context.coordinator
        return camera
    }

    func updateUIViewController(_ camera: VNDocumentCameraViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(finished: finished) }

    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        private let finished: ([ScannedImage]) -> Void
        init(finished: @escaping ([ScannedImage]) -> Void) { self.finished = finished }

        func documentCameraViewController(_ camera: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            finished((0..<scan.pageCount).compactMap { ScannedImage(scan.imageOfPage(at: $0)) })
        }
        func documentCameraViewControllerDidCancel(_ camera: VNDocumentCameraViewController) { finished([]) }
        func documentCameraViewController(_ camera: VNDocumentCameraViewController, didFailWithError error: Error) { finished([]) }
    }
}
