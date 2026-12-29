# Arcadia

An LLM-driven world simulation frontend UI that can be ran anywhere. Application data is only ever stored & processed locally. Users can bring whichever LLM provider they choose be it local or remote using their own API keys.

## Quickstart

**Prerequisites:**

- [NodeJS](https://nodejs.org/en/download)

```sh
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

This codebase uses LLM-assisted tools for code review, scaffolding boilerplate, documentation, and tests, and routine refactors. All generated code is reviewed, tested, and maintained by a human according to the standards in [`Agents.md`](./AGENTS.md).
