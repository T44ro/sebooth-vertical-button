"""Draws the pictures of the kiosk's first page into src/renderer/assets/landing: the booth crew (Kamera, Strip, Film),
the lamp mirror around the live preview and the curtain behind it. Everybody wears the eyes of the Sebooth logo, read from
seboothLogoParts.ts. Re-run after editing: python scripts/draw-landing-art.py
Needs numpy, Pillow and https://github.com/cloveric/claude-drawing-skill in ~/.claude/skills.
"""
import os, re, sys
from pathlib import Path
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.expanduser('~/.claude/skills/claude-drawing-skill/lib'))
import cartoon
from cartoon import Cartoon, _c
from core import blur, spline

INK, WHITE, COOL = '#00113a', '#ffffff', '#c3d2fa'
ORANGE, ORANGE_D, ORANGE_L = '#fe6b00', '#d94600', '#ff9a4a'
SUN, SUN_D, SUN_L = '#ffc928', '#f59b00', '#ffe48a'
ROYAL, SKY = '#1d43c4', '#6f9bff'
MOUTH, TONGUE, BLUSH = '#5a0f30', '#ff6a5b', '#ff9b86'
cartoon.INK, cartoon.WHITE = INK, WHITE
E, R = Cartoon.ellipse_pts, Cartoon.rrect_pts

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / 'src/renderer/assets/landing'


# ------------------------------------------------------------------ the logo's face, from its own path data
def svg_path(d, n=14):
    out, cur = [], np.zeros(2)
    for cmd, args in re.findall(r'([MLCHVZ])([^MLCHVZ]*)', d):
        v = [float(x) for x in re.findall(r'-?\d*\.?\d+(?:e-?\d+)?', args)]
        if cmd in 'ML':
            for i in range(0, len(v), 2): cur = np.array(v[i:i + 2]); out.append(cur)
        elif cmd == 'H':
            for x in v: cur = np.array([x, cur[1]]); out.append(cur)
        elif cmd == 'V':
            for y in v: cur = np.array([cur[0], y]); out.append(cur)
        elif cmd == 'C':
            for i in range(0, len(v), 6):
                p1, p2, p3 = (np.array(v[i + k:i + k + 2]) for k in (0, 2, 4))
                for t in np.linspace(0, 1, n + 1)[1:]:
                    out.append((1 - t) ** 3 * cur + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t * t * p2 + t ** 3 * p3)
                cur = p3
    return np.array(out, np.float32)


_parts = (REPO / 'src/renderer/components/brand/seboothLogoParts.ts').read_text(encoding='utf-8')
LOGO = {f'{k}_{p}': svg_path(re.search(rf'EYE_{k} = \{{[^}}]*{p}: "([^"]+)"', _parts).group(1)) for k in ('LEFT', 'RIGHT') for p in ('body', 'white')}
FACE_C = np.array([509.0, 136.0], np.float32)          # centre of the two eyes in the logo's own units


def densify(P, step=6):
    return Cartoon.densify(P, step)


def eyes(c, X, scale, ball=ORANGE, ball_d=ORANGE_D, pupil=INK, width=9, glint=True, gaze=1):
    """the logo's O-O eyes: X maps local points (centre of the eyes = 0, 0) to the sheet"""
    for k in ('LEFT', 'RIGHT'):
        body = densify(X((LOGO[f'{k}_body'] - FACE_C) * scale * [gaze, 1]))
        F = c.fill(body, ball, slop=2)
        c.shade(body, ball_d, (-10 * scale / 1.7, -9 * scale / 1.7), clip=F)
        c.outline(body, width, 0.3)
        pup = densify(X((LOGO[f'{k}_white'] - FACE_C) * scale * [gaze, 1]), 3)
        c.fill(pup, pupil, slop=0, wander=0.2, knock=False, kind='shade')
        if glint:
            g = (LOGO[f'{k}_white'].mean(0) - FACE_C) * [gaze, 1] + [11 * gaze, -22]
            c.fill(X(E(g[0] * scale, g[1] * scale, 8.5 * scale, 11 * scale, -18 * gaze)), WHITE, slop=0, wander=0, knock=False, kind='shade')


def lids(c, X, scale, colour, width=9, gaze=1):
    """closed eyes, drawn on a sheet of their own and flashed over the open ones"""
    for k in ('LEFT', 'RIGHT'):
        P = (LOGO[f'{k}_body'] - FACE_C) * scale * [gaze, 1]
        body = densify(X(P))
        c.fill(body, colour, slop=0, wander=0.1)
        c.outline(body, width, 0.3)
        m, w = P.mean(0), np.ptp(P[:, 0]) * 0.36
        c.line(X([(m[0] - w, m[1] - 4), (m[0], m[1] + 20 * scale / 1.7), (m[0] + w, m[1] - 4)]), width * 1.15, (8, 8))


# ------------------------------------------------------------------ outlines of merged shapes
_NB = [(0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1), (-1, 0), (-1, 1)]


def trace(m, sigma=3.0):
    """ordered outline of a mask (Moore tracing), smoothed so it inks like a drawn curve"""
    b = np.pad(np.asarray(m) > 0.5, 1)
    ys, xs = np.nonzero(b)
    i = np.lexsort((xs, ys))[0]
    start = p = (int(ys[i]), int(xs[i])); back, out, first = 4, [p], None
    for _ in range(200000):
        for k in range(1, 9):
            d = (back + k) % 8
            q = (p[0] + _NB[d][0], p[1] + _NB[d][1])
            if b[q]: break
        if p == start:
            if first is None: first = d
            elif d == first: break
        p, back = q, (d + 4) % 8
        if d % 2: back = (d + 5) % 8
        out.append(p)
    P = np.array(out[:-1], np.float32)[:, ::-1] - 1
    r = int(sigma * 3)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2); k /= k.sum()
    W = np.vstack([P[-r:], P, P[:r]])
    S = np.stack([np.convolve(W[:, j], k, 'valid') for j in (0, 1)], 1)
    return S[::3].astype(np.float32)


