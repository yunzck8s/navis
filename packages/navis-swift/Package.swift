// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "navis-swift",
    platforms: [
        .macOS(.v13),
    ],
    products: [
        .executable(
            name: "navis-vm-darwin",
            targets: ["NavisVMDarwin"]
        ),
    ],
    targets: [
        .executableTarget(
            name: "NavisVMDarwin",
            path: "Sources/NavisVMDarwin",
            exclude: [
                "Entitlements.plist",
            ],
            linkerSettings: [
                .linkedFramework("Virtualization", .when(platforms: [.macOS])),
            ]
        ),
    ]
)
