import Foundation
import PageVoiceCore

// The folder the app and its share button both see. Nil when the app was signed without an app group.
enum SharedFolder {
    static var inbox: ShareInbox? {
        // AltStore renames the group when it re-signs the app and lists the new name here.
        let renamed = (Bundle.main.object(forInfoDictionaryKey: "ALTAppGroups") as? [String])?.first
        guard let group = renamed ?? Bundle.main.object(forInfoDictionaryKey: "PVAppGroup") as? String,
              let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        return ShareInbox(folder: folder.appendingPathComponent("Inbox"))
    }
}

let savedItemKey = "pagevoice.item"
