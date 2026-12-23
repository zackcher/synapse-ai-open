# Architecture

The application has two runtimes. The browser uses a local Node API during development. A separate Worker handles authenticated projects, background jobs and private media in a hosted installation.

| Path | Responsibility |
| --- | --- |
| `src/renderer/` | React studio, creative brief, script review, reference images and media controls |
| `src/shared/` | Project state, formats, brief normalization and job contracts |
| `src/domain/` | Typed creative direction, voice and video provider adapters and mock implementations |
| `src/server/` | Development API, local SQLite workspace, edit decisions, captions and FFmpeg rendering |
| `cloudflare/worker.ts` | Access verification, request routing and scheduled work |
| `cloudflare/native/` | Native Worker storage, background processing, provider requests and media validation |
| `cloudflare/migrations/` | Schema migrations for new D1 databases |
| `tests/` | Unit tests, media fixtures, Worker integration checks and browser scenarios |

## First changes to explore

- To change the way a brief becomes a generation request, start with `src/shared/phase1.ts` and the project schema in `src/domain/project/`.
- For video timing, start with `src/server/ugc-sample.ts` and `src/server/ugc-render.ts`. Run `pnpm sample` after changing a cut or caption and inspect the new verification report.
- To understand retry behavior, follow the request ID from the studio into `cloudflare/native/jobs.ts`. Reuse the same request ID for a retry of the same intent.

## Limits

The UI tests simulate provider responses. They do not establish access to any live model, pricing plan or external service. A hosted installation needs its own identity policy, database, object storage and provider configuration. Credential-free development covers local briefs, the sample renderer and tests.
