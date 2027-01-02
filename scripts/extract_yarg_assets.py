from __future__ import annotations

import argparse
import io
import os
import re
import shutil
import sys
import urllib.request
from pathlib import Path

from PIL import Image

BASE_RAW = "https://raw.githubusercontent.com/YARC-Official/YARG/v0.16.0.1"
BASE_MEDIA = "https://media.githubusercontent.com/media/YARC-Official/YARG/v0.16.0.1"
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_YARG_DIR = ROOT / "YARG"
OUT_ROOT = ROOT / "public" / "assets" / "yarg"

SPRITE_RECT_RE = re.compile(
    r"name:\s*([^\r\n]+)\r?\n\s+rect:\r?\n\s+serializedVersion:\s*\d+\r?\n\s+x:\s*([\d.]+)\r?\n\s+y:\s*([\d.]+)\r?\n\s+width:\s*([\d.]+)\r?\n\s+height:\s*([\d.]+)"
)


def fetch_bytes(rel_path: str, media: bool = False) -> bytes:
    base = BASE_MEDIA if media else BASE_RAW
    url = f"{base}/{rel_path}"
    req = urllib.request.Request(url, headers={"User-Agent": "YARG-Room-Asset-Extractor/1.0"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        if resp.status != 200:
            raise RuntimeError(f"HTTP {resp.status} for {url}")
        return resp.read()


def parse_meta_rects(meta_text: str) -> dict[str, tuple[int, int, int, int]]:
    rects: dict[str, tuple[int, int, int, int]] = {}
    for m in SPRITE_RECT_RE.finditer(meta_text):
        name = m.group(1).strip()
        x = int(round(float(m.group(2))))
        y = int(round(float(m.group(3))))
        w = int(round(float(m.group(4))))
        h = int(round(float(m.group(5))))
        rects[name] = (x, y, w, h)
    return rects


def check_non_empty_rgba(img: Image.Image, label: str) -> None:
    if img.mode != "RGBA":
        raise RuntimeError(f"{label} is not RGBA (mode={img.mode})")
    alpha_extrema = img.getchannel("A").getextrema()
    if alpha_extrema[1] == 0:
        raise RuntimeError(f"{label} is completely transparent")


def slice_sheet(
    png_rel: str,
    out_dir: Path,
    allowed_names: list[str] | None,
    target_size: tuple[int, int],
) -> int:
    print(f"Downloading {png_rel} (+ .meta)...")
    png_data = fetch_bytes(png_rel, media=True)
    meta_data = fetch_bytes(png_rel + ".meta", media=False).decode("utf-8", errors="replace")
    img = Image.open(io.BytesIO(png_data)).convert("RGBA")
    rects = parse_meta_rects(meta_data)
    if not rects:
        raise RuntimeError(f"No sprite rects parsed from {png_rel}.meta")

    out_dir.mkdir(parents=True, exist_ok=True)
    names = allowed_names if allowed_names is not None else sorted(rects.keys())
    count = 0
    for name in names:
        if name not in rects:
            raise RuntimeError(f"Expected sprite '{name}' not found in {png_rel}.meta (found: {sorted(rects.keys())})")
        x, y, w, h = rects[name]
        # Convert Unity bottom-left origin to PIL top-left origin
        top = img.height - (y + h)
        if x < 0 or top < 0 or x + w > img.width or top + h > img.height:
            raise RuntimeError(f"Out-of-bounds rect for {name}: {(x, y, w, h)} in {img.size}")
        crop = img.crop((x, top, x + w, top + h))
        check_non_empty_rgba(crop, f"{png_rel}:{name}")
        resized = crop.resize(target_size, Image.Resampling.LANCZOS)
        check_non_empty_rgba(resized, f"{png_rel}:{name} (resized)")
        out_path = out_dir / f"{name}.png"
        resized.save(out_path, format="PNG")
        count += 1
    print(f"  Saved {count} sprites from {png_rel} ({img.width}x{img.height}) -> {out_dir}")
    return count


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract YARG UI icon assets into public/assets/yarg/.")
    parser.add_argument("--yarg-dir", default=os.environ.get("YARG_DIR", str(DEFAULT_YARG_DIR)), help="Path to local YARG install (optional)")
    args = parser.parse_args()

    OUT_ROOT.mkdir(parents=True, exist_ok=True)

    # 1. Brand logo (copy from local YARG install if available, else keep existing or fetch upstream)
    yarg_dir = Path(args.yarg_dir)
    local_yarg_logo = yarg_dir / "YARG_Data" / "StreamingAssets" / "sources" / "OpenSource-master" / "base" / "icons" / "yarg.png"
    logo_dst = OUT_ROOT / "yarg-logo.png"
    if local_yarg_logo.is_file():
        shutil.copy2(local_yarg_logo, logo_dst)
        print(f"Copied local brand logo -> {logo_dst}")
    elif not logo_dst.is_file():
        raw_logo = fetch_bytes("Assets/Art/Menu/Common/YARGLogo.png", media=True)
        logo_dst.write_bytes(raw_logo)
        print(f"Downloaded brand logo -> {logo_dst}")
    logo_img = Image.open(logo_dst).convert("RGBA")
    check_non_empty_rgba(logo_img, "yarg-logo.png")
    print(f"Brand logo ready: {logo_dst} ({logo_img.width}x{logo_img.height})")

    # 2. Instrument icons (all 21, including v0.16 6-fret & 6-lane keys)
    instruments = [
        "bass", "guitar", "drums", "keys",
        "realBass", "realGuitar", "realDrums", "realKeys",
        "vocals", "harmVocals", "ghDrums", "guitarCoop",
        "rhythm", "band", "eliteDrums", "twoVocals",
        "guitar6", "bass6", "coop6", "rhythm6", "keys6",
    ]
    slice_sheet(
        "Assets/Art/Menu/Common/InstrumentIcons.png",
        OUT_ROOT / "instruments",
        instruments,
        (64, 64),
    )

    # 3. Difficulty icons (NO ExpertPlus)
    difficulties = ["Beginner", "Easy", "Medium", "Hard", "Expert"]
    slice_sheet(
        "Assets/Art/Menu/Common/DifficultyIcons.png",
        OUT_ROOT / "difficulties",
        difficulties,
        (64, 64),
    )

    # 4. Modifier icons
    modifiers = [
        "OpensToGreens", "RangeCompress", "NoKicks", "AllHopos", "AllTaps",
        "AllStrums", "HoposToTaps", "TapsToHopos", "UnpitchedOnly", "NoVocalPercussion",
    ]
    slice_sheet(
        "Assets/Art/Menu/Common/ModifierIcons.png",
        OUT_ROOT / "modifiers",
        modifiers,
        (64, 64),
    )

    # 5. Stars
    stars_dir = OUT_ROOT / "stars"
    stars_dir.mkdir(parents=True, exist_ok=True)
    star_map = {
        "StarStandard.png": "standard.png",
        "StarGold.png": "gold.png",
        "StarEmpty.png": "empty.png",
    }
    for src_name, dst_name in star_map.items():
        raw = fetch_bytes(f"Assets/Art/Menu/Common/Stars/{src_name}", media=True)
        s_img = Image.open(io.BytesIO(raw)).convert("RGBA")
        check_non_empty_rgba(s_img, src_name)
        s_out = s_img.resize((48, 48), Image.Resampling.LANCZOS)
        check_non_empty_rgba(s_out, dst_name)
        s_out.save(stars_dir / dst_name, format="PNG")
    print(f"  Saved {len(star_map)} stars -> {stars_dir}")

    print("All YARG assets extracted successfully.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
