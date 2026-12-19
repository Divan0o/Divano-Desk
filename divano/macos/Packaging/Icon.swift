import AppKit

let output = URL(fileURLWithPath: CommandLine.arguments[1])
for base in [16, 32, 128, 256, 512] {
  for scale in [1, 2] {
    let size = base * scale
    let bitmap = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    let ctx = NSGraphicsContext(bitmapImageRep: bitmap)!
    NSGraphicsContext.current = ctx
    let unit = CGFloat(size) / 1024
    ctx.cgContext.scaleBy(x: unit, y: unit)
    let background = NSBezierPath(
      roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 188, yRadius: 188)
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowBlurRadius = 24 * unit
    shadow.shadowOffset = NSSize(width: 0, height: -14 * unit)
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.32)
    shadow.set()
    NSColor(srgbRed: 0, green: 0.23, blue: 0.17, alpha: 1).setFill()
    background.fill()
    NSGraphicsContext.restoreGraphicsState()
    NSGradient(colors: [
      NSColor(srgbRed: 0.0, green: 0.24, blue: 0.2, alpha: 1),
      NSColor(srgbRed: 0.0, green: 0.41, blue: 0.32, alpha: 1),
      NSColor(srgbRed: 0.11, green: 0.59, blue: 0.46, alpha: 1),
    ])!.draw(in: background, angle: 75)
    background.lineWidth = 6
    NSColor.white.withAlphaComponent(0.22).setStroke()
    background.stroke()
    let width: CGFloat = base == 16 ? 64 : 52
    func layer(_ y: CGFloat, _ closed: Bool, _ color: NSColor) {
      let p = NSBezierPath()
      p.move(to: NSPoint(x: 247, y: y))
      p.line(to: NSPoint(x: 512, y: y - 140))
      p.line(to: NSPoint(x: 777, y: y))
      if closed {
        p.line(to: NSPoint(x: 512, y: y + 140))
        p.close()
      }
      p.lineJoinStyle = .round
      p.lineCapStyle = .round
      p.lineWidth = width
      color.setStroke()
      p.stroke()
    }
    layer(379, false, NSColor(srgbRed: 0.59, green: 0.91, blue: 0.82, alpha: 1))
    layer(514, false, NSColor(srgbRed: 0.85, green: 0.99, blue: 0.94, alpha: 1))
    layer(649, true, .white)
    ctx.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    let name = "icon_\(base)x\(base)" + (scale == 2 ? "@2x" : "") + ".png"
    try bitmap.representation(using: .png, properties: [:])!.write(
      to: output.appendingPathComponent(name))
  }
}