def cap(p0, p1, r0, r1=None, n=12):
    """a capsule (finger, sleeve) as points"""
    p0, p1 = np.asarray(p0, np.float32), np.asarray(p1, np.float32); r1 = r0 if r1 is None else r1
    a = np.arctan2(*(p1 - p0)[::-1])
    t1, t0 = a + np.linspace(-np.pi / 2, np.pi / 2, n), a + np.linspace(np.pi / 2, 3 * np.pi / 2, n)
    return np.vstack([p1 + r1 * np.stack([np.cos(t1), np.sin(t1)], 1), p0 + r0 * np.stack([np.cos(t0), np.sin(t0)], 1)])


def merged(c, shapes, colour, shade=None, off=(8, 9), width=9, weight=0.35, sigma=3.0):
    """several shapes painted and inked as one"""
    m = np.max([c.mask(densify(s)) for s in shapes], 0)
    P = trace(m, sigma)
    F = c.fill(P, colour, slop=2)
    if shade: c.shade(P, shade, off, clip=F)
    c.outline(P, width, weight)
    return F


# ------------------------------------------------------------------ limbs
def hose(c, pts, width=24):
    """a rubber-hose arm or leg with one light streak"""
    P = c.line(pts, width, taper=(0, 0), press=0.03, jitter=0.6)
    c.glint(P[int(len(P) * 0.22):int(len(P) * 0.72)] + np.array([-width * 0.2, -width * 0.12], np.float32), width * 0.17, '#41588f', taper=(14, 22))


def glove(c, x, y, s, ang, kind, flip=1, width=8, cuff=True):
    """cartoon glove; ang = where the fingers point (degrees, counter-clockwise), s = palm radius"""
    X = lambda p: Cartoon.place(np.asarray(p, np.float32) * [1, flip], x, y, s, ang)
    if cuff:
        c.shape(densify(X(R(-1.42, -0.74, -0.78, 0.74, 0.26, step=0.1)), 4), WHITE, shade=(COOL, 6, 7), width=width, slop=1.5)
    palm = E(0, 0, 1.0, 0.94)
    fingers = {
        'peace': [cap((0.4, -0.42), (2.02, -0.98), 0.31, 0.29), cap((0.5, 0.06), (2.16, 0.2), 0.32, 0.29), cap((0.5, 0.56), (0.82, 0.62), 0.3)],
        'open': [cap((0.45, -0.5), (1.78, -0.98), 0.31, 0.28), cap((0.6, 0.0), (2.04, -0.02), 0.32, 0.29), cap((0.45, 0.5), (1.74, 0.92), 0.31, 0.28), cap((-0.1, -0.66), (0.5, -1.62), 0.32, 0.28)],
        'thumb': [cap((0.45, -0.46), (0.86, -0.46), 0.3), cap((0.5, 0.0), (0.96, 0.02), 0.31), cap((0.45, 0.48), (0.82, 0.5), 0.3), cap((-0.1, -0.5), (0.02, -1.72), 0.34, 0.3)],
        'fist': [cap((0.45, -0.46), (0.8, -0.46), 0.31), cap((0.5, 0.0), (0.9, 0.02), 0.32), cap((0.45, 0.48), (0.78, 0.5), 0.31)],
    }[kind]
    merged(c, [X(f) for f in [palm] + fingers], WHITE, COOL, (s * 0.16, s * 0.2), width, sigma=2.2)
    w = width * 0.62
    crease = lambda *p: c.line(X(p), w, (3, 5))
    if kind == 'peace':
        merged(c, [X(cap((-0.28, -0.62), (0.4, 0.3), 0.3, 0.27))], WHITE, COOL, (s * 0.06, s * 0.1), width * 0.85, sigma=1.8)
        crease((0.86, 0.34), (0.66, 0.3))
    elif kind == 'open':
        crease((-0.3, -0.36), (-0.06, 0.1), (-0.2, 0.5))
    else:
        for v in (-0.23, 0.26): crease((1.02, v), (0.6, v * 0.96), (0.36, v * 0.9))


def sneaker(c, x, y, s, flip=1, colour=ORANGE, dark=ORANGE_D, rot=0, width=9):
    """a chunky high-top seen from the side; (x, y) is the ankle, flip = -1 points the toe left"""
    X = lambda p: Cartoon.place(np.asarray(p, np.float32) * [flip, 1], x, y, s, rot)
    upper = spline(np.array([(-0.5, -0.62), (-0.62, -0.1), (-0.66, 0.5), (0.4, 0.62), (1.62, 0.6), (1.66, 0.24), (1.28, 0.0), (0.82, -0.16), (0.46, -0.6)], np.float32), per=8)
    upper = X(np.vstack([upper, [(-0.5, -0.62)]]))
    F = c.shape(densify(upper, 4), colour, shade=(dark, -flip * s * 0.1, s * 0.14), width=width)
    toe = c.mask(X(E(1.52, 0.56, 0.56, 0.56))) * c.mask(upper)
    c.fill(toe, WHITE, slop=0, knock=False, kind='shade')
    c.line(X(E(1.52, 0.56, 0.56, 0.56, a0=188, a1=248)), width * 0.7, (3, 4))
    sole = R(-0.8, 0.46, 1.8, 0.82, 0.17, step=0.08)
    c.shape(densify(X(sole), 4), WHITE, shade=(COOL, 0, s * 0.1), width=width, slop=1.5)
    c.line(X([(-0.66, 0.66), (1.66, 0.66)]), width * 0.42, (4, 6), smooth=False)
    for ex, ey in ((0.62, -0.4), (0.84, -0.17), (1.12, -0.05)):      # laces: from the front edge inwards
        lace = X([(ex - 0.02, ey + 0.02), (ex - 0.36, ey + 0.17)])
        c.line(lace, width * 1.5, (1, 1), smooth=False, rough=False)
        c.glint(lace, width * 0.8, WHITE, taper=(1, 1), smooth=False, kind='lace')

