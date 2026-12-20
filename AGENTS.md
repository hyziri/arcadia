# Arcadia AGENTS.md Instructions

## Review

When reviewing the application, be sure to flag typos, code correctness, DRY/KISS violations, and run the following checks:

- npm run check
- npm run lint

Tests (Choose which one is appropriate for the changes):

- npm run test (Runs all unit & e2e tests)
- npm run test:unit (Runs only vitest unit tests)
- npm run test:browser (Runs only vitest browser tests)
- npm run test:e2e (Runs only playwright e2e tests)

## Architecture

### Platform targets:

- Web with indexedDB storage backend (Primary focus until MVP)
- Desktop (Tauri) & mobile (Capacitor)
  - Eventually we'll add a small Rust backend with an sqlite storage backend & LLM proxy for CORS-restricted providers like Nano-GPT

### Core Feature Targets

- Chat-based UI
  - Regenerate, rewind, and swipe for alternate LLM responses, easily branchable and reversible at any time.
- Frictionless onboarding: Access the app easily from anywhere on any device with no sign-ups or pop-ups. It should effectively be plug and play.
- Git-based storage: Character edits, chat history can easily be reverted to previous versions at any time.
  - Commits are immutable but garbage collected which runs lazily when a ref head is reverted or repo deleted and the commit has nothing else referencing it.
- Secure device syncing: End-to-end encrypted data synced across devices
- World simulation from character cards (https://github.com/malfoyslastname/character-card-spec-v2)
  - Import character cards from other LLM UIs and seamlessly plug them in to character simulation, state, & scheduling system
- Character states, profiles, and schedules
  - Characters have their own agendas, daily routines, habits, likes and dislikes
- Graph node-based locations system
  - Connections between nodes represent routes such as doorways between rooms or trains, buses, sidewalks between destinations

### Project Structure

routes/
lib/

- ui/ (Svelte UI components)
- state/ (Svelte state orchestration)
- api/ (API helper methods)
- model/ (Valibot schemas & types, including API models, go here)
- data/ (Data repositories & persistence details)
- service/ (Business logic, persistence organization within transactions)

### Design Considerations

- Minimal bundle size for fast time to first paint
- Local-first storage & data processing, no backend server necessary
- Works anywhere, even without internet (service workers for offline functionality)

## Notes

- In `*.svelte` files, use `SvelteMap` instead of `Map` for mutable maps otherwise lint will warn against this. (`Found a mutable instance of the built-in Map class. Use SvelteMap instead. (eslint svelte/prefer-svelte-reactivity)`)
