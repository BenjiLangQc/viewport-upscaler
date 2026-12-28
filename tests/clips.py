"""Makes the test videos from FFmpeg's own patterns. Nothing is downloaded."""

import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

FOLDER = Path(__file__).parent / "clips"

VP9 = "-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -row-mt 1 -b:v 0 -crf 34".split()
H264 = "-c:v libx264 -preset veryfast -crf 26".split()
VP9_CLEAN = [*VP9[:-1], "12"]
AV1 = "-c:v libsvtav1 -preset 12 -crf 36".split()

# Fine and smooth areas, sharp edges and many colours.
DETAIL = "mandelbrot=size=1920x1080:rate=30:start_scale=0.4"
HD_COLOURS = "out_color_matrix=bt709:out_range=tv"

# Softer colours than the pattern has, and compressed less: otherwise they smear into
# the bars, which then rightly count as part of the picture.
FILM = "testsrc2=size=1920x1080:rate=30,eq=saturation=0.3:contrast=0.6,trim="
# Black bars, 139 pixels high, as in a film in 2.39:1.
BARS = ",".join(
    f"drawbox=x=0:y={y}:w=iw:h=139:color=black:t=fill{{when}}" for y in ("0", "ih-139")
)
# Each frame's number as ten blocks along the top, the lowest bit first.
COUNT = (
    "nullsrc=size=10x2:rate={rate}:duration={seconds},"
    "geq=lum='16+219*mod(floor(N/pow(2,X)),2)':cb=128:cr=128,"
    "scale=1920:128:flags=neighbor,pad=1920:1080:color=gray"
)


def detail(lines, seconds=1):
    return f"{DETAIL}:end_pts=400,trim=duration={seconds},scale=-2:{lines}:{HD_COLOURS}"


CLIPS = {
    **{f"detail-{n}.webm": (detail(n), VP9) for n in (240, 360, 480, 720, 1080, 1440, 2160)},
    "detail-h264.mp4": (detail(1080), H264),
    "detail-av1.webm": (detail(720), AV1),
    "count-24.webm": (COUNT.format(rate=24, seconds=12), VP9),
    "count-60.webm": (COUNT.format(rate=60, seconds=12), VP9),
    "motion-1080.webm": ("testsrc2=size=1920x1080:rate=60:duration=6", VP9),
    "motion-1440.webm": ("testsrc2=size=2560x1440:rate=60:duration=6", VP9),
    "bars-film.webm": (
        FILM + "duration=9," + BARS.format(when=""), VP9_CLEAN),
    # Something shows up where the bars were, after eight seconds.
    "bars-given-up.webm": (
        FILM + "duration=12," + BARS.format(when=":enable='lt(t,8)'"), VP9_CLEAN),
    # Black above and below, but it isn't as wide as the picture: a title.
    "bars-title.webm": (
        "color=black:size=1920x1080:rate=30:duration=9,"
        "drawbox=x=760:y=200:w=400:h=680:color=white:t=fill", VP9),
}


def make(name):
    source, codec = CLIPS[name]
    path = FOLDER / name
    if path.exists():
        return
    unfinished = path.with_stem("unfinished-" + path.stem)
    colours = "-color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv".split()
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", source, "-pix_fmt", "yuv420p",
         *colours, *codec, str(unfinished)],
        check=True, stderr=subprocess.PIPE, text=True,
    )
    unfinished.replace(path)


def make_all():
    FOLDER.mkdir(exist_ok=True)
    missing = [name for name in CLIPS if not (FOLDER / name).exists()]
    if missing:
        print(f"Making {len(missing)} test videos, only needed once...", flush=True)
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(make, missing))


if __name__ == "__main__":
    make_all()