# ------------------------------------------------------------------ the two friends on every photo
SKIN_A, SKIN_B, HAIR = '#f0b184', '#b87445', '#2b1633'


def _grin(c, X, x, y, s, w, tongue=False):
    m = X(np.array([(x - 11 * s, y - 2 * s), (x, y + 1 * s), (x + 11 * s, y - 2 * s), (x + 8 * s, y + 9 * s), (x, y + 13 * s), (x - 8 * s, y + 9 * s)]))
    m = spline(np.vstack([m, m[:1]]), per=8)
    c.fill(m, MOUTH, slop=0, knock=False, kind='shade'); c.outline(m, w * 0.8, 0)
    if tongue:
        t = X(R(x - 5.5 * s, y + 4 * s, x + 5.5 * s, y + 21 * s, 5 * s, step=2))
        c.fill(t, TONGUE, slop=0, kind='shade'); c.outline(densify(t, 3), w * 0.75, 0); c.line(X([(x, y + 8 * s), (x, y + 15 * s)]), w * 0.5, (1, 2), smooth=False)


def friends(c, X, pose='smile', w=5.5):
    """local space: the photo is about 240 x 180 with 0, 0 in the middle; clip by drawing the frame afterwards"""
    sm = lambda P: spline(np.vstack([P, P[:1]]), per=8)
    # right: curly hair, royal shirt
    c.shape(densify(X(R(4, 62, 128, 150, 40)), 4), WHITE, shade=(COOL, 8, 4), width=w, slop=1)
    bx, by = 58, 2
    curls = [(bx + np.cos(a) * 34, by - 20 + np.sin(a) * 27, 17) for a in np.linspace(np.pi * 0.98, np.pi * 2.02, 7)] + [(bx, by - 26, 30)]
    merged(c, [X(E(x, y, r, r)) for x, y, r in curls], HAIR, width=w, sigma=2)
    c.shape(X(E(bx - 35, by + 8, 8, 10)), SKIN_B, width=w * 0.8, slop=0); c.shape(X(E(bx + 35, by + 8, 8, 10)), SKIN_B, width=w * 0.8, slop=0)
    c.shape(X(E(bx, by + 8, 33, 37)), SKIN_B, shade=('#97592f', 6, 6), width=w, slop=1)
    merged(c, [X(E(bx - 18, by - 21, 14, 11)), X(E(bx + 2, by - 25, 15, 11)), X(E(bx + 20, by - 20, 12, 10))], HAIR, width=w * 0.7, sigma=1.6)
    # left: hijab
    hj = sm(np.array([(-58, -50), (-100, -32), (-106, 18), (-118, 92), (-60, 110), (4, 92), (-10, 20), (-16, -32)], np.float32))
    c.shape(densify(X(hj), 4), '#3f6ee8', shade=('#2b55cf', 9, 8), width=w, slop=1)
    gx, gy = -58, 8
    c.shape(X(E(gx, gy, 31, 35)), SKIN_A, shade=('#d88d5c', 5, 5), width=w, slop=1)
    c.line(X([(-84, 46), (-58, 60), (-26, 48)]), w * 0.8, (4, 5))
    if pose == 'smile':
        for ex in (gx - 13, gx + 13, bx - 13, bx + 13):
            ey = (gy if ex < 0 else by + 8) - 4
            c.line(X([(ex - 7, ey + 3), (ex, ey - 5), (ex + 7, ey + 3)]), w, (2, 3))
        _grin(c, X, gx, gy + 10, 1, w); _grin(c, X, bx, by + 18, 1, w)
    else:
        for ex in (gx - 13, gx + 13):
            c.fill(X(E(ex, gy - 6, 8.5, 10)), WHITE, slop=0, knock=False, kind='shade'); c.outline(X(E(ex, gy - 6, 8.5, 10)), w * 0.6, 0)
            c.ink_fill(X(E(ex + 1.5, gy - 5, 4.2, 5.2)))
        c.fill(X(E(gx, gy + 18, 7, 9)), MOUTH, slop=0, knock=False, kind='shade'); c.outline(X(E(gx, gy + 18, 7, 9)), w * 0.8, 0)
        glasses = [X(R(bx - 30, by - 6, bx - 3, by + 14, 8, step=3)), X(R(bx + 3, by - 6, bx + 30, by + 14, 8, step=3)), X(R(bx - 6, by - 5, bx + 6, by + 1, 1, step=3))]
        merged(c, glasses, ORANGE, width=w, sigma=1.2)
        for gx2 in (bx - 22, bx + 10): c.glint(X([(gx2, by + 6), (gx2 + 7, by - 1)]), w * 0.9, WHITE, taper=(1, 2), smooth=False)
        _grin(c, X, bx, by + 21, 1, w, tongue=True)
    for cx2, cy2 in ((gx - 20, gy + 9), (gx + 20, gy + 9)): c.blush(*X([(cx2, cy2)])[0], 6, 4.5, '#ff7f6a')
    # a peace sign in the corner
    if pose == 'smile':
        hx, hy = -98, 52
        merged(c, [X(E(hx, hy, 13, 13)), X(cap((hx - 3, hy - 8), (hx - 13, hy - 34), 5.2)), X(cap((hx + 4, hy - 8), (hx + 7, hy - 36), 5.2))], SKIN_A, width=w * 0.85, sigma=1.4)


