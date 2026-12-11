import PageVoiceCore
import SwiftUI

struct PlayerView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let message = model.current?.error ?? model.update.error {
                    ContentUnavailableView {
                        Label("Couldn't read this", systemImage: "exclamationmark.triangle")
                    } description: { Text(message) } actions: {
                        Button("Try Again") { model.currentID.map(model.open) }
                    }
                } else if model.sentences.isEmpty {
                    ProgressView("Getting the text…").frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    sentences
                }
                if let notice = model.update.notice {
                    Label(notice, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(.orange).padding(.vertical, 8).padding(.horizontal)
                }
                PlayerControls()
            }
            .navigationTitle(model.current?.title ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "chevron.down") { dismiss() } } }
        }
    }

    private var sentences: some View {
        ScrollViewReader { scroll in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    ForEach(Array(model.sentences.enumerated()), id: \.offset) { index, sentence in
                        let isCurrent = index == model.update.index
                        Text(isCurrent ? highlighted(sentence) : AttributedString(sentence))
                            .font(.title3)
                            .foregroundStyle(isCurrent ? .primary : .secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                            .onTapGesture { model.skip(index - model.update.index) }
                            .accessibilityAddTraits(isCurrent ? [.isButton, .isSelected] : .isButton)
                            .id(index)
                    }
                }
                .padding(20)
            }
            .onAppear { scroll.scrollTo(model.update.index, anchor: .center) }
            .onChange(of: model.update.index) { _, index in withAnimation { scroll.scrollTo(index, anchor: .center) } }
            .onChange(of: model.currentID) { scroll.scrollTo(model.update.index, anchor: .center) }
        }
    }

    private func highlighted(_ sentence: String) -> AttributedString {
        var text = AttributedString(sentence)
        guard model.update.sentence == sentence, let word = model.update.wordRange, let range = Range(word, in: sentence),
              let start = AttributedString.Index(range.lowerBound, within: text),
              let end = AttributedString.Index(range.upperBound, within: text) else { return text }
        text[start..<end].backgroundColor = .accentColor.opacity(0.35)
        return text
    }
}

private struct PlayerControls: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(spacing: 14) {
            if model.sentences.count > 1 {
                ProgressView(value: Double(model.update.index + 1), total: Double(max(model.sentences.count, model.update.index + 1)))
                    .accessibilityLabel("Sentence \(model.update.index + 1) of \(model.sentences.count)")
            }
            HStack {
                SpeedMenu().frame(width: 70, alignment: .leading)
                Spacer()
                Button("Previous sentence", systemImage: "backward.end.fill") { model.skip(-1) }.disabled(model.update.index == 0)
                Spacer()
                Button(model.isPlaying ? "Pause" : "Play", systemImage: model.isPlaying ? "pause.circle.fill" : "play.circle.fill") { model.togglePause() }
                    .font(.system(size: 60))
                Spacer()
                Button("Next sentence", systemImage: "forward.end.fill") { model.skip(1) }.disabled(model.update.index >= model.sentences.count - 1)
                Spacer()
                Color.clear.frame(width: 70, height: 1)
            }
            .labelStyle(.iconOnly)
            .font(.title2)
            .disabled(model.sentences.isEmpty)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
        .background(.bar)
    }
}

private struct SpeedMenu: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        Menu {
            Picker("Speed", selection: $model.speed) {
                ForEach(Array(stride(from: AppSettings.speedRange.lowerBound, through: AppSettings.speedRange.upperBound, by: AppSettings.speedStep)), id: \.self) {
                    Text(AppSettings.speedLabel($0)).tag($0)
                }
            }
        } label: { Text(AppSettings.speedLabel(model.speed)).font(.headline.monospacedDigit()).frame(minHeight: 44) }
            .accessibilityLabel("Speed, \(AppSettings.speedLabel(model.speed))")
    }
}

struct MiniPlayer: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        HStack(spacing: 14) {
            Button { model.showsPlayer = true } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(model.current?.title ?? "").font(.subheadline.weight(.semibold))
                    Text(model.update.sentence ?? "Getting the text…").font(.footnote).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityHint("Opens the player")
            Button(model.isPlaying ? "Pause" : "Play", systemImage: model.isPlaying ? "pause.fill" : "play.fill") { model.togglePause() }.font(.title2)
            Button("Stop", systemImage: "xmark") { model.stop() }.foregroundStyle(.secondary)
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.plain)
        .padding(14)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 12)
        .padding(.bottom, 4)
    }
}

struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Engine", selection: $model.engine) {
                        ForEach(AppModel.engines, id: \.self) { Text($0.displayName).tag($0) }
                    }
                    Picker("Voice", selection: $model.voice) {
                        ForEach(model.voices, id: \.id) { Text($0.label).tag($0.id) }
                    }
                    .pickerStyle(.navigationLink)
                } footer: {
                    Text(model.engine == .edge
                        ? "Edge TTS sends the text you listen to to Microsoft. If it can't be reached, the iPhone voice takes over."
                        : "The iPhone voice works offline and keeps your text on this iPhone. You can download better voices in your iPhone's Accessibility settings.")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}
