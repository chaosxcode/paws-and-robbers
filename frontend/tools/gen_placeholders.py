#!/usr/bin/env python3
"""
gen_placeholders.py  --  PLACEHOLDER image generator for the "Paws & Robbers" slot.

Every asset is a colored rounded-rect (or gradient) + centered label placeholder,
written at the EXACT filename/size the game code loads, so the real art drop later
is a pure file-replacement. Idempotent: re-running overwrites in place.

Requires Pillow (PIL 10.x). Also copies the REAL mascot rig assets across.

Run:  python3 gen_placeholders.py
"""
import os
import glob
import shutil

from PIL import Image, ImageDraw, ImageFont

# --------------------------------------------------------------------------- #
# Paths
# --------------------------------------------------------------------------- #
GAME_ROOT   = "/home/x/Desktop/heist/game"
ASSETS      = os.path.join(GAME_ROOT, "public", "assets")
STORE_DIR   = os.path.join(GAME_ROOT, "store")

MASCOT_SRC_PARTS = "/home/x/Desktop/Spine Test/raccoon/parts_rig"
MASCOT_SRC_RIG   = "/home/x/Desktop/Spine Test/raccoon/rig_data.json"
MASCOT_DST_DIR   = os.path.join(ASSETS, "raccoon")
MASCOT_DST_PARTS = os.path.join(MASCOT_DST_DIR, "parts_rig")

# --------------------------------------------------------------------------- #
# Palette (on-theme hexes supplied by the brief)
# --------------------------------------------------------------------------- #
GOLD    = (255, 198, 59)    # #FFC63B  Loot Gold
CORAL   = (255, 107, 92)    # #FF6B5C  Sunset Coral
GRAPE   = (106, 63, 214)    # #6A3FD6  Vault Grape
MINT    = (43, 217, 192)    # #2BD9C0  Mint Pop
MAGENTA = (255, 79, 163)    # #FF4FA3  Neon Magenta
GBLACK  = (36, 26, 46)      # #241A2E  Grape-Black
CREAM   = (255, 243, 224)   # #FFF3E0  Cream Plaque

GREY    = (112, 105, 124)   # disabled-state neutral (derived from Grape-Black)


def hx(s):
    s = s.lstrip("#")
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #
def load_font(size):
    """Scalable default font (Pillow >=10.1 supports the size arg)."""
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def contrast_text(rgb):
    """Pick a palette text color (dark Grape-Black or light Cream) for contrast."""
    r, g, b = (c / 255.0 for c in rgb[:3])
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return GBLACK if lum > 0.55 else CREAM


def tint_white(rgb, amt):
    """Blend a color toward white by amt (0..1) -- used for the crew flash frames."""
    return tuple(int(c + (255 - c) * amt) for c in rgb[:3])


def op(color, transparent):
    """Ensure an opaque draw color on RGBA canvases."""
    if transparent and len(color) == 3:
        return color + (255,)
    return color


def wrap_text(draw, text, font, max_w):
    words = text.split()
    if not words:
        return [""]
    lines, cur = [], words[0]
    for w in words[1:]:
        trial = cur + " " + w
        if draw.textlength(trial, font=font) <= max_w:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    lines.append(cur)
    return lines


