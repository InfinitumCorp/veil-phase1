import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Colors and type from `veil-chrome/src/shared/veil.css` and
/// `veil-prototype/static/shell.css`. Hex values are locked by a unit test.
/// Black, white, and grey only. Accent is ink. Status is weight, not hue.
enum VeilColor {
    static let bg = Color(veilLight: 0xffffff, veilDark: 0x0e1114)
    static let ink = Color(veilLight: 0x111820, veilDark: 0xe7edf2)
    static let ink2 = Color(veilLight: 0x232c36, veilDark: 0xc5ced6)
    static let inkQuiet = Color(veilLight: 0x52606b, veilDark: 0x9aa7b2)
    static let quiet = Color(veilLight: 0x52606b, veilDark: 0x9aa7b2)
    static let rule = Color(veilLight: 0xd6dce1, veilDark: 0x2c353d)
    static let shellRule = Color(veilLight: 0xebeff2, veilDark: 0x232c36)
    static let hover = Color(veilLight: 0xf4f6f8, veilDark: 0x1a2026)
    static let strip = Color(veilLight: 0xf4f6f8, veilDark: 0x161b20)
    static let shellHover = Color(veilLight: 0xe9ecef, veilDark: 0x232a31)
    static let focus = Color(veilLight: 0x111820, veilDark: 0xe7edf2)
    static let accent = Color(veilLight: 0x111820, veilDark: 0xe7edf2)
    static let accentSoft = Color(veilLight: 0xe9ecef, veilDark: 0x232a31)
    static let appLink = Color(veilLight: 0x52606b, veilDark: 0x9aa7b2)
    static let connected = Color(veilLight: 0x111820, veilDark: 0xe7edf2)
    static let connecting = Color(veilLight: 0x52606b, veilDark: 0x9aa7b2)
    static let error = Color(veilLight: 0x000000, veilDark: 0xffffff)
    static let dotIdle = Color(veilLight: 0xd6dce1, veilDark: 0x3a444d)
    static let disabled = Color(veilLight: 0xb7c0c7, veilDark: 0x5c6770)
    static let contrastRule = Color(veilLight: 0x52606b, veilDark: 0xc5ced6)
    static let onAccent = Color(veilLight: 0xffffff, veilDark: 0x0e1114)
    static let shadow = Color(red: 17 / 255, green: 24 / 255, blue: 32 / 255)

    static func status(_ state: TorConnectionState, blocked: Bool) -> Color {
        if blocked { return error }
        switch state {
        case .connected: return connected
        case .connecting: return connecting
        case .error, .blocked: return error
        case .unknown: return dotIdle
        }
    }
}

extension Color {
    init(veilHex hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: 1
        )
    }

    init(veilLight: UInt32, veilDark: UInt32) {
        #if os(macOS)
        self.init(nsColor: NSColor(name: nil) { appearance in
            let dark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return NSColor(veilHex: dark ? veilDark : veilLight)
        })
        #else
        self.init(uiColor: UIColor { traits in
            UIColor(veilHex: traits.userInterfaceStyle == .dark ? veilDark : veilLight)
        })
        #endif
    }
}

#if os(macOS)
private extension NSColor {
    convenience init(veilHex hex: UInt32) {
        self.init(
            srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1
        )
    }
}
#else
private extension UIColor {
    convenience init(veilHex hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1
        )
    }
}
#endif

enum VeilFont {
    static func text(_ size: CGFloat) -> Font {
        .custom("Helvetica Neue", size: size)
    }
}

/// sm 8, md 12, lg 16, xl 24, pill 999. Matches the shared tokens.
enum VeilRadius {
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let xl: CGFloat = 24
    static let pill: CGFloat = 999
}

/// Product names with the trademark small, raised, and faded.
enum VeilMark {
    static func text(_ name: String, size: CGFloat, color: Color) -> Text {
        var attributed = AttributedString(name)
        attributed.font = .custom("Helvetica Neue", size: size)
        attributed.foregroundColor = color
        if let range = attributed.range(of: "™") {
            attributed[range].font = .custom("Helvetica Neue", size: size * 0.42)
            attributed[range].baselineOffset = size * 0.55
            attributed[range].foregroundColor = color.opacity(0.55)
        }
        return Text(attributed)
    }
}

struct VeilPalette {
    var inkQuiet: Color
    var rule: Color

