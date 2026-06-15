"""
Generate a transparent-background icon from the original pea pod icon.
The original has a green rounded-rectangle background (~76% of pixels).
We remove the background, keep only the pea pod illustration, and add
a subtle outline for visibility on any background.
"""
from PIL import Image, ImageFilter
import numpy as np

INPUT = r'c:\Users\vagouz\dev\MyProject\MyNote\demos\DouJia\doujia-app\resources\icon.png'
BACKUP = r'c:\Users\vagouz\dev\MyProject\MyNote\demos\DouJia\doujia-app\resources\icon-original.png'
OUTPUT = r'c:\Users\vagouz\dev\MyProject\MyNote\demos\DouJia\doujia-app\resources\icon-transparent.png'
OUTPUT_ICO = r'c:\Users\vagouz\dev\MyProject\MyNote\demos\DouJia\doujia-app\resources\icon-transparent.ico'

img = Image.open(INPUT).convert('RGBA')

# Save backup
import shutil
shutil.copy2(INPUT, BACKUP)
print(f'Backup saved to {BACKUP}')

arr = np.array(img).copy()

# Background color: (34, 197, 94) — the dominant flat green
bg = np.array([34, 197, 94], dtype=np.float32)
rgb = arr[:, :, :3].astype(np.float32)
distance = np.sqrt(np.sum((rgb - bg) ** 2, axis=2))

# Threshold: pixels within distance 20 of background are considered background
THRESHOLD = 20

# Create mask: True = foreground (keep), False = background (remove)
foreground = distance > THRESHOLD
already_transparent = arr[:, :, 3] < 128

# Make background transparent
arr[~foreground & ~already_transparent, 3] = 0

# Smooth the edges with a gradient (anti-alias the boundary)
# Pixels between 10-20 distance get partial transparency
transition_mask = (distance > 10) & (distance <= THRESHOLD) & ~already_transparent
# Linear interpolation: at distance=10 → alpha=0, at distance=20 → alpha=255
for y in range(arr.shape[0]):
    for x in range(arr.shape[1]):
        if transition_mask[y, x]:
            d = distance[y, x]
            alpha = int(((d - 10) / (THRESHOLD - 10)) * 255)
            arr[y, x, 3] = min(255, max(0, alpha))

result = Image.fromarray(arr, 'RGBA')

# Save PNG
result.save(OUTPUT, 'PNG')
print(f'Saved transparent icon to {OUTPUT}')

# Generate ICO with multiple sizes for Windows
sizes = [256, 128, 64, 48, 32, 16]
ico_images = []
for s in sizes:
    resized = result.resize((s, s), Image.LANCZOS)
    ico_images.append(resized)

ico_images[0].save(OUTPUT_ICO, format='ICO', sizes=[(s, s) for s in sizes], append_images=ico_images[1:])
print(f'Saved ICO to {OUTPUT_ICO}')
print(f'Foreground pixels: {np.sum(foreground)} / {arr.shape[0] * arr.shape[1]}')
