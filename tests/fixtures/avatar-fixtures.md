# Avatar finishing fixtures

These are synthetic, locally generated test patterns and sine-wave audio. They contain no customer or provider media.

- avatar-extra-tail.mp4: 160x240 H.264 at30fps,4s; AAC44.1kHz,2.5s; no B-frames. Success case must present75frames/2.5s after finishing, with unchanged AAC and mdat bytes.
- avatar-reordered.mp4: same inputs with two B-frames. Finishing must fail closed because this MVP does not truncate reordered decoder dependencies.

Generated offline using FFmpeg testsrc2 and sine inputs, libx264 medium preset/CRF35, AAC64kbps, faststart. Set -bf0 for the success fixture and -bf2 for the reordered fixture. Production finishing uses neither FFmpeg nor an encoder.
