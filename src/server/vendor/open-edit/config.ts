// Synapse adapter: local binaries only; no VEED renderer or services.
import ffmpeg from "ffmpeg-static";
import ffprobe from "ffprobe-static";
export const FFMPEG = ffmpeg!;
export const FFPROBE = ffprobe.path;