def ribbon(pts, per=14):
    """a curved strip of film or paper: returns at(s, u) -> sheet, s along it in px, u across it; and its length"""
    P = spline(np.asarray(pts, np.float32), per=per)
    seg = np.hypot(*np.diff(P, axis=0).T); s = np.concatenate([[0], np.cumsum(seg)])
    T = np.gradient(P, axis=0); T /= np.linalg.norm(T, axis=1, keepdims=True)

    def at(sv, u):
        sv, u = np.broadcast_arrays(np.asarray(sv, np.float32), np.asarray(u, np.float32))
        x, y, tx, ty = (np.interp(sv, s, a) for a in (P[:, 0], P[:, 1], T[:, 0], T[:, 1]))
        return np.stack([x - ty * u, y + tx * u], -1).astype(np.float32)
    return at, float(s[-1])


def photo(pose, bg, w=240, h=180, k=2.6):
    """one printed photo of the two friends, as an RGB array"""
    c = Cartoon(int(w * k), int(h * k), seed=5, boil=0, slop=1, rough=False)
    c.fill(np.array([(-20, -20), (w * k + 20, -20), (w * k + 20, h * k + 20), (-20, h * k + 20)], np.float32), bg, slop=0, wander=0)
    friends(c, lambda p: np.asarray(p, np.float32) * k + [w * k / 2, h * k / 2], pose, 5.4 * k)
    return np.asarray(rgba(c).convert('RGB'), np.float32) / 255


def paste(c, tex, clip, cx, cy, w, h, rot=0, kind='shade'):
    """print an RGB array inside `clip`: it covers a w x h rectangle centred on (cx, cy), turned by rot degrees"""
    n, m = max(2, int(round(h))), max(2, int(round(w)))
    tex = np.asarray(Image.fromarray((tex * 255).astype(np.uint8)).resize((m, n), Image.LANCZOS), np.float32) / 255
    sl, M = c._region(clip, 1)
    t = np.deg2rad(rot); x, y = c.XX[sl] - cx, c.YY[sl] - cy
    u = np.clip(x * np.cos(t) - y * np.sin(t) + m / 2 - 0.5, 0, m - 1.001)
    v = np.clip(x * np.sin(t) + y * np.cos(t) + n / 2 - 0.5, 0, n - 1.001)
    i, j = v.astype(int), u.astype(int); fv, fu = (v - i)[..., None], (u - j)[..., None]
    i1, j1 = np.minimum(i + 1, n - 1), np.minimum(j + 1, m - 1)
    col = (tex[i, j] * (1 - fu) + tex[i, j1] * fu) * (1 - fv) + (tex[i1, j] * (1 - fu) + tex[i1, j1] * fu) * fv
    c._put(c._g(kind), sl, M, col.astype(np.float32))


def shadow(c, x, y, rx, ry=15):
    """a soft-edged pool of shade under the shoes (kept translucent on export)"""
    yy, xx = c.YY, c.XX
    d = ((xx - x) / rx) ** 2 + ((yy - y) / ry) ** 2
    c.floor = np.maximum(getattr(c, 'floor', 0), np.clip((1.12 - d) / 0.24, 0, 1) * 0.3)


# ------------------------------------------------------------------ export
def rgba(c, boil=0):
    """the drawing without its sheet of paper: premultiplied paint under re-traced ink -> straight RGBA"""
    PC, PA = np.zeros((c.H, c.W, 3), np.float32), np.zeros((c.H, c.W), np.float32)
    for g in sorted((g for g in c.paint if g != 'lace'), key=lambda g: (c._prio(g), c.created.index(g))):
        pc, pa = c.paint[g]
        PC = PC * (1 - pa[..., None]) + pc; PA = PA * (1 - pa) + pa
    IA = np.zeros((c.H, c.W), np.float32)
    for ia in c.ink.values(): IA = 1 - (1 - IA) * (1 - ia)
    if c.boil: IA, = c._warp([IA], *c._field(boil + 1, c.boil))
    PC = PC * (1 + (c.grain - 1) * 0.6)[..., None]
    fl = getattr(c, 'floor', np.zeros_like(PA))
    A = 1 - (1 - PA) * (1 - IA)
    rgb = PC * (1 - IA[..., None]) + _c(INK) * IA[..., None]
    if 'lace' in c.paint:                                        # white on top of the ink: laces
        lc, la = c.paint['lace']; rgb = rgb * (1 - la[..., None]) + lc; A = 1 - (1 - A) * (1 - la)
    rgb = rgb + _c(INK) * (fl * (1 - A))[..., None]; A = A + fl * (1 - A)
    out = np.dstack([np.clip(rgb / np.maximum(A, 1e-4)[..., None], 0, 1), np.clip(A, 0, 1)])
    return Image.fromarray((out * 255 + 0.5).astype(np.uint8), 'RGBA')


