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
