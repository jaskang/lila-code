// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "LilaCode",
    platforms: [
        .macOS(.v15),
    ],
    products: [
        .executable(name: "LilaCode", targets: ["LilaCode"]),
    ],
    targets: [
        .executableTarget(
            name: "LilaCode",
            path: "Sources/LilaCode",
            swiftSettings: [
                .defaultIsolation(MainActor.self),
                .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
            ]
        ),
        .testTarget(
            name: "LilaCodeTests",
            dependencies: ["LilaCode"],
            path: "Tests/LilaCodeTests",
            swiftSettings: [
                .defaultIsolation(MainActor.self),
                .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
            ]
        ),
    ]
)
