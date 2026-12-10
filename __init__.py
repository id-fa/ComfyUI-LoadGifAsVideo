from .aspect_ratio_node import NearestAspectRatio
from .load_gif_as_video_node import LoadGifAsVideo
from .load_video_trim_node import LoadVideoTrim
from .loop_video_node import LoopVideo
from .save_as_animated_webp_node import SaveAsAnimatedWebP
from .save_as_gif_node import SaveAsGif

# Written out as literals, here and nowhere else, so that a scanner that reads
# the source without importing it (ComfyUI-Manager's node list crawler) finds
# every node name in one place.
NODE_CLASS_MAPPINGS = {
    "LoadGifAsVideo": LoadGifAsVideo,
    "LoopVideo": LoopVideo,
    "SaveAsGif": SaveAsGif,
    "SaveAsAnimatedWebP": SaveAsAnimatedWebP,
    "LoadVideoTrim": LoadVideoTrim,
    "NearestAspectRatio": NearestAspectRatio,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "LoadGifAsVideo": "Load GIF as Video",
    "LoopVideo": "Loop Video",
    "SaveAsGif": "Save as GIF",
    "SaveAsAnimatedWebP": "Save as Animated WebP",
    "LoadVideoTrim": "Load Video (Trim & Loop Assist)",
    "NearestAspectRatio": "Nearest Aspect Ratio",
}

# Four scripts. `save_as_gif_preview.js` exists only because `SaveAsGif` and
# `SaveAsAnimatedWebP` have a VIDEO input: both node UIs read that slot as
# "preview this node as a video", which breaks on a .gif or .webp.
# `save_size_tools.js` is the aspect/scale row on those two nodes.
# `load_video_trim.js` is the Load Video node's panel: scrubbing, the crop box
# and the loop-point search. `aspect_ratio_list.js` is the list editor on
# `NearestAspectRatio`.
WEB_DIRECTORY = "./web"

__all__ = [
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
    "WEB_DIRECTORY",
]
