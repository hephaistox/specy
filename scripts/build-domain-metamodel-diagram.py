#!/usr/bin/env python3
"""Turn the standalone specy-DDD-metamodel.svg into an inline-able web diagram.

- drops the embedded @font-face rules (the page already loads EB Garamond and
  IBM Plex Sans Condensed from Google Fonts) and the fixed width/height
- namespaces the class names and ids so the inline SVG cannot clash with page CSS
- wraps every node (box + its labels) in an <a href="#section"> pointing to the
  matching section of the metamodel page
"""
import re
import sys

SRC, DST = sys.argv[1], sys.argv[2]

# (x0, y0) of the box's outer bounding box in the source SVG → section anchor
NODE_ANCHORS = {
    (1160, 238): "entity",                   # Identifier
    (1955, 298): "value-type",               # Field (value type)
    (1562, 314): "value-type",               # Value Type
    (1160, 324): "entity",                   # Field
    (125, 383): "organization",              # Organization
    (1955, 392): "value-type",               # Operation (value type)
    (1160, 437): "operation",                # Operation
    (182, 540): "bounded-context",           # Bounded Context
    (1160, 552): "entity",                   # Relationship
    (798, 623): "entity",                    # Entity / Aggregate
    (1160, 641): "state-machine",            # State Machine
    (1562, 641): "state-machine",            # State
    (1773, 641): "state-machine",            # Transition
    (241, 717): "domain-model-metamodel",    # Model
    (1160, 734): "command",                  # Command
    (1562, 734): "query",                    # Query
    (1968, 734): "event",                    # Event
    (1160, 825): "invariant",                # Invariant rule
    (1586, 844): "external-event",           # External Event
    (1836, 844): "internal-event",           # Internal Event
    (2085, 844): "temporal-event",           # Temporal Event
    (2335, 844): "error-event",              # Error Event
    (302, 874): "module",                    # Module
    (1160, 912): "agreement",                # Agreement
    (1562, 943): "reconciliation",           # Reconcilation (sic)
    (1935, 943): "escalation-chain",         # Escalation Chain
    (1160, 999): "interface",                # Service Provider Interface (SPI)
    (33, 1047): "application-service",       # Application Service
    (393, 1047): "interface",                # Interface
    (798, 1264): "domain-service",           # Domain Service
    (1562, 1264): "infrastructure-service",  # Infrastructure Service
    (1160, 1273): "operation",               # Operation (domain service)
}

svg = open(SRC, encoding="utf-8").read()

# --- root element: responsive, labelled ---
# keep every attribute of the root except the fixed width/height, add the responsive class
root = re.match(r"<svg\b[^>]*>", svg).group(0)
new_root = re.sub(r'\s(width|height)="\d+"', "", root)
new_root = new_root.replace("<svg ", '<svg class="dm-diagram" role="img" '
                            'aria-label="Specy Domain-Driven Design metamodel diagram" ', 1)
assert 'class="dm-diagram"' in new_root and 'width="' not in new_root, "root element rewrite failed"
svg = svg.replace(root, new_root, 1)

# --- style: drop embedded fonts, namespace classes ---
def fix_style(m):
    css = m.group(1)
    css = re.sub(r"@font-face\{[^}]*\}", "", css)
    css = css.replace(".b{", ".dm-b{").replace(".r{", ".dm-r{").replace(".t{", ".dm-t{")
    return "<style>" + css + "</style>"
svg = re.sub(r"<style>(.*?)</style>", fix_style, svg, count=1, flags=re.S)
svg = re.sub(r'class="([brt])"', lambda m: 'class="dm-%s"' % m.group(1), svg)
svg = svg.replace('id="sh"', 'id="dm-shadow"').replace("url(#sh)", "url(#dm-shadow)")
svg = svg.replace('id="logo"', 'id="dm-logo"')

# --- boxes: split the box group into one element per box ---
box_group = re.search(r'<g fill="#fbfbfb" stroke="#1b2935" stroke-width="2">\n(.*?)</g>', svg, re.S)
box_paths = re.findall(r'<path d="[^"]*"/>', box_group.group(1))

def box_origin(path):
    # path starts at "M{x0+1+r},{y0+1}" with r = 7.5
    m = re.match(r'<path d="M([\d.]+),([\d.]+) ', path)
    return (round(float(m.group(1)) - 8.5), round(float(m.group(2)) - 1))

def box_rect(path):
    xs = [float(v) for v in re.findall(r"[ML](-?[\d.]+),", path)]
    ys = [float(v) for v in re.findall(r"[ML]-?[\d.]+,(-?[\d.]+)", path)]
    return min(xs), min(ys), max(xs), max(ys)

boxes = []
for p in box_paths:
    origin = box_origin(p)
    if origin not in NODE_ANCHORS:
        sys.exit("no anchor for box at %s" % (origin,))
    boxes.append((NODE_ANCHORS[origin], box_rect(p), p))

# --- texts: attach each label to the box that contains its baseline start ---
texts = re.findall(r'<text [^>]*>.*?</text>', svg, re.S)
attached = {i: [] for i in range(len(boxes))}
loose = []
for t in texts:
    x = float(re.search(r' x="([\d.]+)"', t).group(1))
    y = float(re.search(r' y="([\d.]+)"', t).group(1))
    for i, (_, (x0, y0, x1, y1), _) in enumerate(boxes):
        if x0 <= x <= x1 and y0 <= y <= y1:
            attached[i].append(t)
            break
    else:
        loose.append(t)

nodes = []
for i, (anchor, _, path) in enumerate(boxes):
    label = " ".join(re.sub(r"<[^>]+>", "", t).strip() for t in attached[i][:1])
    nodes.append('<a href="#%s" class="dm-node" aria-label="%s"><path fill="#fbfbfb" stroke="#1b2935" '
                 'stroke-width="2" d="%s"/>%s</a>' % (anchor, label, re.search(r'd="([^"]*)"', path).group(1),
                                                       "".join(attached[i])))

svg = svg.replace(box_group.group(0), '<g class="dm-nodes">\n' + "\n".join(nodes) + "\n</g>")
for t in texts:
    if t not in loose:
        svg = svg.replace(t + "\n", "", 1)

open(DST, "w", encoding="utf-8").write(svg)
print("wrote %s (%d nodes, %d loose labels)" % (DST, len(nodes), len(loose)))
