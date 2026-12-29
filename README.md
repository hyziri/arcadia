# Arcadia

[![codecov](https://codecov.io/gh/hyziri/arcadia/graph/badge.svg?token=SLMzoDZu4W)](https://codecov.io/gh/hyziri/arcadia)
[![wakatime](https://wakatime.com/badge/user/5ce5ec6e-43ee-4803-8412-1b1d4b4b2ba4/project/92ac99ad-f1bc-4fd1-8fc2-4f32eb7860e5.svg)](https://wakatime.com/badge/user/5ce5ec6e-43ee-4803-8412-1b1d4b4b2ba4/project/92ac99ad-f1bc-4fd1-8fc2-4f32eb7860e5)

An LLM-driven world simulation app with git-like version control that runs anywhere. Data is stored and processed on the client, users can bring any LLM they choose be it locally hosted or a remote provider with their own API keys.

> **Status: Pre-Alpha** Core data storage and cross-platform build infrastructure are in progress. There is no usable user-facing UI yet.

## Roadmap

### v0.1 — Core Chat & Persistence

- [ ] Cross-platform persistence (migrate git-like storage from IndexedDB to SQLite across web, mobile, and desktop)
- [ ] LLM provider configuration (local and remote BYO API key)
- [ ] Chat composer & branching history (rewind, regenerate, swipe)
- [ ] Character card import (v2 spec) & editor
- [ ] Preset import & editor

### v0.2 — World Simulation

- [ ] LLM Tool calling
- [ ] Character states, agendas, and daily schedules
- [ ] Graph node-based locations and routes
- [ ] End-to-end encrypted cross-device sync

## Quickstart

**Prerequisites:**

- [NodeJS](https://nodejs.org/en/download)

```sh
# start the development server
npm run dev

# or start the server and open the app in a new browser tab
npm run dev -- --open
```

## Android / iOS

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
