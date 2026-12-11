import AVFoundation
import MediaPlayer
import PageVoiceCore
import UIKit

// The audio session, lock screen and headphone buttons, calls, and staying awake between sentences.
@MainActor
final class AudioControls {
    private unowned let model: AppModel
    private var pausedByInterruption = false
    private var backgroundTask = UIBackgroundTaskIdentifier.invalid

    init(model: AppModel) {
        self.model = model
        let center = NotificationCenter.default
        center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
            MainActor.assumeIsolated { self?.interrupted(type, shouldResume: options.contains(.shouldResume)) }
        }
        center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
            let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init)
            // Unplugged headphones: don't carry on out loud.
            if reason == .oldDeviceUnavailable { MainActor.assumeIsolated { self?.model.pause() } }
        }

        let remote = MPRemoteCommandCenter.shared()
        on(remote.playCommand) { $0.resume() }
        on(remote.pauseCommand) { $0.pause() }
        on(remote.togglePlayPauseCommand) { $0.togglePause() }
        on(remote.nextTrackCommand) { $0.skip(1) }
        on(remote.previousTrackCommand) { $0.skip(-1) }
    }

    func activate() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio)
        try? session.setActive(true)
    }

    func deactivate() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        releaseBackgroundTime()
    }

    func showNowPlaying() {
        guard let item = model.current else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: item.title,
            MPMediaItemPropertyArtist: item.url?.host() ?? "PageVoice",
            MPNowPlayingInfoPropertyPlaybackRate: model.isPlaying ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if !model.isPlaying { releaseBackgroundTime() }
    }

    // iOS can suspend a locked phone in the silence between sentences, or while the next one downloads.
    func holdBackgroundTime() {
        let previous = backgroundTask
        backgroundTask = UIApplication.shared.beginBackgroundTask { [weak self] in
            MainActor.assumeIsolated { self?.releaseBackgroundTime() }
        }
        if previous != .invalid { UIApplication.shared.endBackgroundTask(previous) }
    }

    private func releaseBackgroundTime() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    private func interrupted(_ type: AVAudioSession.InterruptionType?, shouldResume: Bool) {
        switch type {
        case .began?: pausedByInterruption = model.interruptionBegan()
        case .ended?:
            if pausedByInterruption, shouldResume { model.resume() }
            pausedByInterruption = false
        default: break
        }
    }

    private func on(_ command: MPRemoteCommand, _ action: @escaping @MainActor (AppModel) -> Void) {
        command.addTarget { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.model.currentID != nil else { return .noActionableNowPlayingItem }
                action(self.model)
                return .success
            }
        }
    }
}
