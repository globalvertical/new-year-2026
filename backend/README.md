# Backend — Cloudflare Worker + Durable Object

Authoritative show clock/state for the New Year countdown. See the root
README for the full contract, state machine, secrets and deployment flow.

```bash
npm ci
npm run dev     # wrangler dev on http://localhost:8787 (miniflare, local DO)
npm test        # state machine / CORS / rate-limit / test-clock tests
npm run deploy  # requires Cloudflare auth (CI uses GitHub Secrets instead)
```

Local test-clock (non-production only):

```bash
curl -H "x-test-now: 1798732800000" http://localhost:8787/api/show/state
```

Configuration lives in `wrangler.toml` `[vars]`; secrets
(`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, optional `TEST_CLOCK_KEY`)
are never committed.
