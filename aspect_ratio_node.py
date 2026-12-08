"""NearestAspectRatio — name the aspect ratio of an image or a video from a list."""

import math
import re

import av
from av.error import FFmpegError

from .video_source import _first_video_stream, _rotation_quadrant

try:
    from comfy_api.input_impl import VideoFromFile
except ImportError:  # ComfyUI too old to have the VIDEO type
    VideoFromFile = None

# Landscape from square outwards, then the same ratios turned. The editor's
# "reset" button reads this back out of the node definition, so it is the only
# copy of the list.
COMMON_RATIOS = (
    "1:1",
    "5:4",
    "4:3",
    "3:2",
    "16:10",
    "16:9",
    "2:1",
    "21:9",
    "4:5",
    "3:4",
    "2:3",
    "10:16",
    "9:16",
    "1:2",
    "9:21",
)
DEFAULT_RATIOS = ", ".join(COMMON_RATIOS)

_SEPARATORS = re.compile(r"[\s,;]+")
_RATIO = re.compile(r"(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)")


def _number_text(text):
    """`016` -> `16`, `2.390` -> `2.39`, `1.0` -> `1`: one spelling per value."""
    whole, _, fraction = text.partition(".")
    whole = whole.lstrip("0") or "0"
    fraction = fraction.rstrip("0")
    return f"{whole}.{fraction}" if fraction else whole


def parse_ratios(text):
    """`"16:9, 4:3"` -> `[("16:9", 16/9), ("4:3", 4/3)]`, in the order written.

    Entries are `W:H` with positive numbers (decimals allowed, so `2.39:1`
    works), separated by commas, semicolons or any whitespace. A repeated entry
    is kept once. Anything else raises with the offending entry named.
    """
    ratios = []
    seen = set()
    for token in _SEPARATORS.split(str(text or "").strip()):
        if not token:
            continue
        match = _RATIO.fullmatch(token)
        if match is None:
            raise ValueError(
                f"Aspect ratio list: '{token}' is not a ratio. "
                "Write each entry as W:H, for example 16:9."
            )
        width, height = float(match.group(1)), float(match.group(2))
        if width <= 0 or height <= 0:
            raise ValueError(
                f"Aspect ratio list: '{token}' has a zero side; both must be positive."
            )
        label = f"{_number_text(match.group(1))}:{_number_text(match.group(2))}"
        if label not in seen:
            seen.add(label)
            ratios.append((label, width / height))
    if not ratios:
        raise ValueError("The aspect ratio list is empty; add at least one W:H entry.")
    return ratios


def nearest_ratio(width, height, ratios):
    """The `(label, value)` entry closest to `width / height`.

    Distance is measured on the logarithm of the ratio, so being 10% too wide
    and 10% too tall count the same, and a list that holds every ratio in both
    orientations answers symmetrically for a turned picture. On a tie the entry
    written first wins.
    """
    target = math.log(width / height)
    return min(ratios, key=lambda entry: abs(math.log(entry[1]) - target))


def exact_ratio(width, height):
    """The input's own ratio as `(label, value)`, the label in lowest terms."""
    divisor = math.gcd(width, height)
    return f"{width // divisor}:{height // divisor}", width / height


def _first_frame_size(source):
    """Display size of a video file's first frame, or None if it cannot be read."""
    if hasattr(source, "seek"):
        source.seek(0)
    try:
        with av.open(source, mode="r") as container:
            stream = _first_video_stream(container)
            if stream is None:
                return None
            frame = next(container.decode(stream), None)
            if frame is None:
                return None
            width, height = int(frame.width), int(frame.height)
            if _rotation_quadrant(frame) % 2:
                width, height = height, width
            return width, height
    except (FFmpegError, OSError):
        return None


def _video_size(video):
    """`(width, height)` of the frames a VIDEO decodes to, without decoding them all.

    `get_dimensions()` is the cheap answer and the right one for everything
    except an uncropped file: there ComfyUI reports the *coded* size, while
    `get_components()` turns the frames by the stream's display rotation — a
    phone clip shot upright would read as 16:9. So a plain file has its first
    frame decoded here instead, which is also literally "the first frame".
    """
    if VideoFromFile is not None and isinstance(video, VideoFromFile):
        get_crop = getattr(video, "get_active_crop_rect", None)
        if get_crop is None or get_crop() is None:
            size = _first_frame_size(video.get_stream_source())
            if size is not None:
                return size
    get_dimensions = getattr(video, "get_dimensions", None)
    if get_dimensions is not None:
        width, height = get_dimensions()
        return int(width), int(height)
    return _image_size(video.get_components().images)


