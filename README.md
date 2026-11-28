# cf-relay

Cloudflare Pages Function that acts as an HTTPS relay and reports the egress
identity Cloudflare presents to the outside world.

## Endpoints

| Path | What it does |
|---|---|
| `/` | info page |
| `/whoami` | shows the egress IP / geo that third-party services see |
| `/proxy?url=<urlencoded>` | fetches an `https://` URL through Cloudflare and returns it |

`/proxy` accepts GET, POST, PUT, PATCH, DELETE and forwards the body, so it
works for JSON APIs.

Only `https://` targets are allowed, and private address ranges are rejected.

## Deploy via Cloudflare Dashboard (no CLI)

1. Cloudflare Dashboard -> **Workers & Pages** -> **Create**
2. Choose **Pages** -> **Connect to Git**
3. Pick this repository, branch `main`
4. Build settings:
   - Framework preset: **None**
   - Build command: *(leave empty)*
   - Build output directory: *(leave empty)*
5. **Save and Deploy**

Your site appears at `https://<project-name>.pages.dev`.

## Why Pages instead of Workers

`*.workers.dev` is blocked from mainland China. `*.pages.dev` is not, which is
the whole point of using Pages here.

## Test

```
https://<project>.pages.dev/whoami
https://<project>.pages.dev/proxy?url=https%3A%2F%2Fapi.openai.com%2Fv1%2Fmodels
```

## Limits

- Free plan: 100,000 requests per day
- Subrequests per invocation are capped, so one call cannot fan out arbitrarily
- The egress IP belongs to Cloudflare's network, not to you