def draw_label(draw, center, box_wh, text, color, max_size, min_size=8, shadow=None):
    """Fit + center multi-line text within box_wh, shrinking font until it fits."""
    if not text:
        return
    cx, cy = center
    max_w = max(8, box_wh[0])
    max_h = max(8, box_wh[1])
    chosen = None
    size = max(min_size, int(max_size))
    while size >= min_size:
        font = load_font(size)
        lines = wrap_text(draw, text, font, max_w)
        asc, desc = font.getmetrics()
        line_h = asc + desc
        total_h = line_h * len(lines)
        widest = max(draw.textlength(ln, font=font) for ln in lines)
        if widest <= max_w and total_h <= max_h:
            chosen = (font, lines, line_h)
            break
        size -= 2
    if chosen is None:
        font = load_font(min_size)
        lines = wrap_text(draw, text, font, max_w)
        asc, desc = font.getmetrics()
        chosen = (font, lines, asc + desc)
    font, lines, line_h = chosen
    total_h = line_h * len(lines)
    y = cy - total_h / 2.0
    for ln in lines:
        lw = draw.textlength(ln, font=font)
        x = cx - lw / 2.0
        if shadow:
            off, scol = shadow
            draw.text((x + off, y + off), ln, font=font, fill=scol)
        draw.text((x, y), ln, font=font, fill=color)
        y += line_h


def vertical_gradient(size, top, bottom):
    """Full-bleed vertical gradient (PIL only, PNG/WebP-friendly compression)."""
    w, h = size
    col = Image.new("RGB", (1, h))
    px = col.load()
    for y in range(h):
        t = y / max(1, h - 1)
        px[0, y] = (
            int(top[0] + (bottom[0] - top[0]) * t),
            int(top[1] + (bottom[1] - top[1]) * t),
            int(top[2] + (bottom[2] - top[2]) * t),
        )
    return col.resize(size)


def ensure_dir(path):
    os.makedirs(path, exist_ok=True)


def save_img(img, path):
    ensure_dir(os.path.dirname(path))
    ext = os.path.splitext(path)[1].lower()
    if ext == ".png":
        img.save(path, format="PNG", optimize=True)
    else:  # .webp
        if img.mode == "RGBA":
            img.save(path, format="WEBP", lossless=True, method=4)
        else:
            img.save(path, format="WEBP", quality=92, method=4)


# --------------------------------------------------------------------------- #
# Core placeholder shapes
# --------------------------------------------------------------------------- #
def rect_tile(size, fill, label, transparent=False, shape="rrect",
              label_color=None, bg=GBLACK, border=None,
              radius_frac=0.16, margin_frac=0.05, max_size_frac=0.42):
    """A rounded-rect (or ellipse) fill + centered label placeholder tile."""
    w, h = size
    if transparent:
        img = Image.new("RGBA", size, (0, 0, 0, 0))
    else:
        img = Image.new("RGB", size, bg)
    d = ImageDraw.Draw(img)
    m = max(2, int(min(w, h) * margin_frac))
    box = [m, m, w - 1 - m, h - 1 - m]
    r = int(min(w, h) * radius_frac)
    fc = op(fill, transparent)
    bc = op(border, transparent) if border else None
    if shape == "ellipse":
        d.ellipse(box, fill=fc, outline=bc, width=max(2, int(min(w, h) * 0.02)) if bc else 0)
    else:
        d.rounded_rectangle(box, radius=r, fill=fc, outline=bc,
                            width=max(2, int(min(w, h) * 0.03)) if bc else 0)
    if label:
        lc = label_color or contrast_text(fill)
        lc = op(lc, transparent)
        pad = int(min(w, h) * 0.14)
        draw_label(d, (w / 2.0, h / 2.0),
                   (w - 2 * m - 2 * pad, h - 2 * m - 2 * pad),
                   label, lc, max_size=int(min(w, h) * max_size_frac))
    return img


