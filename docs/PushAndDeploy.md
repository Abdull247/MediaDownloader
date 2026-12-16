# Docker build and Render deploy

A copy-paste playbook for shipping an app as a **container image** built by
GitHub Actions, published to a registry, and deployed on **Render as an
image-backed service**. Written so an agent can reproduce it on another project
with the same commands.

Verified working on this repo on 2026-12-03: Actions builds and pushes
`ghcr.io/abdull247/reelixstreaming`, Render runs it, and the workflow triggers a
Render deploy after each push to `master`.

## Architecture

```
git push (master)
  -> GitHub Actions
       1. buildx build  (Dockerfile)
       2. push image    -> ghcr.io/<owner>/<repo>:latest, :<branch>, :sha-<short>, :1.2.3 on v* tags
       3. POST deploy hook -> Render
  -> Render pulls the image and (re)deploys the service
```

Two independent halves:
- **Build + publish** happens entirely in CI; the image is the artifact.
- **Deploy** is just an HTTP POST to the Render service's deploy hook. Render
  pulls the tag named in the service settings.

## Files this playbook creates

| File | Purpose |
|---|---|
| `Dockerfile` | Builds the runtime image. |
| `.dockerignore` | Keeps secrets, VCS and dev files out of the build context. |
| `.github/workflows/docker-publish.yml` | Build, push to the registry, trigger Render. |

Plus two things set outside the repo:
1. A registry (GHCR is the default here; needs no extra secret).
2. A Render **image-backed** service + a deploy hook secret in GitHub.

---

## 1. Dockerfile

Node example that runs as a non-root user:

```dockerfile
FROM node:22-alpine

# HOST=0.0.0.0 is required: the app's own default binds 127.0.0.1, which is
# unreachable from outside the container. Render overrides PORT at runtime.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

WORKDIR /app

# Dependencies first so this layer is cached across source-only changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src ./src
COPY config ./config
# Any file the code reads at runtime must be copied in. This app's GET /verify
# requires test/fixtures/captured-requests.json, so it has to be in the image.
COPY test/fixtures/captured-requests.json ./test/fixtures/captured-requests.json

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1

CMD ["node", "src/serve.js"]
```

Rules that matter, and why:
- **`HOST=0.0.0.0`** — a container binding to `127.0.0.1` is a black hole to the
  health check and the proxy. Set it even if the app defaults to loopback.
- **`PORT`** — Render injects `PORT` (default `10000`); the app must read it.
  The `ENV PORT=3000` here is only the local-`docker run` fallback.
- **Copy only what runs.** Use `npm ci` (needs a committed `package-lock.json`)
  over `npm install`; use `--omit=dev` to drop devDependencies.
- **Copy runtime-read files explicitly.** Grep the code for
  `readFile`, `readFileSync`, `require('...json')`, config paths, fixtures.
  A file that is read but not copied fails at runtime, often only on one route.
  Lazy `require()` inside a handler will not fail at startup.
- **Non-root `USER node`** (built into `node` images). If the app writes cache
  files, point them at `/tmp`; this image's caches already default to
  `os.tmpdir()`.
- **HEALTHCHECK** hits the app's own liveness route. `wget` ships with alpine.

Non-Node stacks: swap the base image and install command (`python:3.12-slim` +
`pip install -r requirements.txt`, etc.). The `HOST`/`PORT`/non-root/copy rules
are unchanged.

## 2. .dockerignore

Copy this and adjust. The only hard rule: **never let `.env` / secrets into the
build context**, and do not exclude anything you `COPY` in the Dockerfile.

```
node_modules
.git
.github
.vercel
.env
.env.*
*.log
npm-debug.log*
temp/
*.har

# Not needed at runtime.
docs
scripts
NewAppAndriodManifest.xml
README.md
```

Do not rely on `!re-include` negations for paths you `COPY`; just do not exclude
their parent directory. (Here `test/` is left in the context because the
Dockerfile copies one file from it.)

## 3. GitHub Actions workflow

`.github/workflows/docker-publish.yml`, pushing to **GHCR**:

```yaml
name: Publish Docker image

on:
  push:
    branches: ['master']      # your default branch
    tags: ['v*']
  workflow_dispatch:

env:
  REGISTRY: ghcr.io
  # metadata-action lowercases this, so an uppercase owner is fine.
  IMAGE_NAME: ${{ github.repository }}

jobs:
  build-and-push:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write          # lets the built-in GITHUB_TOKEN push packages
      attestations: write
      id-token: write

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Set up Buildx
        uses: docker/setup-buildx-action@v3

      - name: Log in to GHCR
        uses: docker/login-action@v3
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}   # auto-minted, not a stored secret

      - name: Derive tags and labels
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}
          tags: |
            type=ref,event=branch
            type=sha,format=short
            type=semver,pattern={{version}}
            type=semver,pattern={{major}}.{{minor}}
            type=raw,value=latest,enable={{is_default_branch}}

      - name: Build and push
        uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          cache-from: type=gha
          cache-to: type=gha,mode=max

      - name: Trigger Render deploy
        if: github.ref == 'refs/heads/master'   # only the branch that updates :latest
        env:
          RENDER_DEPLOY_HOOK_URL: ${{ secrets.RENDER_DEPLOY_HOOK_URL }}
        run: |
          if [ -z "$RENDER_DEPLOY_HOOK_URL" ]; then
            echo "::warning::RENDER_DEPLOY_HOOK_URL is not set, skipping Render deploy."
            exit 0
          fi
          curl -fsS --retry 3 --retry-delay 5 -X POST "$RENDER_DEPLOY_HOOK_URL"
```

