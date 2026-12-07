# Contact sheet: 3 frames (25%, 50%, 75% of each clip) from the 9:16 clip and the 1:1 clip.
import subprocess, sys, os
from PIL import Image, ImageDraw, ImageFont
D = sys.argv[1]; OUT = sys.argv[2]
CLIPS = [('01','hook-a-nitro-squeeze'),('02','hook-b-ramp-jump'),('03','hook-c-neon-battle'),('04','alpine-drift'),
         ('05','coast-chase'),('06','neon-run'),('07','garage'),('08','finish-win')]
VH = 400; VW = 225; SQ = 225
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 22)
small = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 16)
def dur(f):
    return float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',f]).decode())
def grab(f, t, w, h):
    tmp = '/tmp/_g.png'
    subprocess.run(['ffmpeg','-v','error','-y','-ss',f'{t:.3f}','-i',f,'-frames:v','1','-vf',f'scale={w}:{h}',tmp], check=True)
    return Image.open(tmp).convert('RGB')
pad = 12; label = 34
rowW = pad + 3*(VW+pad) + 20 + 3*(SQ+pad)
rowH = label + VH + pad
img = Image.new('RGB', (rowW, pad + rowH*len(CLIPS)), (18,18,22))
dr = ImageDraw.Draw(img)
for r,(n,name) in enumerate(CLIPS):
    y = pad + r*rowH
    v = os.path.join(D, f'{name}-9x16.mp4'); s = os.path.join(D, f'{name}-1x1.mp4')
    L = dur(v)
    dr.text((pad, y+4), f'{n}  {name}   ({L:.1f} s)', font=font, fill=(240,240,240))
    dr.text((rowW-330, y+8), '9:16 (left)   1:1 (right)', font=small, fill=(150,150,160))
    for i,k in enumerate((0.25,0.5,0.75)):
        img.paste(grab(v, L*k, VW, VH), (pad + i*(VW+pad), y+label))
        img.paste(grab(s, L*k, SQ, SQ), (pad + 3*(VW+pad) + 20 + i*(SQ+pad), y+label))
img.save(OUT, quality=88)
print(OUT, img.size)
