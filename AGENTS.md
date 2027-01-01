# Arcadia AGENTS.md Instructions

Arcadia LLM instructions for the purposes of code review & implementation.

## Review

When reviewing the application, be sure to flag typos, code correctness, DRY/KISS violations, and run the following checks:

- npm run check
- npm run lint

Tests (Choose which one is appropriate for the changes):

- npm run test (Runs all unit & e2e tests)
- npm run test:unit (Runs only vitest unit tests)
- npm run test:browser (Runs only vitest browser tests)
- npm run test:e2e (Runs only playwright e2e tests)
- npm run test:coverage (Runs all unit/browser tests and generates coverage report)

## Temporary: Initial Project Direction

### Design Requirements

- Minimal bundle size for fast time to first paint
- Local-first storage (Sqlite) & data processing, no backend server necessary
- Cross-platform, works anywhere even without internet (service workers for offline functionality)
- Zero-friction onboarding, no sign-ups, pop-ups, or advertisements, plug and play, app is useable immediately after opening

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

## Architecture

### Terminology

- **Domain:** A concept across layers such as character, chat, git, etc
- **Layer:** A layer of the application such as state, model, service, data, etc

### Target Platforms

- Web - Static web app (nginx, Caddy, Docker) - SvelteKit (`adapter-static`) with sqlite-wasm backend & service workers for offline functionality
- Desktop - Windows, Linux, MacOS - Tauri with Sqlite backend
- Mobile - Android, iOS - Capacitor with Sqlite backend

### Project Structure

```text
src/
├── service-worker.ts       # Offline service worker
├── routes/                 # SvelteKit pages & layouts
└── lib/
    ├── error.ts            # AppError variants & formatting helpers
    ├── logger.ts           # Shared module-scoped logger
    ├── ui/                 # Shared Svelte UI components (ErrorPage, Toast)
    ├── state/              # Svelte state orchestration
    ├── model/              # Valibot schemas & types (identifier, pagination, etc.)
    ├── db/                 # IndexedDB connection & transaction helpers
    ├── data/               # Data repositories & persistence details
    └── service/            # Business logic & transaction orchestration
src-tauri/                  # Tauri desktop application
android/                    # Capacitor Android application
ios/                        # Capacitor iOS application
e2e/                        # Playwright end-to-end tests
tests/                      # Vitest unit, browser, and component tests
├── common/                 # Shared test fixtures, mocks, and helpers
└── */                      # Mirrors src/lib/ structure
```

## TypeScript Conventions

### Type-Safety

Utilize strict type safety:

- Validate at boundaries e.g. user inputs, API responses, before writing to database, when reading from database, etc
- Utilize `valibot` schemas for runtime type validation at boundaries.
- Avoid `if(!value)` checks for falsy values, instead use `if(value === undefined)` or `if(value === null)` to avoid unintended type expansion.

### Import & Barrel Exports

`lib/` modules utilize a barrel export format with a depth of 2 e.g. `#lib/service`, `#lib/data`, `#lib/model`.

- `package.json` and `tsconfig.json` are configured to resolve to the `#lib/...` barrels.
- Do not include the file extension in imports, favor `#lib/service/git` instead of `#lib/service/git/index.ts`
- Exports can inline `{ function, type TypeName }` for small module exports, for larger modules with many exports favor a separate `export { function }` & `export type { TypeName }` grouped sequentially by respective module.

#### Import Ordering

Imports are to be ordered alphabetically and in the following blocks:

```ts
// Framework/language imports (TypeScript, Svelte, Playwright)

// Package imports (Valibot, idb)

// Project imports (#lib/service, #lib/data, etc)

// Relative imports (e.g. ./git, ./identifier)
```

## Storage

### Git-like version control

The primary storage driver for application entities uses a git-like version control implemented in indexedDB that can be used via `GitService` to orchestrate the following:

- `Repo` - Repository encapsulating the domain e.g. character, chat, etc. The `activeRef` is the current head branch of the repository. (UUIDv4)
- `Ref` - Branches of a repository, points to a `commitId` as the head of the branch or `null` if the branch is empty. ([RepoId, RefName] composite key)
- `Commit` - Immutable, global commits that can be shared across repos and branches but cannot be deleted unless garbage collected. (SHA-256 hash content-addressed ID)
- `GitObject` - Is either:
  - `GitJsonObject` containing a JSON payload such as a character card or chat data. Content-addressed by SHA-256 hash of fields. (SHA-256 hash content-addressed ID)
  - `GitTreeObject` with key value records referencing objects/blobs. (SHA-256 hash content-addressed ID)
- `GitBlob` - Immutable binary data such as PNG characer cards. (SHA-256 hash content-addressed ID)

See `lib/model/git` for details on the git model fields.
See `lib/model/identifier` for details on what fields the SHA-256 content hash is computed from.
See `lib/service/git/index.ts` module docs for an `@example` on how to utilize the git service.

### BaseRepository

Data layer repositories extend `BaseRepository` which provides a set of common methods for basic CRUD operations for single-store entities. (e.g. `createRecord()`, `getRecord()`, `updateRecord()`, `deleteRecord()`, etc)