# ------------------------------------------------------------------ the crew
def kamera(blink=False):
    """the mascot: the logo's face (O-O eyes, slot mouth, photo tongue) on a camera body"""
    W, H, ROT = 940, 1080, 5
    c = Cartoon(W, H, seed=11, boil=4.2, slop=3.5, rough=False)
    B = lambda p: Cartoon.place(p, 470, 470, 1, ROT)          # body space: centre of the body = 0, 0
    if blink:
        lids(c, lambda p: B(np.asarray(p) + [0, -52]), 1.72, ORANGE)
        return c
    shadow(c, 470, 1032, 300)

    # legs and shoes, then the far arm (hand on the hip): the body covers where they start
    hose(c, [B([(-128, 170)])[0], (330, 800), (322, 925)], 27)
    hose(c, [B([(128, 170)])[0], (606, 800), (622, 925)], 27)
    sneaker(c, 318, 948, 88, flip=-1)
    sneaker(c, 626, 948, 88, flip=1)
    hose(c, [B([(268, 0)])[0], (846, 480), (872, 590), (760, 640)], 25)

    # the arm that throws the peace sign
    hose(c, [B([(-262, 40)])[0], (112, 548), (66, 420), (146, 262)], 25)
    glove(c, 166, 204, 50, 74, 'peace', flip=1)

    # hump (the flash), shutter button, dial
    hump = B([(-150, -180), (-128, -262), (-104, -280), (72, -280), (96, -262), (118, -180)])
    merged(c, [densify(hump)], ORANGE, ORANGE_D, (16, 12), 12, sigma=7)
    win = B(R(-84, -262, 50, -216, 14))
    Fw = c.shape(densify(win, 5), SUN_L, width=8, slop=1)
    c.shade(win, SUN, (14, 10), clip=Fw)
    c.glint(B([(-66, -232), (-50, -250)]), 7, WHITE)
    c.shape(densify(B(R(162, -232, 250, -180, (20, 20, 6, 6))), 5), ORANGE, shade=(ORANGE_D, 10, 6), width=10)
    c.shape(densify(B(R(-262, -226, -184, -180, (12, 12, 4, 4))), 5), SUN, shade=(SUN_D, 10, 4), width=10)
    for k in range(4): c.line(B([(-248 + k * 17, -216), (-248 + k * 17, -198)]), 4.5, (2, 2), smooth=False)

    # body
    body = densify(B(R(-304, -196, 304, 208, 88)), 7)
    F = c.fill(body, WHITE, slop=0)
    c.shade(body, COOL, (30, 24), clip=F)
    for sx in (-1, 1):                                          # rubber grips: dots, left clean where the cheeks are
        grip = densify(B(R(sx * 262 - 42, -112, sx * 262 + 42, 146, 34)), 7)
        c.tone(c.mask(grip) * c.mask(body), '#8fa9ee', cell=15, angle=20, amount=0.2)
    c.line(B([(-296, -126), (-130, -133), (0, -135), (130, -133), (298, -126)]), 7, (4, 4))
    c.outline(body, 14, 0.4)
    c.glint(B([(-262, -60), (-268, -96)]), 12, WHITE)

    # the logo's face
    eyes(c, lambda p: B(np.asarray(p) + [0, -52]), 1.72, width=10)
    for sx in (-1, 1): c.blush(*B([(sx * 196, 74)])[0], 30, 18, BLUSH, rot=ROT)

    # photo tongue: comes out of the slot, tilted like in the logo
    P = lambda p: Cartoon.place(p, *B([(6, 132)])[0], 1, ROT + 11)
    sheet = densify(P(R(-106, -8, 106, 214, (4, 4, 22, 22))), 5)
    c.shape(sheet, WHITE, shade=(COOL, 14, 12), width=10)
    pic = P(R(-82, -8, 82, 150, (4, 4, 12, 12)))
    paste(c, photo('smile', SUN), pic, *P([(0, 70)])[0], 212, 159, ROT + 11)
    c.outline(densify(pic, 5), 6, 0.2)

    slot = densify(B(R(-172, 104, 172, 148, 22)), 5)
    c.shape(slot, ORANGE, shade=(ORANGE_D, 0, 12), width=10)
    c.line(B([(-146, 130), (146, 130)]), 9, (6, 6), smooth=False)

    # near hand on the hip
    glove(c, *B([(296, 152)])[0], 46, 190, 'fist', flip=-1, cuff=False)
    return c


def strip(blink=False):
    """a photo strip with the logo's face in its top picture and the two friends in the others"""
    W, H = 800, 1180
    L, HALF = 800, 146                                              # length and half width of the strip

    def spine(v):
        """v = 0 at the top edge .. L at the bottom edge -> point and lean of the paper"""
        t = np.asarray(v, np.float32) / L
        x = 352 + 46 * np.sin(np.pi * (1.45 * t + 0.1)) - 70 * (1 - t)
        return x, 92 + 0.985 * np.asarray(v, np.float32)

    def S(u, v):
        u, v = np.broadcast_arrays(np.asarray(u, np.float32), np.asarray(v, np.float32))
        x, y = spine(v); x1, y1 = spine(v + 1.0); x0, y0 = spine(v - 1.0)
        d = np.stack([x1 - x0, y1 - y0], -1); d /= np.linalg.norm(d, axis=-1, keepdims=True)
        return np.stack([x + u * d[..., 1], y - u * d[..., 0]], -1)

    def lean(v):
        (x0, y0), (x1, y1) = S(0, v - 1), S(0, v + 1)
        return np.degrees(np.arctan2(x1 - x0, y1 - y0))

    def sheet(u0, u1, v0, v1, r=0):
        P = densify(R(u0, v0, u1, v1, r), 8)
        return S(P[:, 0], P[:, 1])

    c = Cartoon(W, H, seed=23, boil=4.2, slop=3.5, rough=False)
    ax, ay = S(0, 142); tilt = lean(142)
    face = lambda p: Cartoon.place(p, ax, ay, 1, tilt)
    if blink:
        lids(c, lambda p: face(np.asarray(p) + [0, -24]), 0.98, ORANGE, width=8, gaze=-1)
        return c
    fx, fy = S(0, L)
    shadow(c, fx - 5, 1136, 214)
    hose(c, [S(-62, L - 20), (fx - 78, fy + 90), (fx - 92, 1034)], 25)
    hose(c, [S(62, L - 20), (fx + 84, fy + 90), (fx + 82, 1034)], 25)
    sneaker(c, fx - 96, 1056, 78, flip=-1, colour=SUN, dark=SUN_D)
    sneaker(c, fx + 86, 1056, 78, flip=1, colour=SUN, dark=SUN_D)

    # arms behind the paper: a big wave on the left, a thumbs-up on the right
    hose(c, [S(-120, 330), (92, 470), (40, 350), (92, 222)], 23)
    glove(c, 104, 166, 46, 96, 'open', flip=1)
    hose(c, [S(120, 350), (618, 528), (728, 500), (716, 372)], 23)
    glove(c, 652, 334, 46, 172, 'thumb', flip=-1)

    paper = sheet(-HALF, HALF, 0, L, 16)
    F = c.fill(paper, WHITE, slop=0)
    c.shade(paper, COOL, (22, 14), clip=F)
    cells = [(40, 246), (274, 480), (508, 714)]
    for (v0, v1), tex in zip(cells, (None, photo('smile', SUN, 240, 206), photo('silly', ORANGE_L, 240, 206))):
        P = sheet(-118, 118, v0, v1, 12)
        m = (v0 + v1) / 2; x, y = S(0, m)
        if tex is None: c.fill(P, SKY, slop=0, knock=False, kind='shade')
        else: paste(c, tex, P, x, y, 244, 212, lean(m))
        c.outline(P, 7, 0.2)
    c.outline(paper, 13, 0.4)

    # face
    eyes(c, lambda p: face(np.asarray(p) + [0, -24]), 0.98, width=8, gaze=-1)
    m = face(spline(np.array([(-50, 52), (0, 60), (50, 52), (40, 82), (0, 98), (-40, 82), (-50, 52)], np.float32), per=10))
    Fm = c.fill(m, MOUTH, slop=0, knock=False, kind='shade')
    c.fill(c.mask(face(E(2, 98, 30, 17))) * c._full(Fm), TONGUE, slop=0, wander=0.2, knock=False, kind='shade')
    c.outline(m, 8, 0.2)
    # the two eyes of the logo as a printer's mark on the bottom margin
    bx, by = S(0, 757)
    eyes(c, lambda p: Cartoon.place(p, bx, by, 1, lean(757)), 0.26, width=3.4, glint=False)
    return c


