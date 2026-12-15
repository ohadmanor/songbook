#!/usr/bin/env python3
"""
render_extension_icons.py
Renders the "Songbook Key Shift" extension icons (devops/chrome-extension/icons/
icon16/32/48/128.png) from the SVG sources in icons/source/, using headless
Chrome or Edge so the result matches how a browser draws the SVG.

  icon.svg     the full icon on a 128 grid. The 128 px icon keeps the 16 px
               transparent margin the Chrome Web Store asks for (96 px artwork);
               the 48 and 32 px icons crop most of it away so they read larger.
  icon-16.svg  a simplified drawing for 16 px: just the notes and the arrows.

Set CHROME to the browser executable if it is not in a standard location.
Re-run build_chrome_extension.py afterwards to package the new icons.
"""

import os
import re
import subprocess
import sys
import tempfile

# Output size -> (source file, viewBox of the 128 grid to show).
ICONS = {
    16: ('icon-16.svg', None),
    32: ('icon.svg', '13 13 102 102'),
    48: ('icon.svg', '12 12 104 104'),
    128: ('icon.svg', '0 0 128 128'),
}

BROWSERS = [
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    r'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
]


def find_browser():
    candidates = [os.environ.get('CHROME')] + BROWSERS
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def sized_svg(svg_text, size, view_box):
    """The SVG with its root element sized to `size` px, showing `view_box`."""
    def fix_root(match):
        tag = match.group(0)
        tag = re.sub(r'\swidth="[^"]*"', f' width="{size}"', tag, count=1)
        tag = re.sub(r'\sheight="[^"]*"', f' height="{size}"', tag, count=1)
        if view_box:
            tag = re.sub(r'\sviewBox="[^"]*"', f' viewBox="{view_box}"', tag, count=1)
        return tag
    return re.sub(r'<svg\b[^>]*>', fix_root, svg_text, count=1)


def main():
    script_dir = os.path.dirname(os.path.abspath(__file__))
    icons_dir = os.path.join(os.path.dirname(script_dir), 'chrome-extension', 'icons')
    source_dir = os.path.join(icons_dir, 'source')

    browser = find_browser()
    if not browser:
        print('Error: Chrome or Edge not found; set CHROME to its executable.')
        return 1

    with tempfile.TemporaryDirectory() as tmp:
        for size, (source, view_box) in sorted(ICONS.items()):
            with open(os.path.join(source_dir, source), encoding='utf-8') as f:
                svg = sized_svg(f.read(), size, view_box)
            svg_path = os.path.join(tmp, f'icon{size}.svg')
            with open(svg_path, 'w', encoding='utf-8') as f:
                f.write(svg)
            out_path = os.path.join(icons_dir, f'icon{size}.png')
            if os.path.exists(out_path):
                os.remove(out_path)
            subprocess.run([
                browser, '--headless=new', '--disable-gpu', '--hide-scrollbars',
                '--force-device-scale-factor=1', '--default-background-color=00000000',
                f'--user-data-dir={os.path.join(tmp, "profile")}',
                f'--window-size={size},{size}', f'--screenshot={out_path}',
                'file:///' + svg_path.replace('\\', '/'),
            ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
            if not os.path.isfile(out_path):
                print(f'Error: the browser did not write {out_path}')
                return 1
            print(f'Wrote icons/icon{size}.png from source/{source}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
