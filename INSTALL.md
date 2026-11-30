# Self-host PidginDocs

This guide is a starting point for a single-owner Cloudflare Worker installation. Review the limits and external service requirements before using it with real data.

## Install from the Cloudflare template

[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/ashrocket/pidgindocs/tree/main/server) copies the public `server/` directory into your own repository and uses Workers Builds to deploy it in your account. The Worker source, Wrangler template, migrations, dependencies, and license notices are included. This installs the application; the separate static project website is not required.

Choose the Worker name and resource names, enter a new random `API_KEY`, set `OWNER_EMAIL`, and set `WORKER_URL` to your final HTTPS origin. Configure Resend or a `MAIL` binding if you want web sign-in. Keep the detected `npm run deploy` command: it applies D1 migrations through the `DB` binding before uploading the Worker. Cloudflare provisions the resources declared in `wrangler.toml`.

After deployment, check `/health`, verify that an unauthenticated `/api/audio` request returns 401, and sign in as the owner. On `/audio`, choose or drop an MP3, M4A, AAC or WAV file, a UTF-8 TXT/Markdown/HTML document, or paste text. Uploaded audio plays directly; document narration needs an ElevenLabs key. Without that key, narration may retain only its transcript. PDF and Word parsing are not included.

The equivalent manual steps are below. A local build or configuration check does not prove that your account's resource provisioning or mail provider is configured.

## Wrangler and Terraform

`server/wrangler.toml` is the application deployment template, including its entry point, resource bindings, Durable Object migrations, and schedules. Terraform is optional. Operators who already use it can provision infrastructure with the Cloudflare provider, then supply those resource IDs to a private Wrangler configuration. Keep ownership of each resource explicit so two tools do not overwrite it.

This repository does not currently ship a Terraform module. If Terraform also uploads the Worker, bundle it first and preserve all Wrangler compatibility flags, modules, bindings, migrations and schedules in the Terraform configuration. See Cloudflare's [Deploy button guide](https://developers.cloudflare.com/workers/platform/deploy-buttons/) and [Workers infrastructure-as-code guide](https://developers.cloudflare.com/workers/platform/infrastructure-as-code/).

## Prerequisites

- Node.js 22 or later and npm
- A Cloudflare account with Workers, D1, R2, KV, Queues, and Durable Objects available
- A Cloudflare API token scoped to the resources you create
- A long random `API_KEY` and an `OWNER_EMAIL`
- For web sign-in: a mail provider, either Resend (`RESEND_API_KEY` and `RESEND_FROM`) or a Cloudflare `send_email` binding named `MAIL`. Agents and the shell client sign in with `API_KEY` and need no email.
- Optional: APNs credentials for your own Apple app, and provider API keys for optional enhancement features

## Create resources

1. Copy `server/wrangler.toml` (the PidginCore entry) to a private local config if you need to change its bindings. The previous entry in `server/legacy/` has its own template, `server/wrangler.legacy.toml`, with its own migrations in `server/migrations`; do not mix the two on one database.
2. Create a D1 database, R2 bucket, KV namespace, queue and dead-letter queue, and update the corresponding IDs/names in your config.
3. Set `WORKER_URL` to the HTTPS Worker URL Cloudflare assigns, or to your own domain after configuring it.
4. Keep API and provider credentials in `.dev.vars` for local work or Cloudflare Worker secrets for deployment. Never commit those values.

## Run locally

```sh
cd server
npm ci
npm run db:migrate
npm run dev
```

Create `server/.dev.vars` using `.dev.vars.example`, then replace every placeholder. Open the local Worker URL, request a login link, and complete the owner setup flow.

## Deploy

Review your Cloudflare bindings and permissions, then deploy explicitly with the portable template:

```sh
cd server
npx wrangler d1 migrations apply DB --remote --config wrangler.toml
npx wrangler deploy --config wrangler.toml
```

Configure `API_KEY`, `OWNER_EMAIL`, and `WORKER_URL` as Worker variables or secrets as appropriate. Back up your own D1 and R2 data before applying future migrations. A successful deploy is not a substitute for checking your own domain, authentication, email, storage, and backup behavior.

## Optional Apple clients

Apple clients are not included in this repository. They need a separately reviewed app identity, signing team, API origin, universal-link domains, and third-party asset/license inventory before release.