Notes:
- **No username/PAT secrets for GHCR.** `github.actor` supplies the username and
  `secrets.GITHUB_TOKEN` is minted per run; `permissions: packages: write` is
  what authorizes the push. A PAT is only needed to push into a *different*
  repo's package.
- **GHCR names must be lowercase.** `docker/metadata-action` lowercases the image
  name for you, so `${{ github.repository }}` with an uppercase owner is safe.
- Replace `master` in both places if your default branch differs.

### Variant: Docker Hub instead of GHCR

Swap the `env`, the login, and add two repo secrets
(`DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`):

```yaml
env:
  REGISTRY: docker.io
  IMAGE_NAME: ${{ secrets.DOCKERHUB_USERNAME }}/<repo>
# login step:
      - uses: docker/login-action@v3
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ secrets.DOCKERHUB_USERNAME }}
          password: ${{ secrets.DOCKERHUB_TOKEN }}
```

---

## 4. Render: image-backed service

1. Render Dashboard -> **New +** -> Web Service -> **Existing Image**.
2. Image URL: `ghcr.io/<owner>/<repo>:latest` (or a pinned tag/digest). Format:
   `[HOST]/[PATH]/[IMAGE]:[TAG]` or `...@sha256:...`.
3. If the registry package is **private**, add a credential. GHCR packages are
   private by default. Render -> Workspace Settings -> **Container Registry
   Credentials** -> add a GitHub username + a PAT with `read:packages`.
   Alternatively make the package public (package Settings -> Change visibility).
4. Region, instance type, and env vars (see below). Render sets `PORT`; do **not**
   set `HOST` (the image already sets `0.0.0.0`).
5. The service's health check path should match the app's liveness route
   (`/health` here).

Blueprint (`render.yaml`) equivalent for an image service:

```yaml
services:
  - type: web
    name: my-app
    runtime: image
    region: singapore
    plan: starter
    image:
      url: ghcr.io/<owner>/<repo>:latest
      creds:
        fromRegistryCreds:
          name: <workspace-registry-credential-name>   # only for a private image
    healthCheckPath: /health
    envVars:
      - key: TRUST_PROXY
        value: "true"
      # - key: <SECRET_NAME>   # sync: false, set in the dashboard
      #   sync: false
```

`runtime: docker` (build the Dockerfile on Render instead) is the other option;
use `runtime: image` when the image is prebuilt in CI.

## 5. Auto-deploy secret

1. Render -> your service -> Settings -> **Deploy Hook** -> copy the URL
   (`https://api.render.com/deploy/srv-XXXX?key=YYYY`).
2. GitHub -> repo Settings -> Secrets and variables -> Actions -> New secret
   named exactly **`RENDER_DEPLOY_HOOK_URL`**, value = that URL.

That is the only secret the deploy path needs.

---

## 6. Verify

Local (mirrors what the image does):

```bash
npm ci --omit=dev --no-audit --no-fund
HOST=127.0.0.1 PORT=3011 node src/serve.js &     # then:
curl -s -w '\n%{http_code}\n' http://127.0.0.1:3011/health
```

CI: the Actions run for your commit must end green; the log shows the pushed
tags and the deploy-hook response.

Registry: `docker pull ghcr.io/<owner>/<repo>:latest` from a clean shell — if it
asks for auth on a public package, visibility is still private.

Render: after the hook fires, the service's Deploys page shows a new deploy.

`docker` is **not** available inside this dev container, so image builds can only
be verified through the Actions run, not locally.

---

## Gotchas

| Symptom | Cause | Fix |
|---|---|---|
| Container health check / proxy can't reach the app | App bound `127.0.0.1` | Set `ENV HOST=0.0.0.0` in the Dockerfile |
| App runs but Render routes to the wrong port | App ignores `PORT` | Read `process.env.PORT`; Render injects it |
| One route 500s only in the image | A file it reads at runtime was not copied | Copy every runtime-read path (fixtures, config) |
| Push fails `denied: permission_denied` / `write_package` | Missing `permissions: packages: write` (or org forces read-only) | Add the permissions block; check repo/org workflow-permission settings |
| Push fails `repository name must be lowercase` | Uppercase owner in the image name | Let `metadata-action` handle it, or lowercase it explicitly |
| Render `unauthorized` pulling the image | Private package, no credential | Add a Render registry credential, or make the package public |
| New image pushed but Render still serves the old one | Image-backed services do **not** auto-deploy on a tag move | Trigger via deploy hook (this workflow does) |
| Deploy pulls a stale image | Render caches *public* images by mutable tag | Use `:latest` only with a private image + credential, or pin an immutable tag/digest via the hook's `imgURL` param |
| Workflow green but nothing deployed | `RENDER_DEPLOY_HOOK_URL` unset (step warns and skips) | Create the secret |
| Two deploys per push | Git-backed service auto-deploy *and* the hook both fire | Keep only one (this setup is image-backed, so disable auto-deploy) |
| Deploy step "succeeds" instantly but app is stale | The hook only *queues* the deploy; the step returns before it finishes | Poll Render's API with a `RENDER_API_KEY` if you need to wait |

## Customization checklist

- [ ] `IMAGE_NAME` / registry -> your owner and repo.
- [ ] Branch name in `on.push.branches` and in the deploy step's `if:`.
- [ ] Dockerfile `COPY` list -> every runtime-read path for this app.
- [ ] `HOST`/`PORT`/`EXPOSE`/health route -> match the app.
- [ ] Render image URL tag -> matches the tag the workflow publishes.
- [ ] Create the `RENDER_DEPLOY_HOOK_URL` secret.
- [ ] Add the Render registry credential for a private registry.
- [ ] Set the app's real env vars on the Render service (names only; never in the repo).


