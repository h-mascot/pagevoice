// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "PageVoice",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [
        .library(name: "PageVoiceCore", targets: ["PageVoiceCore"]),
        .executable(name: "PageVoice", targets: ["PageVoice"]),
        .executable(name: "PageVoiceChecks", targets: ["PageVoiceChecks"]),
    ],
    targets: [
        .target(name: "PageVoiceCore"),
        .executableTarget(name: "PageVoice", dependencies: ["PageVoiceCore"]),
        .executableTarget(name: "PageVoiceChecks", dependencies: ["PageVoiceCore"]),
    ]
)
