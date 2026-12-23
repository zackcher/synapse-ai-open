# Worker setup

Start with a new account workspace or isolated development resources. The supplied configuration uses a placeholder database ID, disables public preview URLs and leaves paid generation disabled.

1. Build from the repository root with `pnpm build`. The app assets are in `dist/` and Wrangler can bundle `cloudflare/worker.ts`.
2. Copy `cloudflare/wrangler.jsonc` to the ignored `cloudflare/wrangler.production.jsonc`. Set a unique Worker name and configure your own route behind Cloudflare Access.
3. Create a D1 database and a private R2 bucket. Use the binding names `DB` and `MEDIA` in your configuration. Replace the placeholder ID and resource names. Apply the SQL migrations in numeric order only to the intended new database.
4. Configure an Access application and a policy for your users. Set `ACCESS_TEAM_DOMAIN` to the team hostname without a protocol, `ACCESS_AUD` to the application audience and `SYNAPSE_PUBLIC_ORIGIN` to the HTTPS origin. Keep the Worker first for asset requests.
5. Keep credentials in Worker secrets. Use a fresh random signing key for `SYNAPSE_MEDIA_SIGNING_KEY` when signed media is needed. Supply only the provider credentials you plan to use. The configuration types are in `native/types.ts`.
6. Before enabling live generation, confirm that signed-out requests cannot read project data, that separate identities cannot see each other's assets and that the selected storage, model access and spending limits are correct.

The `SYNAPSE_PHASE1_ENABLED`, `SYNAPSE_ENABLE_GENERATION` and `USE_MOCK_ETAPE_2` switches control different parts of the application. Keep provider credentials absent for an entirely offline test. The scheduled handler can advance pending jobs and contact providers in a configured environment.

No automatic deployment runs when code is published. Do not use Vite's local API as an internet-facing service.
