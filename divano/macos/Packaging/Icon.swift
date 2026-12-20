import Foundation
import ImageIO
import UniformTypeIdentifiers

// Only resample the supplied artwork for the system's icon formats. At full size
// the iconset receives the approved PNG verbatim, including its original alpha.
let source = URL(fileURLWithPath: CommandLine.arguments[1])
let output = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
guard let image = CGImageSourceCreateWithURL(source as CFURL, nil),
  let original = CGImageSourceCreateImageAtIndex(image, 0, nil),
  original.width == 1024, original.height == 1024
else { fatalError("需要定稿的 1024 × 1024 PNG。") }

func icon(_ side: Int) throws -> Data {
  if side == 1024 { return try Data(contentsOf: source) }
  let settings =
    [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: side,
      kCGImageSourceCreateThumbnailWithTransform: true,
    ] as CFDictionary
  let data = NSMutableData()
  guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(image, 0, settings),
    thumbnail.width == side, thumbnail.height == side,
    let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
  else { fatalError("图标尺寸转换失败。") }
  CGImageDestinationAddImage(dest, thumbnail, nil)
  guard CGImageDestinationFinalize(dest) else { fatalError("图标写入失败。") }
  return data as Data
}

for base in [16, 32, 128, 256, 512] {
  for scale in [1, 2] {
    let name = "icon_\(base)x\(base)" + (scale == 2 ? "@2x" : "") + ".png"
    try icon(base * scale).write(to: output.appendingPathComponent(name))
  }
}

// Developers may regenerate the public fallbacks when replacing the approved art.
if CommandLine.arguments.count == 4 {
  let web = URL(fileURLWithPath: CommandLine.arguments[3], isDirectory: true)
  for (size, name) in [
    (16, "favicon-16x16"), (32, "favicon-32x32"), (180, "apple-touch-icon"),
    (192, "icon-192x192"), (512, "icon-512x512"),
  ] {
    try icon(size).write(to: web.appendingPathComponent(name + ".png"))
  }
  // ICO directory entry containing a single PNG.
  let png = try icon(32)
  var ico = Data([0, 0, 1, 0, 1, 0, 32, 32, 0, 0, 1, 0, 32, 0])
  withUnsafeBytes(of: UInt32(png.count).littleEndian) { ico.append(contentsOf: $0) }
  ico.append(contentsOf: [22, 0, 0, 0])
  ico.append(png)
  try ico.write(to: web.appendingPathComponent("favicon.ico"))
}
