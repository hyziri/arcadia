# Arcadia

[![codecov](https://codecov.io/gh/hyziri/arcadia/graph/badge.svg?token=SLMzoDZu4W)](https://codecov.io/gh/hyziri/arcadia)
[![wakatime](https://wakatime.com/badge/github/hyziri/arcadia.svg)](https://wakatime.com/badge/github/hyziri/arcadia)

An LLM-driven world simulation app with git-like version control that runs anywhere. Data is stored and processed on the user's client and they can bring any LLM they choose be it locally hosted or a remote provider with their own API keys.

> [!WARNING]
> **Status: Pre-Alpha** Core data storage and cross-platform build infrastructure are in progress. There is no usable user-facing UI yet.

**Target platforms:**

- **Web:** [Static web app](#web) · [Docker](#docker) (SvelteKit)
- **Desktop:** [Windows, macOS, Linux](#desktop-tauri) (Tauri)
- **Mobile:** [Android, iOS](#android--ios-capacitor) (Capacitor)

## Roadmap

### v0.1 — Core Chat & Persistence

- [x] CI/CD pipelines (GitHub Actions)
  - Verify Svelte builds, static code analysis passes, tests pass, and cross-platform builds succeed on pull requests before pushing to `main` branch
  - Deploy `main` branch to staging nginx static web server with each merged pull request to validate deployment (<https://staging.arcadia.hyziri.com>)
- [x] Cross-platform build (web, desktop, mobile)
- [ ] Cross-platform persistence (migrate git-like storage from IndexedDB to SQLite across web, mobile, and desktop)
- [ ] LLM provider configuration (local and remote BYO API key)
- [ ] Chat composer & branching history (rewind, regenerate, swipe)
- [ ] Character card import (v2 spec) & editor
- [ ] Preset import & editor
- [ ] Release build CI/CD (build web, docker image, desktop, and mobile for production release)

### v0.2 — World Simulation

- [ ] LLM Tool calling
- [ ] Character states, agendas, and daily schedules
- [ ] Graph node-based locations and routes
- [ ] End-to-end encrypted cross-device sync

## Quickstart

All local targets (Web, Desktop, Mobile) require [Node.js](https://nodejs.org/en/download) and installing dependencies first:

```sh
# install dependencies
npm ci
```

> For **Docker**, only Docker is required, dependencies are installed inside the container.

### Web

> [!WARNING]
> **HTTPS Required (LAN / Remote Access):** Arcadia relies on the browser WebCrypto API (`crypto.subtle`) to compute content-addressed SHA-256 IDs for git entities (commits, blobs, objects) as well as Service Workers for offline support. Browsers restrict these APIs to [Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts) (`https://` or `http://localhost`). If you host the web app or a docker container on a LAN IP or custom domain, place it behind a TLS-terminating reverse proxy (e.g., Traefik, Caddy, or Nginx).

#### Production

```sh
# build static bundle to build/
npm run build

# preview the production build locally
npm run preview
```

#### Local Development

```sh
# start the development server
npm run dev

# or start the server and open the app in a new browser tab
npm run dev -- --open
```

#### Docker

**Prerequisites:**

- [Docker](https://docs.docker.com/get-docker/) with Docker Compose

```sh
# Build and start the container (serves on http://localhost:3000 by default)
docker compose up -d --build

# Or override the host port
PORT=8080 docker compose up -d --build
```

### Desktop (Tauri)

**Prerequisites:**

- **All platforms:** [Rust](https://rustup.rs/) (`stable-msvc` toolchain on Windows)
- **Linux (Debian/Ubuntu):** `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `build-essential`, `curl`, `wget`, `file`, `libxdo-dev`, `libssl-dev`
- **Windows:** [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (_Desktop development with C++_); WebView2 is preinstalled on Windows 10 (1803+) and Windows 11
- **macOS:** Xcode Command Line Tools (`xcode-select --install`)

```sh
# Start the desktop app in development mode
npm run tauri:dev

# Build the desktop app and bundle installers
npm run tauri:build
```

### Android / iOS (Capacitor)

**Prerequisites:**

- **Android:** JDK 21 and [Android Studio](https://developer.android.com/studio) (with Android SDK)
- **iOS:** macOS with [Xcode](https://developer.apple.com/xcode/)

```sh
# Build the web app and sync assets to android/ and ios/
npm run cap:sync

# Open in Android Studio
npm run cap:android

# Open in Xcode (macOS only)
npm run cap:ios
```

## Tests

```sh
# Install playwright chromium browser for e2e tests (Only required once)
npx playwright install chromium

# To run all unit, browser, & e2e tests
npm run test

# To run specific tests
npm run test:unit
npm run test:browser
npm run test:e2e

# To watch vitest tests for changes
npm run test:unit:watch
npm run test:browser:watch
```

## AI / LLM Disclosure

This codebase uses LLM-assisted tools for code review, scaffolding boilerplate, documentation, tests, and routine refactors. All generated code is reviewed, tested, and maintained by a human according to the standards in [`AGENTS.md`](./AGENTS.md).