def gradient_bg(size, top, bottom, label):
    """Full-bleed gradient + centered label (with a legibility shadow)."""
    img = vertical_gradient(size, top, bottom).convert("RGB")
    d = ImageDraw.Draw(img)
    w, h = size
    draw_label(d, (w / 2.0, h / 2.0), (w * 0.82, h * 0.30),
               label, CREAM, max_size=int(w * 0.16),
               shadow=(max(2, w // 300), GBLACK))
    return img


def raccoon_silhouette(size, fill):
    """A centered raccoon-ish rounded silhouette (head + ears + body + tail)."""
    w, h = size
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = w / 2.0
    fc = fill + (255,)
    # body (rounded)
    bw, bh = w * 0.46, h * 0.42
    by0 = h * 0.44
    d.rounded_rectangle([cx - bw / 2, by0, cx + bw / 2, by0 + bh],
                        radius=int(bw * 0.35), fill=fc)
    # head
    hr = w * 0.20
    hy = h * 0.34
    d.ellipse([cx - hr, hy - hr, cx + hr, hy + hr], fill=fc)
    # ears
    er = w * 0.085
    for ex in (cx - hr * 0.72, cx + hr * 0.72):
        d.ellipse([ex - er, hy - hr * 0.95 - er, ex + er, hy - hr * 0.95 + er], fill=fc)
    # snout
    sr = w * 0.075
    d.ellipse([cx - sr, hy + hr * 0.15 - sr, cx + sr, hy + hr * 0.15 + sr],
              fill=GBLACK + (255,))
    # tail (stack of ellipses curving to the side)
    tx, ty = cx + bw * 0.55, by0 + bh * 0.55
    tr = w * 0.075
    for i in range(4):
        seg = GBLACK + (255,) if i % 2 else fc
        d.ellipse([tx - tr, ty - tr, tx + tr, ty + tr], fill=seg)
        tx += tr * 0.9
        ty -= tr * 0.5
        tr *= 0.92
    return img


# --------------------------------------------------------------------------- #
# Manifests
# --------------------------------------------------------------------------- #
# Symbols: distinct color per symbol so tokens are visually distinguishable,
# anchored on the palette for the key symbols and filled out with distinct
# on-theme hues for the rest.
SYMBOL_COLORS = {
    "W":  GOLD,            # wild -> gold
    "H1": CORAL,
    "H2": GRAPE,
    "H3": MINT,
    "H4": MAGENTA,
    "H5": hx("#FF8C1A"),   # orange
    "L1": hx("#A8E020"),   # yellow-green
    "L2": hx("#35D65E"),   # green
    "L3": hx("#23C4E0"),   # cyan
    "L4": hx("#3D7BE0"),   # blue
    "SC": hx("#A84FE0"),   # scatter -> purple
    "CN": hx("#FF5C7A"),   # coin -> rose
    "MD": hx("#5A5AE0"),   # medal -> indigo
}
SYMBOLS = ["W", "H1", "H2", "H3", "H4", "H5",
           "L1", "L2", "L3", "L4", "SC", "CN", "MD"]

CREW = {
    "collector": MINT,
    "payer":     GOLD,
    "doubler":   MAGENTA,
    "lookout":   GRAPE,
}

BG = {
    # name       top       bottom    label
    "bg_base":  (GRAPE,    GBLACK,   "BASE"),
    "bg_vault": (MAGENTA,  GBLACK,   "VAULT"),
    "bg_fs":    (MINT,     GRAPE,    "FREE SPINS"),
    "bg_menu":  (CORAL,    GRAPE,    "MENU"),
}

# banners: (filename, size, label, fill)
BANNERS = [
    ("banner_nice.webp",          (760, 360),  "NICE",          MINT),
    ("banner_big.webp",           (900, 420),  "BIG",           GOLD),
    ("banner_mega.webp",          (960, 460),  "MEGA",          CORAL),
    ("banner_epic.webp",          (1000, 480), "EPIC",          GRAPE),
    ("banner_legendary.webp",     (1080, 620), "LEGENDARY",     MAGENTA),
    ("banner_vault_cracked.webp", (900, 420),  "VAULT CRACKED", GRAPE),
    ("plaque_mini.webp",          (320, 320),  "MINI",          MINT),
    ("plaque_minor.webp",         (320, 320),  "MINOR",         GOLD),
    ("plaque_major.webp",         (320, 320),  "MAJOR",         CORAL),
    ("plaque_grand.webp",         (320, 320),  "GRAND",         MAGENTA),
    ("card_get_bonus.webp",       (360, 520),  "GET BONUS",     GRAPE),
]

# UI 128x128 rounded-square buttons: (filename, glyph, fill, text_color)
UI_BUTTONS = [
    ("btn_turbo.webp",     "TURBO", GRAPE, CREAM),
    ("btn_auto.webp",      "AUTO",  GRAPE, CREAM),
    ("btn_bet_minus.webp", "-",     GRAPE, CREAM),
    ("btn_bet_plus.webp",  "+",     GRAPE, CREAM),
    ("btn_sound.webp",     "SND",   GRAPE, CREAM),
    ("btn_menu.webp",      "MENU",  GRAPE, CREAM),
    ("btn_info.webp",      "INFO",  GRAPE, CREAM),
    ("btn_collect.webp",   "OK",    GOLD,  GBLACK),
]

# UI spin buttons 220x220 circular: (filename, fill, text_color)
SPIN_BUTTONS = [
    ("spin_idle.webp",     GOLD,  GBLACK),
    ("spin_press.webp",    CORAL, CREAM),
    ("spin_disabled.webp", GREY,  hx("#B9B3C4")),
]

# Tiles: (filename, size, label, fill)
TILES = [
    ("reel_frame.webp",   (720, 980),  "REEL FRAME",   GRAPE),
    ("getaway_sack.webp", (120, 520),  "GETAWAY SACK", CORAL),
    ("vault_meter.webp",  (680, 220),  "VAULT METER",  MINT),
    ("dock_plate.webp",   (300, 220),  "DOCK PLATE",   GRAPE),
]


# --------------------------------------------------------------------------- #
# Generation
# --------------------------------------------------------------------------- #
def generate_images():
    counts = {}

    # ---- symbols -------------------------------------------------------- #
    d = os.path.join(ASSETS, "symbols")
    for sym in SYMBOLS:
        img = rect_tile((300, 300), SYMBOL_COLORS[sym], sym)
        save_img(img, os.path.join(d, f"{sym}.webp"))
    counts["symbols"] = len(SYMBOLS)

    # ---- crew (base + _fire flash frame) -------------------------------- #
    d = os.path.join(ASSETS, "crew")
    n = 0
    for name, color in CREW.items():
        base = rect_tile((300, 300), color, name.upper())
        save_img(base, os.path.join(d, f"{name}.webp"))
        n += 1
        fire = rect_tile((300, 300), tint_white(color, 0.6), name.upper(),
                         bg=tint_white(GBLACK, 0.25))
        save_img(fire, os.path.join(d, f"{name}_fire.webp"))
        n += 1
    counts["crew"] = n

    # ---- backgrounds ---------------------------------------------------- #
    d = os.path.join(ASSETS, "bg")
    for name, (top, bottom, label) in BG.items():
        img = gradient_bg((1080, 1920), top, bottom, label)
        save_img(img, os.path.join(d, f"{name}.webp"))
    counts["bg"] = len(BG)

    # ---- banners / plaques / card --------------------------------------- #
    d = os.path.join(ASSETS, "banners")
    n = 0
    for fname, size, label, fill in BANNERS:
        img = rect_tile(size, fill, label)
        save_img(img, os.path.join(d, fname))
        n += 1
    # panel9: rounded chrome panel for 9-slice (transparent corners, no label)
    panel = rect_tile((96, 96), CREAM, "", transparent=True,
                      border=GBLACK, radius_frac=0.28, margin_frac=0.08)
    save_img(panel, os.path.join(d, "panel9.webp"))
    n += 1
    counts["banners"] = n

    # ---- UI ------------------------------------------------------------- #
    d = os.path.join(ASSETS, "ui")
    n = 0
    # logo (transparent, wordmark plaque)
    logo = rect_tile((820, 420), GOLD, "PAWS & ROBBERS", transparent=True,
                     label_color=GBLACK, radius_frac=0.12, max_size_frac=0.24)
    save_img(logo, os.path.join(d, "logo.webp"))
    n += 1
    # spin buttons (transparent, circular)
    for fname, fill, tcol in SPIN_BUTTONS:
        img = rect_tile((220, 220), fill, "SPIN", transparent=True,
                        shape="ellipse", label_color=tcol, max_size_frac=0.28)
        save_img(img, os.path.join(d, fname))
        n += 1
    # small square buttons (transparent, rounded-square)
    for fname, glyph, fill, tcol in UI_BUTTONS:
        img = rect_tile((128, 128), fill, glyph, transparent=True,
                        label_color=tcol, radius_frac=0.22, max_size_frac=0.42)
        save_img(img, os.path.join(d, fname))
        n += 1
    # chrome_sheet (opaque)
    chrome = rect_tile((512, 512), CREAM, "CHROME SHEET",
                       label_color=GBLACK, border=GRAPE)
    save_img(chrome, os.path.join(d, "chrome_sheet.webp"))
    n += 1
    counts["ui"] = n

    # ---- tiles ---------------------------------------------------------- #
    d = os.path.join(ASSETS, "tiles")
    for fname, size, label, fill in TILES:
        img = rect_tile(size, fill, label)
        save_img(img, os.path.join(d, fname))
    counts["tiles"] = len(TILES)

    # ---- store (PNG) ---------------------------------------------------- #
    ensure_dir(STORE_DIR)
    bg_path = os.path.join(STORE_DIR, "PawsRobbers-BG.png")
    fg_path = os.path.join(STORE_DIR, "PawsRobbers-FG.png")
    logo_path = os.path.join(STORE_DIR, "ProviderName-Logo.png")

    store_bg = vertical_gradient((1200, 1200), GOLD, MAGENTA).convert("RGB")
    save_img(store_bg, bg_path)

    store_fg = raccoon_silhouette((1200, 1200), GRAPE)
    save_img(store_fg, fg_path)

    provider = rect_tile((500, 200), GRAPE, "PROVIDER", transparent=True,
                         label_color=CREAM, radius_frac=0.14, max_size_frac=0.5)
    save_img(provider, logo_path)
    counts["store"] = 3

    bg_sz = os.path.getsize(bg_path)
    fg_sz = os.path.getsize(fg_path)
    combined = bg_sz + fg_sz
    print(f"[store] BG={bg_sz:,} B  FG={fg_sz:,} B  combined={combined:,} B")
    assert combined < 3_000_000, f"store BG+FG combined {combined} exceeds 3MB budget"

    return counts


def copy_mascot():
    """Copy the REAL mascot rig assets across, preserved exactly."""
    ensure_dir(MASCOT_DST_PARTS)
    parts = sorted(glob.glob(os.path.join(MASCOT_SRC_PARTS, "*.png")))
    if not parts:
        raise FileNotFoundError(f"No mascot PNGs found in {MASCOT_SRC_PARTS}")
    for p in parts:
        shutil.copy2(p, os.path.join(MASCOT_DST_PARTS, os.path.basename(p)))
    if not os.path.isfile(MASCOT_SRC_RIG):
        raise FileNotFoundError(f"Missing rig_data.json at {MASCOT_SRC_RIG}")
    shutil.copy2(MASCOT_SRC_RIG, os.path.join(MASCOT_DST_DIR, "rig_data.json"))
    print(f"[mascot] copied {len(parts)} parts + rig_data.json -> {MASCOT_DST_DIR}")
    return len(parts)


def main():
    counts = generate_images()
    parts = copy_mascot()
    print("\n=== gen_placeholders summary ===")
    for k in ["symbols", "crew", "bg", "banners", "ui", "tiles", "store"]:
        print(f"  {k:9s}: {counts[k]}")
    print(f"  mascot   : {parts} parts + rig_data.json")
    print("done.")


if __name__ == "__main__":
    main()
