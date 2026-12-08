"""Ad edit (step 2): cuts the captured clips (capture.mjs, audio.mjs) into the 15 s
"Can you take 1st?" app-install ad plus a 2 s end card, in three hook variants (A, B, C)
and two formats (9x16, 1x1).

    python3 tools/ad-capture/edit.py [--versions A,B,C] [--formats 9x16,1x1] [--raw ad-footage/raw]
        [--out ad-footage/edit] [--font Anton-Regular.ttf] [--preview]

Everything is made from the footage itself: speed ramps (time remapping of the source frames),
whoosh transitions (a growing horizontal smear and zoom on the outgoing frames, a short flash
and a fading smear on the incoming ones), punch-ins on impacts, animated text and the end card.
Audio is the clips' own game audio cut with the same time map (tape-style speed changes),
equal-power crossfades at every cut, the game's own UI swipe as the whoosh, its confirm
sound and garage double blip on the end card, then loudness-normalised (ffmpeg loudnorm,
two passes) to -14 LUFS / -1.5 dBTP.

Needs: numpy, Pillow, ffmpeg. The font is an open-licence (OFL) Anton TTF passed with --font.
"""
import argparse
import json
import math
import os
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ap = argparse.ArgumentParser()
ap.add_argument('--versions', default='A,B,C')
ap.add_argument('--formats', default='9x16,1x1')
ap.add_argument('--raw', default='ad-footage/raw')
ap.add_argument('--out', default='ad-footage/edit')
ap.add_argument('--font', default='/tmp/fonts/Anton-Regular.ttf')
ap.add_argument('--icon', default='tools/icon/master.png')
ap.add_argument('--preview', action='store_true', help='half size, fast encode')
args = ap.parse_args()

FPS = 60
SR = 48000
RAW = args.raw
OUT = args.out
os.makedirs(OUT, exist_ok=True)

# Brand colours (src/ui/style.css): --accent, --accent-2, the 1st-place gold, --text.
RED = (255, 42, 58)
ORANGE = (255, 122, 26)
GOLD = (255, 211, 77)
WHITE = (242, 244, 248)
INK = (10, 10, 14)

FMT = {
    # size, text block centre y, max text width, base font size, safe area (x0, y0, x1, y1)
    '9x16': dict(w=1080, h=1920, ty=440, tw=900, fs=150, safe=(65, 269, 1015, 1248)),
    '1x1': dict(w=1080, h=1080, ty=250, tw=860, fs=118, safe=(80, 80, 1000, 1000)),
}

# ---- Clips and segments --------------------------------------------------------------------
# A piece is (source start s, source end s, speed). A segment is one shot between two cuts.
CLIP_FPS = {'hook-b-ramp-jump': 120}


def seg(clip, pieces, text=None, punches=(), sub=False):
    return dict(clip=clip, pieces=pieces, text=text, punches=list(punches), sub=sub)


HOOK_TEXT = [('CAN YOU', WHITE), ('TAKE 1ST?', GOLD)]
TEXTS = {
    'drift': [('DRIFT TO', WHITE), ('CHARGE NITRO', GOLD)],
    'worlds': [('3 WORLDS', GOLD), ('TO CONQUER', WHITE)],
    'battle': [('BEAT SMARTER', WHITE), ('RIVALS', GOLD)],
    'garage': [('CUSTOMIZE', WHITE), ('YOUR CAR', GOLD)],
    'finish': [('1ST!', GOLD)],
}

# Punch times are in segment (output) time.
HOOK_A = seg('hook-a-nitro-squeeze', [(1.0, 2.8, 1), (2.8, 3.2, 2)], HOOK_TEXT, [0.1, 1.5])
HOOK_B = seg('hook-b-ramp-jump', [(1.6, 2.5, 0.5), (2.5, 2.7, 1)], HOOK_TEXT, [0.15])
HOOK_C = seg('hook-c-neon-battle', [(2.2, 3.9, 1), (3.9, 4.5, 2)], HOOK_TEXT, [0.8])
DRIFT = seg('alpine-drift', [(1.0, 3.6, 1), (3.6, 4.4, 2)], TEXTS['drift'])
JUMP = seg('hook-b-ramp-jump', [(1.2, 1.6, 1), (1.6, 2.65, 0.5), (2.65, 3.05, 1), (3.05, 3.25, 2)], TEXTS['worlds'], [0.5, 2.5])
SQUEEZE = seg('hook-a-nitro-squeeze', [(0.9, 3.5, 1), (3.5, 4.3, 2)], TEXTS['worlds'], [0.2, 1.6])
BATTLE03 = seg('hook-c-neon-battle', [(1.4, 4.0, 1), (4.0, 4.8, 2)], TEXTS['battle'], [1.6])
BATTLE06 = seg('neon-run', [(1.0, 3.6, 1), (3.6, 4.4, 2)], TEXTS['battle'])
# Garage: five fast cuts, each starting just before a paint or rim change.
GARAGE = [seg('garage', [(a, a + 0.4, 1)], TEXTS['garage'] if i == 0 else None, [0.06], sub=i > 0)
          for i, a in enumerate([0.5, 1.3, 2.05, 2.7, 3.5])]