def _image_size(images):
    """`(width, height)` of the first frame of an IMAGE batch `[B, H, W, C]`."""
    if images.shape[0] == 0:
        raise ValueError("The image batch is empty")
    return int(images.shape[-2]), int(images.shape[-3])


class NearestAspectRatio:
    """Pick the entry of an editable ratio list closest to the input's shape."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "ratios": (
                    "STRING",
                    {
                        "default": DEFAULT_RATIOS,
                        "multiline": False,
                        "tooltip": "The aspect ratios to choose from, as W:H entries separated "
                        "by commas (decimals work: 2.39:1). The one closest to the input is "
                        'returned; on a tie the one written first wins. "Edit ratios…" below '
                        "opens an editor for this list.",
                    },
                ),
                "exact": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "label_on": "exact",
                        "label_off": "nearest",
                        "tooltip": "Off: return the entry of `ratios` closest to the input. "
                        "On: ignore the list and return the input's own ratio — width / height "
                        "as the number, and the size reduced to lowest terms as the text "
                        "(1920 × 1080 is 16:9, 640 × 352 is 20:11).",
                    },
                ),
                "swap": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "label_on": "H:W",
                        "label_off": "W:H",
                        "tooltip": "On: turn the input on its side before the ratio is "
                        "looked up — a 1920 × 1080 input is treated as 1080 × 1920, so it "
                        "gets the nearest entry of `ratios` to 9:16 (or, with `exact`, 9:16 "
                        "itself). Without `exact` the answer is always an entry of the list.",
                    },
                ),
            },
            "optional": {
                "images": (
                    "IMAGE",
                    {
                        "tooltip": "An image or an image batch; a batch is judged by its first "
                        "frame. Connect this or `video`, not both."
                    },
                ),
                "video": (
                    "VIDEO",
                    {
                        "tooltip": "A video, judged by its first frame — only that frame is "
                        "read. Connect this or `images`, not both."
                    },
                ),
            },
        }

    RETURN_TYPES = ("FLOAT", "STRING")
    RETURN_NAMES = ("aspect_ratio", "text")
    OUTPUT_TOOLTIPS = (
        "The ratio as width / height (16:9 is 1.7778): the chosen list entry's "
        "value, or with `exact` on the input's own. With `swap` on, for the input turned on its side.",
        "The ratio as text: the chosen entry as written in the list (16:9), or "
        "with `exact` on the input's size in lowest terms (20:11). With `swap` on, "
        "for the input turned on its side.",
    )
    FUNCTION = "find"
    CATEGORY = "load-gif-as-video"
    DESCRIPTION = (
        "Looks at the size of an image or a video (the first frame) and returns "
        "the closest entry of an editable list of aspect ratios, as a number and "
        "as text. With `exact` on it returns the input's own ratio instead, and "
        "with `swap` on the input is turned on its side first (1920 × 1080 is read as 1080 × 1920)."
    )

    # `exact` and `swap` have defaults so a prompt queued before the widgets
    # existed still runs.
    def find(self, ratios, exact=False, swap=False, images=None, video=None):
        if images is not None and video is not None:
            raise ValueError("Connect either `images` or `video`, not both")
        if images is not None:
            width, height = _image_size(images)
        elif video is not None:
            width, height = _video_size(video)
        else:
            raise ValueError("Connect `images` or `video`")
        if width <= 0 or height <= 0:
            raise ValueError(f"The input has no area ({width} x {height})")

        size = f"{width} × {height}"
        if swap:
            # Before the lookup, not after it: the list is searched for the
            # turned input, so the answer is always one of its entries.
            width, height = height, width
        if exact:
            # The list is not read at all here, so a broken one cannot fail a
            # run that does not use it.
            label, value = exact_ratio(width, height)
        else:
            label, value = nearest_ratio(width, height, parse_ratios(ratios))
        # Not an output node, but the executor forwards `ui` from any node that
        # runs; the row under `ratios` shows this line.
        notes = [name for name, on in (("exact", exact), ("swapped", swap)) if on]
        summary = f"{size} → {label}" + (f" ({', '.join(notes)})" if notes else "")
        return {"ui": {"text": (summary,)}, "result": (value, label)}


NODE_CLASS_MAPPINGS = {
    "NearestAspectRatio": NearestAspectRatio,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "NearestAspectRatio": "Nearest Aspect Ratio",
}
