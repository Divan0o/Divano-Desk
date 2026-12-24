// swift-tools-version: 6.1
import PackageDescription

let package = Package(
  name: "SineCards", platforms: [.macOS(.v14)],
  products: [.library(name: "SineCards", type: .static, targets: ["SineCards"])],
  dependencies: [
    .package(url: "https://github.com/a2ui-project/a2ui.git",
             revision: "c2e13e5a6018f0a4305a808212bcfe155e8262e0")
  ],
  targets: [
    .target(name: "SineCards", dependencies: [.product(name: "A2UISwiftCore", package: "a2ui")])
  ])
