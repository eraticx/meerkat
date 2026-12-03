import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Run on macOS: swift apps/desktop/scripts/generate-tray-icons.swift
// The existing lookout-pose artwork is shared by both transparent tray variants.
let iconsDirectory = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .appendingPathComponent("src-tauri/icons", isDirectory: true)

enum IconGenerationError: Error {
  case sourceUnavailable
  case renderingFailed
  case emptyForeground
  case encodingFailed
}

/// Isolates the reference meerkat and crops away its surrounding background.
/// The source's neutral checkerboard is baked into its pixels; the brown/gold
/// palette separates the figure from that background. Templates retain the dark
/// details and turn the gold face and belly into transparent negative space.
/// Missing sources, rendering failures, and empty masks throw.
func referenceIcon(template: Bool) throws -> CGImage {
  let sourceURL = iconsDirectory.appendingPathComponent("icon_source_transparent.png")
  guard let source = CGImageSourceCreateWithURL(sourceURL as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else {
    throw IconGenerationError.sourceUnavailable
  }
  let width = image.width
  let height = image.height
  guard
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ), let data = context.data
  else {
    throw IconGenerationError.renderingFailed
  }
  context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  let pixels = data.assumingMemoryBound(to: UInt8.self)
  var minX = width
  var minY = height
  var maxX = -1
  var maxY = -1
  for y in 0..<height {
    for x in 0..<width {
      let index = (y * width + x) * 4
      let red = Int(pixels[index])
      let green = Int(pixels[index + 1])
      let blue = Int(pixels[index + 2])
      let foreground = pixels[index + 3] > 0 && red - blue > 28 && red - green > 6
      if foreground {
        minX = min(minX, x)
        minY = min(minY, y)
        maxX = max(maxX, x)
        maxY = max(maxY, y)
      }
      if !foreground || (template && green * 10 >= red * 7) {
        pixels[index] = 0
        pixels[index + 1] = 0
        pixels[index + 2] = 0
        pixels[index + 3] = 0
      } else if template {
        pixels[index] = 0
        pixels[index + 1] = 0
        pixels[index + 2] = 0
        pixels[index + 3] = 255
      }
    }
  }
  guard maxX >= minX, maxY >= minY else {
    throw IconGenerationError.emptyForeground
  }
  let bounds = CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
  guard let isolated = context.makeImage()?.cropping(to: bounds) else {
    throw IconGenerationError.renderingFailed
  }
  return isolated
}

/// Writes a PNG that preserves the reference's lookout pose.
/// The template retains the original proportions. The color variant is wider,
/// with less padding and a reinforced outline for Windows' small tray slots.
/// Rendering and PNG encoding failures throw.
func writeIcon(name: String, pixels: Int, template: Bool) throws {
  let image = try referenceIcon(template: template)
  guard
    let context = CGContext(
      data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )
  else {
    throw IconGenerationError.renderingFailed
  }
  context.clear(CGRect(x: 0, y: 0, width: pixels, height: pixels))
  context.interpolationQuality = .high
  let padding: CGFloat = template ? 2 : 1.75
  let scale = (CGFloat(pixels) - padding * 2) / CGFloat(max(image.width, image.height))
  // A full-body silhouette needs extra width to match nearby, more compact tray icons.
  let width = CGFloat(image.width) * scale * (template ? 1 : 1.25)
  let height = CGFloat(image.height) * scale
  let rect = CGRect(
    x: (CGFloat(pixels) - width) / 2, y: (CGFloat(pixels) - height) / 2,
    width: width, height: height)
  if !template {
    let outlines: [(CGColor, CGFloat)] = [
      (CGColor(srgbRed: 1, green: 0.97, blue: 0.91, alpha: 1), 0.75),
      (CGColor(srgbRed: 0.25, green: 0.10, blue: 0.02, alpha: 1), 0.2),
    ]
    for (color, radius) in outlines {
      context.setFillColor(color)
      for dx in [-radius, 0, radius] {
        for dy in [-radius, 0, radius] {
          let rim = rect.offsetBy(dx: dx, dy: dy)
          context.saveGState()
          context.clip(to: rim, mask: image)
          context.fill(rim)
          context.restoreGState()
        }
      }
    }
  }
  context.draw(image, in: rect)
  guard let rendered = context.makeImage(),
    let destination = CGImageDestinationCreateWithURL(
      iconsDirectory.appendingPathComponent(name) as CFURL,
      UTType.png.identifier as CFString, 1, nil)
  else {
    throw IconGenerationError.encodingFailed
  }
  CGImageDestinationAddImage(destination, rendered, nil)
  guard CGImageDestinationFinalize(destination) else {
    throw IconGenerationError.encodingFailed
  }
  print("Generated \(name): \(pixels)×\(pixels)")
}

// Tauri renders macOS status icons at 18 points; 36 pixels preserves Retina detail.
try writeIcon(name: "tray-template.png", pixels: 36, template: true)
try writeIcon(name: "tray-color.png", pixels: 32, template: false)
