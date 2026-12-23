# Synapse AI

Plan a product video from a creative brief, edit the script and image direction, then review the voice and motion in one workspace. The React and TypeScript application includes a local renderer and a Cloudflare Worker for the hosted workflow.

[Watch the 15-second sample](samples/output/synapse-sample-15s.mp4) · [Architecture](BUILD_STATE.md) · [Contributing](CONTRIBUTING.md)

![Synapse AI creative brief, direction panel and live preview in a browser test using mock data](docs/studio.png)

## Run a first project

Use Node.js 22.13 or newer and pnpm 10.11.0. Node 24 works well. From the repository root, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm sample
pnpm dev
```

The sample uses a fictional bottle, three synthetic audio clips and a local FFmpeg process. It prints the path to a vertical MP4 under `.web-data/samples/`. Open the adjacent `edit-plan.json`, `captions.ass` and `verification.json` files to see how the cuts, captions and timing checks work. No provider keys are needed.

Open [the studio](http://127.0.0.1:5173) to work on a brief. Local data stays under `.web-data/`. Keep the development server on loopback. The local server and hosted Worker have different capabilities.

| Workflow | Where it runs |
| --- | --- |
| Compose a product brief and select format, duration and language | Local studio or Worker |
| Render the bundled three-scene sample | Local command line |
| Test script approval, image variants, voice and video job states | Browser tests using mock responses |
| Generate live media and store the finished assets | Configured Worker with your own storage and provider accounts |

The brief supports English, French, Arabic and Moroccan Darija. Provider support for individual features and languages varies. The browser's Compose and Export stages are still in development. The local sample renderer runs independently of those controls.

## Configuration

Local media rendering uses FFmpeg with libass and drawtext, plus an installed TrueType font. On Debian or Ubuntu install `fontconfig` and `fonts-liberation`. You can set `SYNAPSE_SAMPLE_FONT` to a font path and `FFMPEG_BIN` to an existing FFmpeg executable. If the binary download is unavailable, install dependencies with `pnpm install --frozen-lockfile --ignore-scripts` and use a system FFmpeg.

The hosted workflow requires separate Cloudflare Access, D1 and private R2 configuration. See [Worker setup](cloudflare/DEPLOY.md). Live generation can incur provider charges. The sample and automated checks run without paid API calls.

## Verify a change

```sh
pnpm run typecheck
pnpm test --maxWorkers=1
pnpm build
pnpm exec playwright install chromium
pnpm run test:web
```

The build checks the UI and Worker types, compiles the UI in `dist/` and audits the Worker bundle in `worker-dist/`. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use a compatible already-installed Chromium binary. The screenshot above shows a test workspace.

## License

Synapse AI code is available under the [MIT license](LICENSE). The [third-party notices](THIRD_PARTY_NOTICES.md) document the Open Edit utilities and bundled fonts. External services have separate terms and require their own accounts.
