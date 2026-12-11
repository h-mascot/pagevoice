import CoreGraphics

/// Where the reading overlay goes, in global screen coordinates (origin = bottom-left corner).
public enum OverlayPlacement {
    /// Gap between the default spot and the bottom of the screen's visible area.
    public static let bottomInset: CGFloat = 72

    /// Bottom-centre of `screen` (a screen's visible frame).
    public static func defaultOrigin(size: CGSize, in screen: CGRect) -> CGPoint {
        CGPoint(x: screen.midX - size.width / 2, y: screen.minY + bottomInset)
    }

    /// The overlay's origin: the place the user dragged it to (`saved`) when that still lands on
    /// one of `screens` (visible frames), nudged so the whole overlay stays on that screen;
    /// otherwise the default spot on `fallback`, e.g. after the display it was on was unplugged.
    public static func origin(saved: CGPoint?, size: CGSize, screens: [CGRect], fallback: CGRect) -> CGPoint {
        guard let saved else { return defaultOrigin(size: size, in: fallback) }
        let rect = CGRect(origin: saved, size: size)
        var best: CGRect?
        var bestArea: CGFloat = 0
        for screen in screens {
            let overlap = screen.intersection(rect)
            guard !overlap.isNull else { continue }
            let area: CGFloat = overlap.width * overlap.height
            if area > bestArea {
                best = screen
                bestArea = area
            }
        }
        guard let screen = best else { return defaultOrigin(size: size, in: fallback) }
        return clamp(saved, size: size, into: screen)
    }

    static func clamp(_ point: CGPoint, size: CGSize, into screen: CGRect) -> CGPoint {
        // When the overlay is wider/taller than the screen, pin its left/bottom edge to the screen's.
        let x = min(max(point.x, screen.minX), max(screen.minX, screen.maxX - size.width))
        let y = min(max(point.y, screen.minY), max(screen.minY, screen.maxY - size.height))
        return CGPoint(x: x, y: y)
    }
}
