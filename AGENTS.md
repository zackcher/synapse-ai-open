# Synapse AI development

- Start with README.md and BUILD_STATE.md. Keep the existing React studio and Cloudflare-native production architecture.
- Install with `pnpm install --frozen-lockfile`. Validate changes with `pnpm run typecheck`, `pnpm test --maxWorkers=1`, and `pnpm build`. For UI work install Chromium with `pnpm exec playwright install chromium` and run `pnpm run test:web`.
- Use mocked providers and fixtures. Do not use production secrets, call paid generation, deploy, or run remote D1 migrations unless explicitly authorized for that action.
- Keep uploads, generated customer media, deployment diagnostics, local databases and environment files out of Git. Retain synthetic test fixtures and the public sample assets.
- Update BUILD_STATE.md when a change affects architecture, release state, or a known blocker.
