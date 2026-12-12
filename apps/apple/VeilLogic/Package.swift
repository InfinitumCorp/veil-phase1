// swift-tools-version:5.9
// The gating rules below are Foundation-only so Linux CI can run them.
// The app links this package and Tor.framework; Tor itself is not started here.

import PackageDescription

let package = Package(
    name: "VeilLogic",
    // Inf5 uses CryptoKit's HKDF (macOS 11 / iOS 14). The app itself targets
    // macOS 14 and iOS 17. Ignored on Linux.
    platforms: [.macOS(.v11), .iOS(.v14)],
    products: [
        .library(name: "VeilLogic", targets: ["VeilLogic"]),
    ],
    targets: [
        // Inf5Xts.swift needs CommonCrypto and is not built here. Inf5.swift
        // (the inf512-v1 GCM core) needs CryptoKit: it and its vector tests
        // build on Apple platforms and are skipped on Linux.
        .target(name: "VeilLogic", exclude: ["Inf5Xts.swift"]),
        .testTarget(name: "VeilLogicTests", dependencies: ["VeilLogic"]),
    ]
)
