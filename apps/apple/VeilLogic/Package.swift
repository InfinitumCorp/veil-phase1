// swift-tools-version:5.9
// The gating rules below are Foundation-only so Linux CI can run them.
// The app links this package and Tor.framework; Tor itself is not started here.

import PackageDescription

let package = Package(
    name: "VeilLogic",
    products: [
        .library(name: "VeilLogic", targets: ["VeilLogic"]),
    ],
    targets: [
        // Inf5Xts.swift needs CommonCrypto (Apple platforms only); everything
        // else, including the inf512-v1 GCM core and its vector tests, builds
        // and runs on Linux too.
        .target(name: "VeilLogic", exclude: ["Inf5Xts.swift"]),
        .testTarget(name: "VeilLogicTests", dependencies: ["VeilLogic"]),
    ]
)
