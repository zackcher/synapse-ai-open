# Everyday bottle

Run `pnpm sample` in the repository root to render three five-second scenes. The fictional offer, illustration and locally synthesized narration are supplied for testing.

The renderer creates source clips, sets cut windows, aligns captions to the speech and mixes audio into a 720 × 1280 video. Each invocation uses a fresh directory under `.web-data/samples/`. The command prints the video location.

Open `output/synapse-sample-15s.mp4` for the prebuilt example. Keep `output/intro-frame.png`, the MP4 and the three WAV files in version control because tests and the sample renderer use them.
