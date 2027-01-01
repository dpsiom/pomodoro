# Pomodoro Focus Timer

A responsive Pomodoro timer for desktop, tablet, and mobile, deployed at
[pomodoro.iomdev.com](https://pomodoro.iomdev.com/). The production build is pre-rendered for
fast, crawlable initial HTML and hydrates into an interactive React application.

![Pomodoro Focus Timer](public/og-image.png)

## Features

- Focus, short-break, and long-break modes
- Configurable session lengths stored in the browser
- Automatic long break after a configurable number of focus sessions
- Audio, browser notification, and Screen Wake Lock support
- Responsive layout and visible deployed release version
- Pre-rendered H1 and SEO metadata, sitemap, robots file, and structured data

## Requirements

- Node.js 22 (`.nvmrc` is provided)
- npm 11 or a compatible npm version
- Chromium for browser and Lighthouse checks

## Development

```bash
nvm use
npm ci
npm run setup:browsers
npm run dev
```

The development server prints its local URL. The most useful commands are:

```bash
npm run lint          # Static checks
npm test              # Unit tests
npm run build         # Vite build plus React pre-render
npm run test:browser  # Runtime, responsive, and crawlability checks
npm run test:seo      # Lighthouse thresholds
npm run check         # Complete local/CI suite
```

The production output is generated in `dist/` and is intentionally not committed.

## Architecture

- `src/App.jsx` contains the React timer and settings UI.
- `src/timer.js` contains independently tested timer utilities.
- `scripts/prerender.jsx` injects the initial React markup into the Vite output.
- `public/` contains crawl discovery files, icons, the manifest, and social preview.
- `scripts/release-version.mjs` derives the visible application release from the exact source commit.
  The private npm package has valid date-derived metadata, independent of build release identity.

## Deployment

AWS Amplify monitors `main`. The checked-in `amplify.yml` installs pinned dependencies, runs
the production build, and publishes `dist/`. After a deployment, the footer version and the
live `robots.txt`/`sitemap.xml` endpoints provide quick release and crawlability checks.

The Docker workflow also publishes the verified `main` source to GitHub Container Registry.
The UTC CalVer is `vYYYY.MM.DD`, for example `v2027.01.01` and `v2027.01.01.2`. The suffix
is the source commit's position among first-parent commits on the same UTC date, so gaps
are possible if a commit never publishes; there is no `.1` suffix. Amplify and Docker derive
the same release without waiting for one another or writing generated metadata to `main`.
The footer, OCI version label and matching Git tag identify the same source release.

Calendar and `sha-<7-character-source-SHA>` image aliases are immutable. A retry verifies
and reuses the original digest, repairing only missing aliases; a stale run must not
replace `latest`. Existing Git tags and old image aliases remain available. Private npm
metadata uses the npm-valid date-derived form `YYYYMMDD.0.N` in both package files; it is
not the published release counter.

Normal source builds require complete Git history. Amplify fetches full history if its
checkout is shallow. For a Docker build outside GitHub Actions, explicitly supply the
version and source SHA (the Docker build context intentionally excludes `.git`):

```sh
docker build --tag pomodoro:local \
  --build-arg POMODORO_RELEASE_VERSION="$(node scripts/release-version.mjs)" \
  --build-arg POMODORO_SOURCE_SHA="$(git rev-parse HEAD)" .
```

## Contribution workflow

All changes start from a prioritised, labelled GitHub issue and are delivered through a pull
request. See `AGENTS.md` for the exact agent and release requirements.
