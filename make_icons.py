from PIL import Image, ImageDraw, ImageFont
import os
os.makedirs("icons", exist_ok=True)
S = 512
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
# dark rounded square background
d.rounded_rectangle([8, 8, S-8, S-8], radius=110, fill=(15, 20, 25, 255))
blue = (29, 155, 240, 255)
# bookmark shape
x0, y0, x1, y1 = 110, 70, 330, 440
d.polygon([(x0, y0+30), (x0+30, y0), (x1-30, y0), (x1, y0+30), (x1, y1), ((x0+x1)//2, y1-90), (x0, y1)], fill=blue)
# magnifying glass
cx, cy, r = 330, 300, 105
d.ellipse([cx-r-16, cy-r-16, cx+r+16, cy+r+16], fill=(15, 20, 25, 255))
d.ellipse([cx-r, cy-r, cx+r, cy+r], outline=(255, 255, 255, 255), width=30)
d.line([(cx+r*0.72, cy+r*0.72), (cx+r*0.72+95, cy+r*0.72+95)], fill=(255, 255, 255, 255), width=40)
# A-Z letters inside the glass
font = None
for f in ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"]:
    if os.path.exists(f):
        font = ImageFont.truetype(f, 92); break
if font is None: font = ImageFont.load_default()
d.text((cx, cy), "AZ", font=font, fill=blue, anchor="mm")
for size in (16, 48, 128):
    img.resize((size, size), Image.LANCZOS).save(f"icons/icon{size}.png")
print("icons ok")
