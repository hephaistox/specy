#!/usr/bin/env python3
"""Turn a generated metamodel diagram (skill repo, src/diagrams/) into an inline-able web SVG.

Usage: build-metamodel-diagram.py SRC.svg DST.svg "aria label"

- drops the embedded @font-face rules (the page loads the fonts from Google Fonts) and the
  fixed width/height so the diagram scales with its container
- namespaces the class names and ids so the inline SVG cannot clash with page CSS
- turns every <g class="node" data-anchor="section"> into <a href="#section"> so clicking a
  node jumps to the matching section of the page; the frame of a group (a package), when the
  diagram has any, links to its section the same way
The hand-built DDD diagram has its own converter (build-domain-metamodel-diagram.py).
"""
import html
import re
import sys

SRC, DST, LABEL = sys.argv[1], sys.argv[2], sys.argv[3]
svg = open(SRC, encoding="utf-8").read()

root = re.match(r"<svg\b[^>]*>", svg).group(0)
new_root = re.sub(r'\s(width|height)="\d+"', "", root)
new_root = new_root.replace("<svg ", '<svg class="dm-diagram" role="img" aria-label="%s" ' % html.escape(LABEL, quote=True), 1)
assert 'width="' not in new_root, "root element rewrite failed"
svg = svg.replace(root, new_root, 1)

def fix_style(m):
    css = re.sub(r"@font-face\{[^}]*\}", "", m.group(1))
    for c in "brtc":
        css = css.replace(".%s{" % c, ".dm-%s{" % c)
    return "<style>" + css + "</style>"
svg = re.sub(r"<style>(.*?)</style>", fix_style, svg, count=1, flags=re.S)
svg = re.sub(r'class="([brtc])"', lambda m: 'class="dm-%s"' % m.group(1), svg)
svg = svg.replace('id="sh"', 'id="dm-shadow"').replace("url(#sh)", "url(#dm-shadow)")
svg = svg.replace('id="logo"', 'id="dm-logo"')

count = 0
def link(m):
    global count
    count += 1
    return '<a href="#%s" class="dm-node" aria-label="%s">%s</a>' % (m.group(1), m.group(2), m.group(3))
svg = re.sub(r'<g class="node" data-anchor="([^"]+)" data-label="([^"]+)">(.*?)</g>', link, svg, flags=re.S)
assert count and "<g class=\"node\"" not in svg, "node conversion failed"

svg, groups = re.subn(r'<g class="group" data-anchor="([^"]+)" data-label="([^"]+)">(.*?)</g>',
                      r'<a href="#\1" class="dm-group" aria-label="\2">\3</a>', svg, flags=re.S)
assert "<g class=\"group\"" not in svg, "group conversion failed"

open(DST, "w", encoding="utf-8").write(svg)
print("wrote %s (%d nodes%s)" % (DST, count, ", %d groups" % groups if groups else ""))