FINISH = seg('finish-win', [(2.3, 4.3, 1)], None, [0.98])
FINISH_TEXT_AT = 0.98  # the line is crossed at source 3.28 s

VERSIONS = {
    'A': [HOOK_A, DRIFT, JUMP, BATTLE03, *GARAGE, FINISH],
    'B': [HOOK_B, DRIFT, SQUEEZE, BATTLE03, *GARAGE, FINISH],
    'C': [HOOK_C, DRIFT, JUMP, BATTLE06, *GARAGE, FINISH],
}
HOOK_NAMES = {'A': '01 nitro squeeze', 'B': '02b ramp jump slow-mo', 'C': '03 Neon battle'}
END = 2.0  # end card seconds


def seg_len(s):
    return sum((b - a) / v for a, b, v in s['pieces'])


def src_time(s, t):
    """Source time for segment time t."""
    for a, b, v in s['pieces']:
        d = (b - a) / v
        if t < d - 1e-9:
            return a + t * v
        t -= d
    a, b, v = s['pieces'][-1]
    return b


# ---- Frame sources --------------------------------------------------------------------------
class Reader:
    """Streams frames idx0.. of one clip; frames must be requested in non-decreasing order."""

    def __init__(self, path, fps, w, h, idx0):
        self.w, self.h, self.fps = w, h, fps
        self.cur = idx0 - 1
        self.frame = None
        self.p = subprocess.Popen(['ffmpeg', '-v', 'error', '-ss', f'{idx0 / fps:.6f}', '-i', path,
                                   '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                                  stdout=subprocess.PIPE)

    def get(self, idx):
        while self.cur < idx:
            buf = self.p.stdout.read(self.w * self.h * 3)
            if len(buf) < self.w * self.h * 3:
                break  # past the end: hold the last frame
            self.frame = np.frombuffer(buf, np.uint8).reshape(self.h, self.w, 3)
            self.cur += 1
        return self.frame

    def close(self):
        self.p.stdout.close()
        self.p.kill()
        self.p.wait()


# ---- Text -----------------------------------------------------------------------------------
_fonts = {}


def font(size):
    if size not in _fonts:
        _fonts[size] = ImageFont.truetype(args.font, size)
    return _fonts[size]


def text_img(txt, size, fill, stroke=None, shadow=True):
    """A tight RGBA image of one line: fill, dark stroke, soft drop shadow."""
    f = font(size)
    st = stroke if stroke is not None else max(4, size // 18)
    l, t, r, b = f.getbbox(txt, stroke_width=st)
    pad = size // 4
    W, H = r - l + 2 * pad, b - t + 2 * pad
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    if shadow:
        sh = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        ImageDraw.Draw(sh).text((pad - l, pad - t + size // 16), txt, font=f, fill=(0, 0, 0, 170),
                                stroke_width=st, stroke_fill=(0, 0, 0, 170))
        img = Image.alpha_composite(img, sh.filter(ImageFilter.GaussianBlur(size / 14)))
    ImageDraw.Draw(img).text((pad - l, pad - t), txt, font=f, fill=fill + (255,),
                             stroke_width=st, stroke_fill=INK + (255,))
    return img


def gradient_bar(w, h, skew=0.35):
    """The UI's accent gradient (red to orange) as a slanted bar."""
    x = np.linspace(0, 1, w)[None, :, None]
    col = np.array(RED)[None, None, :] * (1 - x) + np.array(ORANGE)[None, None, :] * x
    a = np.full((h, w, 1), 255.0)
    s = int(h * skew)
    for y in range(h):  # parallelogram
        off = int(s * (1 - y / max(1, h - 1)))
        a[y, :off] = 0
        a[y, w - s + off:] = 0
    return Image.fromarray(np.concatenate([np.broadcast_to(col, (h, w, 3)), a], 2).astype(np.uint8), 'RGBA')


def fit_size(lines, base, maxw):
    size = base
    for txt, _ in lines:
        while font(size).getlength(txt) > maxw and size > 40:
            size -= 4
    return size


class TextBlock:
    """Animated lines: each pops in (scale overshoot), a gradient bar wipes in under them,
    and the block flicks out just before the cut."""

    def __init__(self, lines, fmt, big=False):
        F = FMT[fmt]
        base = int(F['fs'] * (1.9 if big else 1.0))
        size = fit_size(lines, base, F['tw'])
        self.imgs = [text_img(t, size, c) for t, c in lines]
        self.gap = int(size * 0.95)
        self.cy = F['ty'] if not big else F['ty'] + int(size * 0.15)
        self.cx = F['w'] // 2
        widest = max(font(size).getlength(t) for t, _ in lines)
        self.bar = gradient_bar(int(widest * 0.72), max(10, size // 9))
        self.big = big
        if big:  # a slanted brand-gradient badge behind the stamp, readable over any background
            im = self.imgs[0]
            self.slab = gradient_bar(int(im.width * 1.05), int(im.height * 0.78), skew=0.3)

    def draw(self, frame, t, dur):
        """t: seconds since the block appeared; dur: how long it stays."""
        out_k = max(0.0, (t - (dur - 0.1)) / 0.1)  # 0..1 over the last 0.1 s
        if out_k >= 1:
            return
        n = len(self.imgs)
        y0 = self.cy - (n - 1) * self.gap // 2
        for i, img in enumerate(self.imgs):
            ti = t - i * 0.06
            if ti <= 0:
                continue
            k = min(1.0, ti / 0.18)
            # ease-out back: from 1.7x, overshoot to 0.94, settle at 1
            s = 1 + 0.7 * (1 - k) ** 3 - 0.06 * math.sin(math.pi * k) * (1 - k)
            if self.big:  # the 1ST! stamp keeps a little shake
                s *= 1 + 0.03 * math.sin(ti * 40) * math.exp(-ti * 4)
            s *= 1 + 0.12 * out_k
            alpha = min(1.0, ti / 0.06) * (1 - out_k)
            if self.big:
                paste(frame, self.slab, self.cx, y0 + i * self.gap + int(img.height * 0.02), s * 1.0, alpha * 0.96)
            paste(frame, img, self.cx, y0 + i * self.gap, s, alpha)
        # the bar under the block
        tb = t - 0.12
        if tb > 0 and not self.big:
            k = min(1.0, tb / 0.16)
            w = max(1, int(self.bar.width * (1 - (1 - k) ** 3)))
            bar = self.bar.crop((0, 0, w, self.bar.height))
            by = y0 + (n - 1) * self.gap + int(self.gap * 0.62)
            paste(frame, bar, self.cx - self.bar.width // 2 + w // 2, by, 1.0, 0.95 * (1 - out_k))


def paste(frame, img, cx, cy, scale, alpha):
    """Alpha-composites an RGBA PIL image onto the numpy frame, centred at (cx, cy)."""
    if alpha <= 0.003:
        return
    if abs(scale - 1) > 1e-3:
        img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))), Image.BILINEAR)
    H, W = frame.shape[:2]
    x0, y0 = int(cx - img.width / 2), int(cy - img.height / 2)
    x1, y1 = x0 + img.width, y0 + img.height
    sx0, sy0 = max(0, -x0), max(0, -y0)
    x0c, y0c, x1c, y1c = max(0, x0), max(0, y0), min(W, x1), min(H, y1)
    if x1c <= x0c or y1c <= y0c:
        return
    a = np.asarray(img, dtype=np.float32)[sy0:sy0 + y1c - y0c, sx0:sx0 + x1c - x0c]
    m = a[..., 3:4] / 255.0 * alpha
    region = frame[y0c:y1c, x0c:x1c].astype(np.float32)
    frame[y0c:y1c, x0c:x1c] = (region * (1 - m) + a[..., :3] * m).astype(np.uint8)


# ---- Frame effects --------------------------------------------------------------------------
def zoom(frame, z, cx=0.5, cy=0.5):
    if z <= 1.0005:
        return frame
    H, W = frame.shape[:2]
    w, h = W / z, H / z
    x0 = min(max(0, cx * W - w / 2), W - w)
    y0 = min(max(0, cy * H - h / 2), H - h)
    img = Image.fromarray(frame).resize((W, H), Image.BILINEAR, box=(x0, y0, x0 + w, y0 + h))
    return np.asarray(img).copy()


def smear(frame, px, direction=1, taps=7):
    """Horizontal motion blur of about px pixels (the whoosh)."""
    px = int(px)
    if px < 2:
        return frame
    H, W = frame.shape[:2]
    pad = np.pad(frame, ((0, 0), (px, px), (0, 0)), mode='edge')
    acc = np.zeros((H, W, 3), np.uint32)
    for i in range(taps):
        o = int(direction * px * i / (taps - 1))
        acc += pad[:, px + o:px + o + W]
    return (acc // taps).astype(np.uint8)


def flash(frame, k):
    if k <= 0:
        return frame
    f = frame.astype(np.float32)
    return (f + (255 - f) * k).astype(np.uint8)


def punch_z(t, times):
    z = 1.0
    for p in times:
        d = t - p
        if -0.04 < d < 0.45:
            env = (d + 0.04) / 0.04 if d < 0 else math.exp(-d / 0.12)
            z = max(z, 1 + 0.075 * env)
    return z


# ---- End card -------------------------------------------------------------------------------
def rounded_icon(size):
    img = Image.open(args.icon).convert('RGB').resize((size, size), Image.LANCZOS)
    mask = Image.new('L', (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius=int(size * 4 * 0.22), fill=255)
    mask = mask.resize((size, size), Image.LANCZOS)
    out = Image.new('RGBA', (size + 80, size + 80), (0, 0, 0, 0))
    glow = Image.new('RGBA', out.size, (0, 0, 0, 0))
    gm = Image.new('L', out.size, 0)
    gm.paste(mask, (40, 40))
    glow.putalpha(gm.filter(ImageFilter.GaussianBlur(18)).point(lambda v: int(v * 0.8)))
    glow = Image.composite(Image.new('RGBA', out.size, RED + (255,)), glow, gm.filter(ImageFilter.GaussianBlur(18)))
    out = Image.alpha_composite(out, glow)
    icon = img.convert('RGBA')
    icon.putalpha(mask)
    out.alpha_composite(icon, (40, 40))
    return out


def button_img(txt, size, fmt):
    f = font(size)
    tw = int(f.getlength(txt))
    w, h = tw + size * 2, int(size * 1.75)
    bar = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    m = Image.new('L', (w * 2, h * 2), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, w * 2 - 1, h * 2 - 1), radius=h, fill=255)
    m = m.resize((w, h), Image.LANCZOS)
    g = gradient_bar(w, h, skew=0)
    g.putalpha(m)
    bar = Image.alpha_composite(bar, g)
    t = text_img(txt, size, WHITE, stroke=0, shadow=False)
    bar.alpha_composite(t, ((w - t.width) // 2, (h - t.height) // 2 - size // 20))
    return bar


class EndCard:
    def __init__(self, fmt, last):
        F = FMT[fmt]
        self.F = F
        bg = Image.fromarray(last).filter(ImageFilter.GaussianBlur(22))
        self.bg = (np.asarray(bg).astype(np.float32) * 0.42).astype(np.uint8)
        tall = fmt == '9x16'
        self.icon = rounded_icon(400 if tall else 290)
        ts = fit_size([('APEX OVERDRIVE', 0)], 132 if tall else 104, F['tw'])
        self.title = text_img('APEX OVERDRIVE', ts, WHITE)
        self.sub = text_img('FREE ON GOOGLE PLAY', 66 if tall else 54, GOLD)
        self.btn = button_img('DOWNLOAD NOW', 74 if tall else 60, fmt)
        if tall:
            self.y = dict(icon=520, title=815, sub=925, btn=1075)
        else:
            self.y = dict(icon=330, title=575, sub=665, btn=800)

    def render(self, t):
        z = 1 + 0.05 * t / END
        f = zoom(self.bg, z)
        cx = self.F['w'] // 2

        def pop(t0, dur=0.22, amp=0.5):
            k = (t - t0) / dur
            if k <= 0:
                return None
            k = min(1.0, k)
            return 1 + amp * (1 - k) ** 3 - 0.08 * math.sin(math.pi * k) * (1 - k), min(1.0, k * 3)

        for name, img, t0 in (('icon', self.icon, 0.0), ('title', self.title, 0.12), ('sub', self.sub, 0.22)):
            p = pop(t0)
            if p:
                paste(f, img, cx, self.y[name], p[0], p[1])
        p = pop(0.32)
        if p:
            pulse = 1 + 0.045 * max(0.0, math.sin((t - 0.6) * 2 * math.pi * 1.4)) if t > 0.6 else 1
            paste(f, self.btn, cx, self.y['btn'], p[0] * pulse, p[1])
        if t < 5 / FPS:  # the whoosh lands on a short flash, like every other cut
            f = flash(f, 0.38 * (1 - t * FPS / 5) ** 2)
        return f


# ---- Audio ----------------------------------------------------------------------------------
_wavs = {}


def wav(name):
    if name not in _wavs:
        path = os.path.join(RAW, name + '.wav') if os.path.exists(os.path.join(RAW, name + '.wav')) else name
        raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'],
                             capture_output=True, check=True).stdout
        _wavs[name] = np.frombuffer(raw, np.float32).reshape(-1, 2)
    return _wavs[name]


def take(name, a, b, speed):
    """Source audio a..b s at `speed` (tape style: pitch follows speed)."""
    x = wav(name)
    n = int(round((b - a) / speed * SR))
    pos = a * SR + np.arange(n) * speed
    pos = np.clip(pos, 0, len(x) - 1)
    i = np.floor(pos).astype(int)
    fr = (pos - i)[:, None]
    j = np.minimum(i + 1, len(x) - 1)
    return x[i] * (1 - fr) + x[j] * fr


XF = 0.04  # crossfade at each cut


def build_audio(segs, total):
    out = np.zeros((int(total * SR) + SR, 2), np.float32)
    t = 0.0
    sfx = wav(os.path.join(OUT, 'sfx.wav'))
    for k, s in enumerate(segs):
        clip = s['clip']
        parts = []
        a0, _, v0 = s['pieces'][0]
        pre = min(XF * v0, a0) if k > 0 else 0  # a little audio from before the cut, for the crossfade
        for i, (a, b, v) in enumerate(s['pieces']):
            parts.append(take(clip, a - (pre if i == 0 else 0), b, v))
        seg_audio = np.concatenate(parts)
        last = k == len(segs) - 1
        if last:  # the finish keeps playing under the end card, fading out
            a, b, v = s['pieces'][-1]
            seg_audio = np.concatenate([seg_audio, take(clip, b, min(b + END, len(wav(clip)) / SR), v)])
        start = int((t - pre / v0) * SR)
        n = len(seg_audio)
        env = np.ones(n, np.float32)
        nx = int(pre / v0 * SR)
        if nx > 0 and k > 0:
            env[:nx] = np.sin(np.linspace(0, math.pi / 2, nx))
        tail_end = int((seg_len(s) + pre / v0) * SR)
        if not last:
            # fade out over the crossfade window after the cut
            fade = np.cos(np.linspace(0, math.pi / 2, int(XF * SR)))
            seg_audio = seg_audio[:min(n, tail_end + len(fade))]
            env = env[:len(seg_audio)]
            m = min(len(fade), len(seg_audio) - tail_end)
            if m > 0:
                env[tail_end:tail_end + m] *= fade[:m]
            if tail_end + m < len(env):
                env[tail_end + m:] = 0
        else:
            fo = int(0.8 * SR)
            ce = tail_end + int(1.0 * SR)  # 1 s into the end card
            env[ce:ce + fo] *= np.cos(np.linspace(0, math.pi / 2, len(env[ce:ce + fo])))
            env[ce + fo:] = 0
        seg_audio = seg_audio * env[:, None]
        start = max(0, start)
        out[start:start + len(seg_audio)] += seg_audio[:len(out) - start]
        t += seg_len(s)
        # whoosh (the game's UI swipe, sfx.wav @ 0.1 s) into every main cut
        if not last and not segs[k + 1]['sub']:
            sw = sfx[int(0.1 * SR):int(0.42 * SR)] * 0.9
            p = int((t - 0.1) * SR)
            out[p:p + len(sw)] += sw
    # end card: confirm chime (sfx.wav @ 1.1 s) and the garage double blip
    ch = sfx[int(1.1 * SR):int(2.0 * SR)] * 1.0
    p = int((total - END + 0.1) * SR)
    out[p:p + len(ch)] += ch
    blip = take('garage', 4.05, 5.0, 1) * 0.8
    p = int((total - END + 0.45) * SR)
    out[p:p + len(blip)] += blip[:len(out) - p]
    return out[:int(total * SR)]


def write_wav(path, x):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                    '-c:a', 'pcm_f32le', path], input=x.astype(np.float32).tobytes(), check=True)


def loudnorm(src, dst):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-i', src, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json',
                        '-f', 'null', '-'], capture_output=True, text=True).stderr
    j = json.loads(r[r.rindex('{'):r.rindex('}') + 1])
    af = (f"loudnorm=I=-14:TP=-1.5:LRA=11:measured_I={j['input_i']}:measured_TP={j['input_tp']}:"
          f"measured_LRA={j['input_lra']}:measured_thresh={j['input_thresh']}:offset={j['target_offset']}:linear=true")
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-af', af + ',aresample=48000', '-c:a', 'pcm_s24le', dst], check=True)
    r = subprocess.run(['ffmpeg', '-hide_banner', '-i', dst, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
                       capture_output=True, text=True).stderr
    summ = r[r.rindex('Summary:'):]
    I = float(summ.split('I:')[1].split('LUFS')[0])
    peak = float(summ.split('Peak:')[1].split('dBFS')[0])
    return I, peak


# ---- Video ----------------------------------------------------------------------------------
def render(version, fmt):
    F = FMT[fmt]
    W, H = F['w'], F['h']
    segs = VERSIONS[version]
    total = sum(seg_len(s) for s in segs) + END
    name = f'apex-ad-{version}-{fmt}'
    scale = 0.5 if args.preview else 1
    ow, oh = int(W * scale), int(H * scale)
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{ow}x{oh}',
                            '-r', str(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast' if args.preview else 'slow',
                            '-crf', '24' if args.preview else '15', '-pix_fmt', 'yuv420p', '-profile:v', 'high',
                            '-movflags', '+faststart', os.path.join(OUT, name + '.video.mp4')], stdin=subprocess.PIPE)
    frames_meta = []
    t0 = 0.0
    n_out = 0
    keep = {}  # frames saved for the cover and contact sheet
    want = {round(x * FPS) for x in SHEET_TIMES + [COVER_T]}
    last = None
    for k, s in enumerate(segs):
        L = seg_len(s)
        nf = round((t0 + L) * FPS) - round(t0 * FPS)
        cf = CLIP_FPS.get(s['clip'], 60)
        path = os.path.join(RAW, f"{s['clip']}-{fmt}.mp4")
        first = int(math.floor(s['pieces'][0][0] * cf + 1e-6))
        rd = Reader(path, cf, W, H, first)
        text = TextBlock(s['text'], fmt) if s['text'] else None
        if s['clip'] == 'finish-win':
            text = None
            stamp = TextBlock(TEXTS['finish'], fmt, big=True)
        # how long the text stays: through the garage sub-cuts for the garage block
        span = L
        if s['clip'] == 'garage' and not s['sub']:
            span = sum(seg_len(x) for x in segs if x['clip'] == 'garage')
        nxt_main = k + 1 < len(segs) and not segs[k + 1]['sub']
        direction = 1 if k % 2 == 0 else -1
        for i in range(nf):
            t = i / FPS
            st = src_time(s, t)
            fr = rd.get(int(round(st * cf)))
            f = fr
            z = punch_z(t, s['punches'])
            # whoosh out: the last 4 frames smear and push in
            out_k = (i - (nf - 5)) / 4 if nxt_main or k == len(segs) - 1 else -1
            in_k = 1 - i / 5 if not s['sub'] and k > 0 else -1
            if out_k > 0:
                z *= 1 + 0.08 * out_k
            if in_k > 0:
                z *= 1 + 0.06 * in_k
            f = zoom(f, z)
            if out_k > 0:
                f = smear(f, W * 0.09 * out_k ** 1.5, direction)
            if in_k > 0:
                f = smear(f, W * 0.07 * in_k ** 1.5, -direction)
                f = flash(f, 0.38 * in_k ** 2)
            if s['sub'] and i < 2:  # garage hard cuts: a quick flash
                f = flash(f, 0.22 * (1 - i / 2))
            if not f.flags.writeable or f is fr:
                f = f.copy()
            if text is not None:
                tt = t - 0.08
                if tt > 0:
                    text.draw(f, tt, span - 0.08 - 0.02)
            if s['clip'] == 'garage' and s['sub']:
                gt = sum(seg_len(x) for x in segs[:k] if x['clip'] == 'garage') + t - 0.08
                garage_text.draw(f, gt, span_g - 0.1)
            if s['clip'] == 'finish-win' and t >= FINISH_TEXT_AT - 0.02:
                stamp.draw(f, t - (FINISH_TEXT_AT - 0.02), 99)
            if s['clip'] == 'garage' and not s['sub']:
                garage_text, span_g = text, span
            if n_out in want:
                keep[n_out] = f.copy()
            last = f
            emit(enc, f, scale)
            n_out += 1
        rd.close()
        t0 += L
    # end card
    card = EndCard(fmt, last)
    for i in range(round(END * FPS)):
        f = card.render(i / FPS)
        if n_out in want:
            keep[n_out] = f.copy()
        emit(enc, f, scale)
        n_out += 1
    enc.stdin.close()
    enc.wait()
    return name, total, n_out, keep


def emit(enc, f, scale):
    if scale != 1:
        f = np.asarray(Image.fromarray(f).resize((int(f.shape[1] * scale), int(f.shape[0] * scale)), Image.BILINEAR))
    enc.stdin.write(np.ascontiguousarray(f).tobytes())


SHEET_TIMES = [0.9, 3.4, 6.6, 9.5, 12.0, 14.5, 16.2]
COVER_T = 1.15


def sheet(keeps, version, path):
    tiles = []
    for fmt in ['9x16', '1x1']:
        if fmt not in keeps:
            continue
        row = []
        for x in SHEET_TIMES:
            f = keeps[fmt][round(x * FPS)]
            h = 420 if fmt == '9x16' else 236
            img = Image.fromarray(f)
            img = img.resize((int(img.width * h / img.height), h), Image.LANCZOS)
            row.append((x, img))
        tiles.append((fmt, row))
    pad, lab = 10, 30
    W = max(sum(im.width + pad for _, im in row) + pad for _, row in tiles)
    H = sum(lab + row[0][1].height + pad for _, row in tiles) + 50
    out = Image.new('RGB', (W, H), (16, 16, 20))
    d = ImageDraw.Draw(out)
    lf = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 22)
    sf = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 16)
    d.text((pad, 12), f'Version {version}  (hook: {HOOK_NAMES[version]})', font=lf, fill=(240, 240, 240))
    y = 50
    for fmt, row in tiles:
        x = pad
        for tt, im in row:
            out.paste(im, (x, y + lab))
            d.text((x, y + 6), f'{fmt}  {tt:.1f} s', font=sf, fill=(160, 160, 170))
            x += im.width + pad
        y += lab + row[0][1].height + pad
    out.save(path, quality=88)