    init(contrast: ColorSchemeContrast) {
        if contrast == .increased {
            inkQuiet = VeilColor.ink
            rule = VeilColor.contrastRule
        } else {
            inkQuiet = VeilColor.inkQuiet
            rule = VeilColor.rule
        }
    }
}

/// Toolbar icons drawn from the same 24×24 strokes as `veil-prototype/static/index.html`.
struct VeilIcon: View {
    enum Kind {
        case back, forward, reload, identity, menu, close, external
    }

    var kind: Kind
    var size: CGFloat = 18

    var body: some View {
        shape
            .stroke(style: StrokeStyle(lineWidth: 1.7, lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }

    private var shape: AnyShape {
        switch kind {
        case .back:
            AnyShape(StrokePath { path in
                path.move(to: CGPoint(x: 19, y: 12))
                path.addLine(to: CGPoint(x: 5, y: 12))
                path.move(to: CGPoint(x: 11, y: 6))
                path.addLine(to: CGPoint(x: 5, y: 12))
                path.addLine(to: CGPoint(x: 11, y: 18))
            })
        case .forward:
            AnyShape(StrokePath { path in
                path.move(to: CGPoint(x: 5, y: 12))
                path.addLine(to: CGPoint(x: 19, y: 12))
                path.move(to: CGPoint(x: 13, y: 6))
                path.addLine(to: CGPoint(x: 19, y: 12))
                path.addLine(to: CGPoint(x: 13, y: 18))
            })
        case .reload:
            AnyShape(StrokePath { path in
                path.addArc(
                    center: CGPoint(x: 12, y: 12.5),
                    radius: 6.4,
                    startAngle: .degrees(300),
                    endAngle: .degrees(40),
                    clockwise: true
                )
                path.move(to: CGPoint(x: 20, y: 4))
                path.addLine(to: CGPoint(x: 20, y: 11))
                path.addLine(to: CGPoint(x: 13, y: 11))
            })
        case .identity:
            AnyShape(StrokePath { path in
                path.move(to: CGPoint(x: 14.5, y: 3.5))
                path.addLine(to: CGPoint(x: 8.5, y: 12.5))
                path.move(to: CGPoint(x: 6, y: 13))
                path.addLine(to: CGPoint(x: 13, y: 17))
                path.addLine(to: CGPoint(x: 10.5, y: 21.5))
                path.addQuadCurve(to: CGPoint(x: 3, y: 16.5), control: CGPoint(x: 4, y: 20))
                path.move(to: CGPoint(x: 8.5, y: 12.5))
                path.addLine(to: CGPoint(x: 14, y: 15.5))
            })
        case .menu:
            AnyShape(StrokePath { path in
                for y in [CGFloat(5), 12, 19] {
                    path.move(to: CGPoint(x: 12, y: y))
                    path.addEllipse(in: CGRect(x: 10.6, y: y - 1.4, width: 2.8, height: 2.8))
                }
            })
        case .close:
            AnyShape(StrokePath { path in
                path.move(to: CGPoint(x: 6, y: 6))
                path.addLine(to: CGPoint(x: 18, y: 18))
                path.move(to: CGPoint(x: 18, y: 6))
                path.addLine(to: CGPoint(x: 6, y: 18))
            })
        case .external:
            AnyShape(StrokePath { path in
                path.move(to: CGPoint(x: 14, y: 4))
                path.addLine(to: CGPoint(x: 20, y: 4))
                path.addLine(to: CGPoint(x: 20, y: 10))
                path.move(to: CGPoint(x: 20, y: 4))
                path.addLine(to: CGPoint(x: 11, y: 13))
                path.move(to: CGPoint(x: 18, y: 14))
                path.addLine(to: CGPoint(x: 18, y: 19))
                path.addLine(to: CGPoint(x: 5, y: 19))
                path.addLine(to: CGPoint(x: 5, y: 6))
                path.addLine(to: CGPoint(x: 10, y: 6))
            })
        }
    }
}

private struct StrokePath: Shape {
    var draw: (inout Path) -> Void
    func path(in rect: CGRect) -> Path {
        var path = Path()
        draw(&path)
        let scale = min(rect.width, rect.height) / 24
        return path.applying(CGAffineTransform(scaleX: scale, y: scale))
    }
}

/// Type-erased shape so the icon switch can return different paths.
struct AnyShape: Shape {
    private let builder: (CGRect) -> Path
    init<S: Shape>(_ shape: S) {
        builder = { rect in shape.path(in: rect) }
    }
    func path(in rect: CGRect) -> Path { builder(rect) }
}
