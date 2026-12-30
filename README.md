# Brand Brain

Brand Brain is a shared workspace for your team and its AI agents. Keep the brief, approved claims, source files and draft history together. Give an agent access to one brand over MCP, ask for a draft and review its work before it goes out.

![An agent’s draft email waiting for a person to approve, request changes or decline in Brand Brain](.github/reviews.png)

- **Book** holds your profile, guidelines, goals and sourced facts. Agents read from it before they write.
- **Reviews** collects drafts from agents and teammates. Approve them, edit them or ask for changes.
- **Playbooks** and **Learning** turn finished work and reviewer corrections into steps and checks you can reuse.
- **MCP access** gives each agent its own token and a list of brands it can open.

Brand Brain is at version 0.1 and changes often. [Back up](#back-up-and-upgrade) before each upgrade.

[Self-host with Docker](#self-host-with-docker) · [Connect an agent](#connect-an-agent) · [Use HTTPS](#host-over-https) · [Back up and upgrade](#back-up-and-upgrade) · [Build a module](#create-a-module) · [Apache 2.0](LICENSE)

## Self-host with Docker

The default installation runs the web app, PostgreSQL and S3-compatible storage on your machine. You can create your own Brain without a Daoco account, invitation, paid plan, external storage credentials or AI provider key. You control the data and backups. You can also use [Daoco’s hosted app](https://app.daoco.org/) with a separate account.

Install Docker with the Compose plugin and support for Linux containers. The first build downloads images and packages. For a reproducible installation, use a [pinned release](#install-a-pinned-release). To try the latest source, run the following in a terminal.

```sh
git clone https://github.com/daocodotorg/brand-brain.git
cd brand-brain
docker compose up --build -d --wait
docker compose ps -a
docker compose logs app
```

Open [Brand Brain](http://127.0.0.1:3489/) and [set up your first brand](#set-up-your-first-brand). The first owner code is private. A restart before setup generates a new code. Use the latest one from the app logs.

### Install a pinned release

Use Bash and the stock Compose configuration. Open the [Brand Brain workflow](https://github.com/daocodotorg/brand-brain/actions/workflows/checks.yml), sign in to GitHub, select a successful push to `main` and download the `brain-<commit>-<attempt>` artifact. Unzip it to get the source archive, `source.json` and `SHA256SUMS` together. The workflow retains these candidates for 30 days. Keep a copy for rollback. Compare the checksum with the build summary for that commit. In the extracted directory, verify the download. Use `shasum -a 256 -c SHA256SUMS` on macOS.

```sh
sha256sum -c SHA256SUMS
```

Continue only if the check passes. Keep the project name and revision with your installation records. If you already have a project called `brain`, choose a fresh name.

```sh
archive=$(echo daoco-brand-brain-*.tar.gz)
export BRAIN_REVISION=${archive#daoco-brand-brain-}
export BRAIN_REVISION=${BRAIN_REVISION%.tar.gz}
tar -xzf "$archive"
cd daoco-brand-brain
export COMPOSE_PROJECT_NAME=brain
bash scripts/self-host.sh install "$COMPOSE_PROJECT_NAME"
docker compose logs app
```

### Set up your first brand

The first owner uses a private setup code from the server to prove they control the installation. You only need an invitation to join someone else’s brand.

1. Check that `db`, `storage` and `app` are healthy. The `credentials` helper exits after preparing the data services.
2. Open [Brain on this computer](http://127.0.0.1:3489/). Paste the latest **First owner setup token** from the app logs into **Setup code** and choose **Verify code**. Keep the token and logs private.
3. Name your brand and create the owner account. In **Book**, add a voice guideline, a product fact with a source and a goal for your first draft.

Compose binds the app to localhost. If port 3489 is busy, set `BRAIN_PORT` in a private `.env` using [the example](.env.example) and use that port in the URLs below. To stop the app, run `docker compose down`. Restart with `docker compose up --no-build --pull never -d --wait` from the same project. **Adding `-v` to `down` deletes your data and generated credentials.**

### Sign in or join a brand

Once setup is complete, sign in with the account you created on that server. To create another brand, go to **Settings → Brands → Create another brand**. A private installation does not accept public signups.

To invite someone, go to **Settings → Members** and choose **Invite editor** or **Invite viewer**. Share the server address and the one-time invitation code privately. The code expires in 24 hours. A new teammate chooses **I have an invitation** on the sign-in screen. Someone who already has an account on that server signs in and uses **Settings → Brands → Join another brand**.

### Optional Convex installation

If you use `bun run self-host:convex up` instead of the default Compose installation, run `bun run self-host:convex setup you@example.com` on the server with your own email address. Open the printed setup URL, paste the private **Setup code** and enter the same email. With the default local inbox, run `bun run self-host:convex code you@example.com` to get the separate 8-digit verification code. The older `invite` command still works for owner setup.

## Connect an agent

Brain supplies context and records work. Your agent runs in the client you choose. For the local Compose installation, open **Settings**, give the agent a name, select the brands it can access and choose **Create agent token**. Use a separate token per agent.

If you use [Daoco’s hosted app](https://app.daoco.org/) instead, follow its [connection guide](https://docs.daoco.org/agents/connect).

If a host shares connections between bots, give each bot its own connector and token. Check `whoami` before writing.

New tokens created in Settings start with Book reads. Choose broader access for a worker that needs to claim tasks, submit drafts or deliver files. The Book can contain private guidance. Only connect a client you trust.

In **Settings → Agents**, the owner who created the connection can **Pause agent** across all its brands. Resuming leaves held tasks, learning automation and publishing handoffs disabled until you enable them separately. Revoke a compromised token and check any work scheduled with an external provider.

The local server limits requests and changes across workers. When a limit is reached, wait for the suggested delay and retry the same write with its original request ID. To block agent access to a brand, put its ID in `BRAIN_PAUSED_AGENT_BRANDS` in the server environment. Separate multiple IDs with commas. On local PostgreSQL installations, `BRAIN_AGENT_LIMIT_SCALE` adjusts request and action rates from 0.1 to 10 times the defaults. Review queue and media limits stay fixed. Recreate the app container after changing these settings.

Configure a Streamable HTTP MCP client on the same computer with `http://127.0.0.1:3489/mcp`. Store the token in the client’s secret store and send it as a bearer token. A remote client needs a reachable HTTPS address. Keep credentials out of prompts and screenshots.

Try this request in your agent.

> Use `whoami` and `list_brands` to check your access. Ask me which brand to use if there’s more than one. Get the brief with `get_brief`, then draft an email about our current goal. Cite the source for each product claim and flag anything you can’t verify. Leave the draft for me to review.

To retire outdated brand information or a document, use `search` and `get_record` to confirm the entry. Call `propose_archive` with `brandId`, `id`, `baseVersion` from `latestVersion`, a `reason` and a unique `requestId`. Share the review link when returned. Even in YOLO mode, a person must approve the archive. Approval removes the entry from current briefs and search. A person can restore an earlier version from history.

For work queued in Brain, connect a worker that can claim the request. The [command-line client](scripts/brain.mjs) includes `watch-briefs` and `watch-learning` for running your own programs.

### Turn a conversation or a completed run into a Playbook

In the chat where you did the work, ask a connected agent with Full Brain access to save the method.

> Turn this thread into a Daoco Playbook draft. Keep the reusable steps, inputs and checks. Replace customer names and one-off details with placeholders. Leave out the transcript, private data and finished copy. Give me the draft link.

The agent sends its summary through `draft_playbook` with `source` set to `conversation`. Brain has no direct access to the chat history. For a completed brief, the agent can supply `source` set to `work` and its own current `workId` and `workVersion` from `list_my_briefs`. In the app, open a completed run and choose **Save as Playbook** to edit a starter draft based on the run and its steps.

For a discussion in Brain, open **Run notes → Create Playbook from shared notes**. Select individual notes as editable workflow steps. Direct messages stay out of the picker.

Check the draft for private details before publishing. Only a person can publish. A draft does not replace the published version.

### Remember a reviewer correction

In **Learning → Overview**, open a correction and choose **Save as a test**. Choose a phrase from the rejected copy, a better example and the channel to check. **Learning → Tests** lets you try copy, remove a check and see repeated phrases and first-pass approvals by agent and channel. Matches ignore case and spacing. A warning in Reviews leaves the decision with the reviewer.

## Host over HTTPS

Set `PUBLIC_ORIGIN` to the exact external HTTPS origin, such as `https://brain.example.org`, before starting the app. Terminate TLS at a trusted proxy and forward the original Host header. Keep PostgreSQL and the object store private. Optional Google and X sign-in use `/api/auth/google/callback` and `/api/auth/x/callback` on that origin.

For a Linux server with a DNS name and ports 80 and 443 available, the [Caddy configuration](deploy/vps/https.yaml) sets the HTTPS origin from `BRAIN_DOMAIN`. Set your hostname and keep the same Compose files and project name for future commands.

```sh
export BRAIN_DOMAIN=brain.example.org
export COMPOSE_FILE=compose.yaml:deploy/vps/https.yaml
docker compose up --build -d --wait
```

## Back up and upgrade

These commands are for the default Compose installation. Use Bash and a private directory outside the checkout on a disk Docker can mount. Before maintenance, check the Docker context and project with `docker compose ps`. Pause incoming traffic, agents and other writers. A full backup contains **all brands, files and account data**. Encrypt it and keep an off-host copy along with the matching release and private configuration.

```sh
mkdir -p "$HOME/brain-backups"
snapshot="$HOME/brain-backups/$(date -u +%Y%m%dT%H%M%SZ)"
./scripts/backup.sh "$snapshot"
docker compose ps
```

The [backup script](scripts/backup.sh) stops the app to copy the database and bucket together, then attempts to restart it if it was running. Check its health. If a maintenance lock remains after an interruption, verify that all maintenance processes and containers have stopped before removing the empty `.cache/recovery.lock` directory.

The first start with PostgreSQL schema version 4 moves records, work and activity out of each brand document into separate rows. The conversion runs in one transaction and needs temporary disk space for the new rows, indexes and write-ahead log. Allow extra startup time for large histories. Keep older app instances stopped and retain the pre-upgrade backup for rollback. Brand exports keep the same format.

For an app update, save the previous source and settings and test recovery. Verify and extract the new archive in a separate directory. Repeat the revision exports above, set `COMPOSE_PROJECT_NAME` to your existing project and bring over the private configuration. Check `docker compose ps`. With one app container running and writes paused, run the [release helper](scripts/self-host.sh) from the new release. It requires the stock Compose file.

```sh
snapshot="$HOME/brain-backups/pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ)"
bash scripts/self-host.sh upgrade "$COMPOSE_PROJECT_NAME" "$snapshot"
docker compose ps
```

The helper builds the app, saves the previous image and snapshots the database and files before replacing the app. Verify owner sign-in, a known record, a file download and access restrictions before resuming traffic. Plan database and storage engine updates separately.

To roll back a completed upgrade, pause traffic, stop the upgraded app and restore into a fresh project. Use the **previous release** with its matching settings on the same CPU architecture. Keep `snapshot` set to the trusted pre-upgrade directory created by the helper.

```sh
docker compose stop app
export COMPOSE_PROJECT_NAME="brain-rollback-$(date -u +%Y%m%d%H%M%S)"
bash scripts/self-host.sh rollback "$COMPOSE_PROJECT_NAME" "$snapshot"
```

Verify the recovered installation before switching traffic. Continue using the new project name. If a migration or recovery fails, leave the target offline and preserve the original volumes. Never run old code against a migrated database.

## Restore a snapshot

Use an isolated host with fresh volumes, the release that made the backup and no other writers. Keep external integrations disconnected. Set `snapshot` to the absolute path of a trusted backup on that host. Start only the data services before restoring.

```sh
export COMPOSE_PROJECT_NAME="brain-restore-$(date -u +%Y%m%d%H%M%S)"
docker compose build app
docker compose up -d --wait db storage
./scripts/restore.sh "$snapshot"
```

[Restore](scripts/restore.sh) checks the backup and requires an empty database and bucket. If it fails, keep the target offline and retry in a fresh project. After success, run `docker compose up -d --wait app` on the isolated host. Verify records, permissions and file contents. Reconcile any credentials revoked or work completed since the backup before switching traffic to a single installation.

## How this repository relates to Daoco Hosted

This repository contains the complete self-hosted Brand Brain. Daoco runs its hosted service from a separate private repository that adds accounts, billing and managed backups, and picks up reviewed changes from here. A hosted release never updates your installation. Use the [upgrade procedure](#back-up-and-upgrade) when you are ready.

Each successful build of `main` includes a `source.json` manifest with the commit and Git blob IDs of its source files, so anyone building on Brand Brain can compare their copy.

## Develop

Use Bun 1.3.14 and Node.js 22.24.0 to match the container. From a clean checkout, run the type checker, tests and production build with the following commands.

```sh
bun install --frozen-lockfile
bun run check
```

With Docker running, use `BRAIN_RECOVERY_TEST=1 bun run check` to include disposable database tests. The [web app](src/web/App.tsx), [server](src/server/index.ts), [MCP endpoint](src/server/mcp.ts) and [domain logic](src/domain/) are good starting points for contributions.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

### Create a module

The [module SDK](src/sdk/index.ts) and [working example](examples/sample/) are for developers building a compatible host. Standalone Brain keeps its module registry empty. Generating a project leaves your running Brain and brand data unchanged.

From the checkout root, supply a lowercase module ID and an optional new directory. The default directory is the ID in the current folder. The generator refuses to overwrite any existing directory.

```sh
bun run create-module sample ../sample
cd ../sample/packages/module
bun install --frozen-lockfile --ignore-scripts
bun run check
```

The generated repository contains an npm package, React page, MCP tool declaration and handler, internal Convex query, local tests and a GitHub Actions workflow. See its [setup guide](examples/sample/README.md) for CI and host integration. The SDK copy in the package pins the contract for offline development. Review it alongside host changes when upgrading.

Use `parseModuleManifest` to validate the JSON descriptor before registering any code. SDK v1 requires an exact numeric `sdkVersion` of `1`, a stable `major.minor.patch` package version, relative routes, a `web/` TSX entry point and unique tool names. Every requested capability must be listed in `MODULE_CAPABILITIES`. The manifest cannot grant permissions or install code. A host must independently authorize and bind each operation.

## License

Brain uses the [Apache License 2.0](LICENSE). The Daoco name and logos identify the project. The bundled fonts [Inter](public/inter-LICENSE.txt), [Instrument Sans](public/instrument-sans-LICENSE.txt) and [Instrument Serif](public/instrument-serif-LICENSE.txt) use the SIL Open Font License 1.1. The web build includes third-party notices in `dist/third-party-licenses.txt`.