def film(blink=False):
    """a roll of film in mid-jump, its tail flying behind it"""
    W, H = 1060, 980
    CX, CY, ROT = 452, 500, -7
    c = Cartoon(W, H, seed=37, boil=4.2, slop=3.5, rough=False)
    X = lambda p: Cartoon.place(np.asarray(p, np.float32), CX, CY, 1, ROT)
    if blink:
        lids(c, lambda p: X(np.asarray(p) + [-4, -34]), 1.18, ORANGE, width=9, gaze=-1)
        return c

    # the tail: leaves the slit on the right, swings out and up
    at, L = ribbon([X([(120, 40)])[0], (690, 560), (800, 640), (900, 560), (868, 420), (902, 296), (960, 250)])
    HALF = 62
    n = np.linspace(0, L, 90)
    band = np.vstack([at(n, -HALF), at(n[::-1], HALF)])
    F = c.fill(densify(band), '#12296f', slop=0)
    c.shade(densify(band), '#0b1c52', (14, 12), clip=F)
    s = 118.0
    k = 0
    while s < L - 70:                                           # pictures and sprocket holes along the film
        q = np.vstack([at(np.linspace(s, s + 74, 12), -34), at(np.linspace(s + 74, s, 12), 34)])
        c.fill(densify(q, 4), (SUN, SKY, ORANGE)[k % 3], slop=1, knock=False, kind='shade'); c.outline(densify(q, 4), 4.5, 0.1)
        s += 92; k += 1
    for h in np.arange(112, L - 14, 31.0):
        for side in (-1, 1):
            q = np.vstack([at(np.linspace(h, h + 15, 5), side * 43), at(np.linspace(h + 15, h, 5), side * 54)])
            c.fill(q, WHITE, slop=0, wander=0, knock=False, kind='shade')
    c.outline(densify(band), 11, 0.35)

    # legs tucked up in the jump, arms up
    hose(c, [X([(-88, 170)])[0], (346, 770), (262, 792)], 25)
    hose(c, [X([(84, 170)])[0], (560, 800), (628, 842)], 25)
    sneaker(c, 232, 776, 82, flip=-1, colour=WHITE, dark=COOL, rot=-30)
    sneaker(c, 656, 862, 82, flip=1, colour=WHITE, dark=COOL, rot=-20)
    hose(c, [X([(-140, -20)])[0], (206, 486), (150, 372), (196, 258)], 24)
    glove(c, 210, 204, 48, 100, 'open', flip=1)
    hose(c, [X([(140, -40)])[0], (664, 420), (716, 318), (680, 208)], 24)
    glove(c, 668, 154, 48, 80, 'peace', flip=1)

    # the can: spool knob, top cap, label, bottom cap
    c.shape(densify(X(R(-38, -268, 38, -190, 12)), 5), WHITE, shade=(COOL, 12, 8), width=10)
    c.line(X([(-12, -256), (-12, -216)]), 6, (2, 2), smooth=False); c.line(X([(12, -256), (12, -216)]), 6, (2, 2), smooth=False)
    c.shape(densify(X(R(-172, -214, 172, -158, 22)), 5), WHITE, shade=(COOL, 18, 14), width=12)
    body = densify(X(np.vstack([[(-152, -176), (152, -176)], E(0, 172, 152, 30, a0=0, a1=180)])), 6)
    F = c.fill(body, SUN, slop=0)
    low = c.mask(body) * c.mask(X([(-200, 92), (200, 66), (200, 260), (-200, 260)]))
    c.fill(low, ORANGE, slop=0, knock=False)
    c.shade(body, SUN_D, (26, 0), clip=c._full(F) * (1 - low))
    c.shade(body, ORANGE_D, (26, 0), clip=low)
    c.line(X([(-150, 90), (0, 80), (150, 69)]), 7, (3, 3))
    c.outline(body, 13, 0.4)
    c.glint(X([(-126, -128), (-128, -40)]), 13, SUN_L)
    c.shape(densify(X(np.vstack([E(0, 176, 168, 34, a0=0, a1=180), E(0, 150, 168, 34, a0=180, a1=0)])), 6), WHITE, shade=(COOL, 18, 10), width=12)
    # slit where the film leaves the can
    c.shape(densify(X(R(128, -60, 164, 128, 10)), 5), WHITE, shade=(COOL, 8, 6), width=9)

    eyes(c, lambda p: X(np.asarray(p) + [-4, -34]), 1.18, width=9, gaze=-1)
    for sx in (-1, 1): c.blush(*X([(-4 + sx * 118, 50)])[0], 19, 12, '#ff8a52', rot=ROT)
    mo = X(spline(np.array([(-62, 58), (-2, 66), (58, 56), (46, 104), (-2, 126), (-50, 106), (-62, 58)], np.float32), per=10))
    Fm = c.fill(mo, MOUTH, slop=0, knock=False, kind='shade')
    c.fill(c.mask(X(E(0, 126, 36, 24))) * c._full(Fm), TONGUE, slop=0, wander=0.2, knock=False, kind='shade')
    c.outline(mo, 9, 0.2)
    return c

