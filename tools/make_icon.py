# -*- coding: utf-8 -*-
"""Generate the plugin icon reproducibly (requires Pillow, build-time only).

The icon follows the style of Baota's built-in software icons: a flat,
single-colour green glyph on a transparent background (no square tile), so it
blends into the panel title bar and software list in both light and dark themes.
"""
import os

from PIL import Image, ImageDraw


def main():
    scale = 4
    size = 128 * scale
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    s = scale
    green = (32, 165, 58, 255)  # Baota primary green

    def dot(x, y, radius):
        draw.ellipse([(x - radius) * s, (y - radius) * s, (x + radius) * s, (y + radius) * s], fill=green)

    # Terminal window outline.
    draw.rounded_rectangle(
        [12 * s, 20 * s, 116 * s, 108 * s],
        radius=18 * s, outline=green, width=10 * s,
    )
    # Prompt chevron ">" with round caps/joints.
    points = [(36, 52), (54, 64), (36, 76)]
    draw.line([(x * s, y * s) for x, y in points], fill=green, width=10 * s, joint="curve")
    for x, y in (points[0], points[-1]):
        dot(x, y, 5)
    # Underscore cursor.
    draw.rounded_rectangle([64 * s, 70 * s, 94 * s, 80 * s], radius=5 * s, fill=green)

    icon = canvas.resize((128, 128), Image.LANCZOS)
    target = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icon.png")
    icon.save(target, "PNG", optimize=True)
    print("wrote", target)


if __name__ == "__main__":
    main()
