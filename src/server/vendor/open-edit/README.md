# Open Edit utility subset

Source: https://github.com/veedstudio/open-edit
Pinned revision: 7f212e0484a01d976fb3e68d4adc9f6373c19346
Copyright 2026 VEED LIMITED. Apache-2.0; full LICENSE and NOTICE retained here.

Allowlist: edl, apply-edl, retime-transcript, mix-audio, probe, args, json-file and transcript types. Retiming CLI removed; config replaced with Synapse local binary adapter. No render/, browser renderer, VEED services, generation, login, installation hooks or telemetry imported. Synapse executes pure graph utilities with bounded asynchronous FFmpeg processes. Synapse owns creative direction, providers, ASS compositing and final export checks.