def main():
    versions = args.versions.split(',')
    fmts = args.formats.split(',')
    report = []
    for v in versions:
        segs = VERSIONS[v]
        total = sum(seg_len(s) for s in segs) + END
        a = build_audio(segs, total)
        rawp = os.path.join(OUT, f'apex-ad-{v}.mix.wav')
        write_wav(rawp, a)
        normp = os.path.join(OUT, f'apex-ad-{v}.wav')
        I, peak = loudnorm(rawp, normp)
        os.remove(rawp)
        keeps = {}
        for fmt in fmts:
            name, total, n, keep = render(v, fmt)
            keeps[fmt] = keep
            vid = os.path.join(OUT, name + '.video.mp4')
            final = os.path.join(OUT, name + '.mp4')
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', vid, '-i', normp, '-map', '0:v', '-map', '1:a',
                            '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-shortest',
                            '-movflags', '+faststart', final], check=True)
            os.remove(vid)
            Image.fromarray(keep[round(COVER_T * FPS)]).save(os.path.join(OUT, f'{name}-cover.jpg'), quality=92)
            report.append(dict(file=name + '.mp4', seconds=round(n / FPS, 3), frames=n, lufs=I, peak_dbfs=peak))
            print(name, f'{n / FPS:.2f} s', f'{I:.1f} LUFS', f'peak {peak:.1f} dBFS', flush=True)
        sheet(keeps, v, os.path.join(OUT, f'apex-ad-{v}-contact-sheet.jpg'))
    with open(os.path.join(OUT, 'edit-report.json'), 'w') as fh:
        json.dump(report, fh, indent=1)


main()