See `lib/data/repository.ts` for details.

### Transaction Participation

Utilize the `withTransaction()` helper which will utilize a caller-supplied transaction if provided, otherwise it will create a new transaction for the operation.

- All data/service methods which perform CRUD operations should accept a `transaction?: Transaction` argument and utilize `withTransaction()` unless they must perform a non-database-related async operation within the method.
- You cannot peform a non IndexedDB async operation within an IndexedDB transaction, doing so will commit early and throw an error.
  - We utilize a prepare -> persist pattern to perform the async operations before the transaction opens. See `lib/service/git/index.ts` module docs for an example of this pattern (`prepareCommit()` -> `createCommit()`).
  - `squashRef()` in `lib/service/git/ref.ts` demonstrates what to do if the method must perform the async operation internally (readonly transaction to get required data -> async operation -> readwrite transaction to persist, cannot accept caller-supplied transactions as a caveat).

See `lib/data/transaction.ts` for details on the `withTransaction()` helper.

## Logging & Error Handling

All error variants and helper methods can be found defined in `lib/error.ts`. All errors should extend the base `AppError` class.

- Utilize the `getLogger()` method from `lib/logger.ts` to create a module-scoped logger for logging messages and errors.
- Error logging should be performed at the top-level of the call stack which generally will be the UI script in the svelte page under `routes/` or in a UI state orchestrator under `lib/state/`.
- Utilize the `showToast()` method (via `ToastController` set in `routes/+layout.ts`) to display a user-facing error message in the UI with `describeError()` to format an error type for display.
- For error handling regarding `valibot` schema failures (`ValidationError`/`CorruptRecordError`), utilize the `summarizeIssues()` helper to strip user content from the error message before throwing the error.

The logger error is the direct error message and stack trace, while the toast message is a user-facing error message which omits implementation details that may be confusing to the user.

## Documentation Conventions

- For private helpers utilize a single line JSDOC providing a brief overview
- For modules, provide a summary line of the modules purpose, followed by a behavioral description of its key methods. For modules that expect the caller to orchestrate multiple methods or more complex state, provide an `@example` block.
- For methods publicly accessible via `#lib/...`, document like so:

```ts
/**
 * Single sentence summary
 *
 * 1-3 sentences of behavioral description should the method have any caveats,
 * side effects, prior steps, or other important information for the caller to know.
 *
 * @param paramName - Description of the parameter.
 * @returns Description of the return value
 * @throws ErrorType - Description of the error case.
 */
```

Note: For `ErrorType`, you may generalize to a parent error class from a lower-level domain. Rather than narrowing on subtype, document the base class, e.g. favor `DatabaseError` over its children `CorruptRecordError`/`TransactionError` for service methods, while data layer methods should document the specific child error variants they throw.

## Test Conventions

Ensure tests cover all reachable execution paths and error cases.

- Use `npm run test:coverage` to verify coverage.
- Narrow to specific files using `npm run test:coverage -- tests/model/pagination.test.ts` for minimal execution time.

Tests are to be ordered by:

- Happy path (Basic, minimal success case which returns a non-null value)
- Variants (Early returns, additional arguments that change execution path, & behavior compared to the happy path)
- Errors (Invalid inputs, corrupt records, conflicting database state, etc)

Within a test they are ordered like so separated by a newline:

- Seeding (fixtures and database state)
- Execution (Calling the method under test)
- Assertion (Validating the result of the execution & if applicable the database state)

What to cover in tests:

- Thin service method wrappers around data layer methods should prioritizing testing wiring (e.g. arguments are being passed & transaction participation)
- Test only errors which the method throws itself, no need to to test a service method propagates a data layer error, the data layer should have its own tests for that.
- Validate transaction participation
  - For `readwrite` methods ensure changes are rolled back (Get directly from DB after to ensure nothing was persisted).
  - For `readonly` methods ensure writes within a transaction can be read before a commit (Get directly from DB after to ensure nothing was persisted).
  - For multi-store orchestrators that have multiple write calls ensure all prior writes are rolled back if the final write step fails.

### Error Tests

For methods that throw the same error type for multiple cases, narrow on the regex of the error message to ensure the test isn't passing due to a different error case.

```ts
const rejection = repos.update(initial.id, empty);

await expect(rejection).rejects.toThrow(ValidationError);
await expect(rejection).rejects.toThrow(/Update patch.*cannot be empty/);
```

Note: If there is only a singular error case, then a simple `toThrow(ErrorType)` is sufficient.

### Cross-Platform Tests

- `playwright` for web E2E tests
- `tauri-driver` for Linux/Windows E2E tests (macOS is not supported due to lack of a system WebDriver)
- `maestro` for Android/iOS E2E tests

## Notes & Caveats

- In `*.svelte` files, use `SvelteMap` instead of `Map` for mutable maps otherwise lint will warn against this. (`Found a mutable instance of the built-in Map class. Use SvelteMap instead. (eslint svelte/prefer-svelte-reactivity)`)