# ------------------------------------------------------------------ mirror and curtain
def lamp(c, x, y, lit):
    c.fill(E(x, y, 47, 47), WHITE, slop=0, wander=0.3); c.shade(E(x, y, 47, 47), COOL, (7, 8)); c.outline(E(x, y, 47, 47), 8, 0.3)
    F = c.fill(E(x, y, 34, 34), '#fff2bd' if lit else SUN_D, slop=0, wander=0.3)
    c.shade(E(x, y, 34, 34), SUN if lit else '#d97a00', (9, 10), clip=F)
    c.outline(E(x, y, 34, 34), 6, 0.2)
    c.glint([(x - 20, y - 4), (x - 10, y - 19)], 8 if lit else 6, WHITE if lit else '#ffd98a')


def mirror(turn):
    """the dressing-room mirror frame, a 9-slice for CSS border-image; turn 0 and 1 light every other lamp"""
    CORNER, TILE, BAND = 170, 380, 132
    W = H = CORNER * 2 + TILE
    c = Cartoon(W, H, seed=51, boil=0, slop=0, rough=False)
    outer = densify(R(8, 8, W - 8, H - 8, 84), 6)
    hole = c.mask(densify(R(BAND, BAND, W - BAND, H - BAND, 30), 6))
    band = c.mask(outer) * (1 - hole)
    c.fill(band, ORANGE, slop=0, wander=0)
    c.shade(outer, ORANGE_D, (-12, -14), clip=band)              # the far side catches less light ...
    c.shade(densify(R(BAND - 26, BAND - 26, W - BAND + 26, H - BAND + 26, 46), 6), ORANGE_D, None, clip=band)   # ... and so does the bevel by the glass
    edge = c.mask(densify(R(22, 22, W - 22, H - 22, 72), 6))
    lip = np.clip(edge - np.roll(np.roll(edge, 9, 0), 9, 1), 0, 1)
    c.fill(lip * band, ORANGE_L, slop=0, wander=0, knock=False, kind='shade')
    c.outline(outer, 15, 0, jitter=0, press=0, taper=(0, 0))
    m, e = 68, 76                                               # lamps along the sides, and the corner ones a bit further in
    n = [CORNER + TILE / 4, CORNER + TILE * 3 / 4]
    pts = [(e, e, 0), (W - e, e, 1), (W - e, H - e, 0), (e, H - e, 1)]
    for k, q in enumerate(n):
        pts += [(q, m, 1 - k), (W - m, q, k), (q, H - m, k), (m, q, 1 - k)]
    for x, y, k in pts: lamp(c, x, y, k == turn)
    return c


