# Arcadia AGENTS.md Instructions

Application is currently in prototype stage which means the following:

- We're beelining functionality & MVP first
- Unit, integration, and E2E tests are totally backburnered for the time being, do not worry about adding test cases yet
- API is highly subject to change throughout the prototyping phase, hence why adding tests will only result in churn and should be avoided

## Review

When reviewing the application, be sure to flag typos, code correctness, DRY/KISS violations, and run the following checks:

- npm run check
- npm run lint

## Architecture

### Platform targets:

- Web with indexedDB storage backend (Primary focus until MVP)
- Desktop (Tauri) & mobile (Capacitor)
  - Eventually we'll add a small Rust backend with an sqlite storage backend & LLM proxy for CORS-restricted providers like Nano-GPT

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