def curtain(W, H, floor, valance, spot, seed):
    """the booth curtain behind everything, tone on tone so the crew and the mirror stay in front; spot = (x, y, r)"""
    LIGHT, DARK, CREASE, FLOOR, FLOOR_D = '#2650d8', '#1838a9', '#10297f', '#112a86', '#0d2170'
    c = Cartoon(W, H, seed=seed, boil=0, slop=0, rough=False)
    r = np.random.default_rng(seed)
    full = np.array([(-30, -30), (W + 30, -30), (W + 30, H + 30), (-30, H + 30)], np.float32)
    c.fill(full, ROYAL, slop=0, wander=0)

    # folds: each one is a light side, the cloth colour, and a shaded side that ends in a crease
    ys = np.linspace(-20, floor + 8, 60)
    xs, x = [], -60.0
    while x < W + 160: xs.append(x); x += r.uniform(96, 168)
    ph = r.uniform(0, 6.28, len(xs))
    edge = lambda i, f=0.0: np.stack([xs[i] + (xs[min(i + 1, len(xs) - 1)] - xs[i]) * f + (9 + 5 * np.sin(ph[i])) * np.sin(ys / (250 + 40 * np.sin(ph[i] * 2)) + ph[i]) * (0.35 + 0.65 * ys / floor) , ys], 1)
    for i in range(len(xs) - 1):
        w = xs[i + 1] - xs[i]
        a, b = edge(i, 0.05), edge(i, 0.05 + r.uniform(0.2, 0.3))
        b[:, 0] += 7 * np.sin(ys / 120 + ph[i])
        c.fill(densify(np.vstack([a, b[::-1]])), LIGHT, slop=0, wander=0.6, knock=False)
        d, e = edge(i, r.uniform(0.6, 0.7)), edge(i + 1)
        d[:, 0] += 9 * np.sin(ys / 150 + ph[i] * 1.7)
        c.fill(densify(np.vstack([d, e[::-1]])), DARK, slop=0, wander=0.6, knock=False)
    for i in range(1, len(xs) - 1):
        c.line(edge(i), 5.5, taper=(30, 40), smooth=False, jitter=0.4)

    # floor boards and the hem that just misses them
    hem = []
    for i in range(len(xs) - 1):
        x0, x1 = edge(i)[-1, 0], edge(i + 1)[-1, 0]
        t = np.linspace(0, 1, 12)
        hem += [(x0 + (x1 - x0) * k, floor - 10 + 20 * np.sin(np.pi * k) ** 0.7) for k in t]
    hem = np.array(hem, np.float32)
    ground = np.vstack([hem, [(W + 40, floor), (W + 40, H + 40), (-40, H + 40), (-40, floor)]])
    G = c.fill(densify(ground), FLOOR, slop=0, wander=0)
    c.shade(densify(R(-40, floor - 20, W + 40, floor + 30, 0)), FLOOR_D, None, clip=G)
    cx = W / 2
    for k in np.arange(-14, 15):
        x0 = cx + k * W / 17
        c.line([(x0, floor + 26), (cx + (x0 - cx) * 1.9, H + 30)], 5, taper=(16, 0), smooth=False, jitter=0.5)
    for j in range(26):
        y = r.uniform(floor + 60, H - 8); x = r.uniform(0, W); q = r.uniform(30, 110)
        c.line([(x, y), (x + q, y + r.uniform(-1, 1))], 3, taper=(12, 20), smooth=False, jitter=0.6)
    c.line(hem, 6.5, taper=(0, 0), smooth=False, jitter=0.4)

    # halftone: the shade under the valance and the dusk near the floor
    fall = np.clip(1 - (c.YY - valance) / (H * 0.12), 0, 1) * (c.YY > valance * 0.5)
    rise = np.clip((c.YY - floor * 0.72) / (floor * 0.28), 0, 1) * (c.YY < floor - 6)
    c.tone(full, '#10297f', cell=13, angle=45, amount=(fall * 0.34 + rise * 0.2).astype(np.float32))

    # valance: navy swags with pompoms
    n = int(round(W / 190)); sw = W / n
    swag = [(-40, -40), (-40, valance * 0.62)]
    for i in range(n):
        t = np.linspace(0, 1, 16)
        swag += [(i * sw + sw * k, valance * 0.62 + valance * 0.38 * np.sin(np.pi * k) ** 0.75) for k in t]
    swag += [(W + 40, valance * 0.62), (W + 40, -40)]
    swag = np.array(swag, np.float32)
    V = c.fill(densify(swag), '#0b1f66', slop=0, wander=0.3)
    c.shade(densify(swag + np.array([0, -15], np.float32)), '#091a56', None, clip=V)
    c.line(swag[1:-1], 8, taper=(0, 0), smooth=False, jitter=0.3)
    for i in range(n):
        for k in np.linspace(0.02, 0.98, 9)[:-1] + 0.06:
            x, y = i * sw + sw * k, valance * 0.62 + valance * 0.38 * np.sin(np.pi * k) ** 0.75 + 9
            F = c.fill(E(x, y, 8.5, 9), SUN, slop=0, wander=0.2); c.shade(E(x, y, 8.5, 9), SUN_D, (2.5, 3), clip=F); c.outline(E(x, y, 8.5, 9), 3.4, 0.2)
    old = cartoon.INK; cartoon.INK = CREASE                      # folds are inked in a soft navy, not in the crew's outline colour
    im = np.asarray(c.composite().convert('RGB'), np.float32) / 255; cartoon.INK = old
    x, y, q = spot                                              # a flat stage light where the logo and the title sit
    m = np.clip(q - np.hypot(c.XX - x, c.YY - y), 0, 1.5)[..., None] / 1.5 * (c.YY > valance + 22)[..., None]
    return Image.fromarray(((im + (1 - im) * np.array([0.05, 0.1, 0.16]) * m) * 255 + 0.5).astype(np.uint8))


# ------------------------------------------------------------------ files for the Landing page
def save(im, name, **kw):
    im.save(OUT / f'{name}.webp', method=6, **kw)
    print(f'{name:18} {im.width} x {im.height}  {(OUT / f"{name}.webp").stat().st_size // 1024} KB')


def crew(name, draw, scale=0.72):
    """three tracings side by side (Landing.module.css steps through them) and the closed eyelids as a second picture"""
    c = draw()
    cels = [rgba(c, k) for k in range(3)]
    boxes = np.array([im.getchannel('A').point(lambda a: 255 * (a > 10)).getbbox() for im in cels])
    box = (*(boxes[:, :2].min(0) - 8), *(boxes[:, 2:].max(0) + (8, 2)))   # clear margin: no sliver of the next cel on a fraction of a pixel
    size = (round((box[2] - box[0]) * scale), round((box[3] - box[1]) * scale))
    cels = [im.crop(box).resize(size, Image.LANCZOS) for im in cels]
    strip3 = Image.new('RGBA', (size[0] * 3, size[1]))
    for k, im in enumerate(cels): strip3.paste(im, (k * size[0], 0))
    save(strip3, name, quality=86)
    save(rgba(draw(blink=True)).crop(box).resize(size, Image.LANCZOS), f'{name}-lids', quality=86)


if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    for name, draw in (('kamera', kamera), ('strip', strip), ('film', film)): crew(name, draw)
    for k in (0, 1): save(rgba(mirror(k)).resize((360, 360), Image.LANCZOS), f'mirror-{k}', quality=90)
    save(curtain(1920, 1080, 924, 104, (960, 500, 452), 3), 'curtain-landscape', quality=84)
    save(curtain(1080, 1920, 1742, 104, (540, 640, 430), 8), 'curtain-portrait', quality=84)
