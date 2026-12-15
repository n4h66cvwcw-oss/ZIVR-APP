# ZIVR — Expo React Native Messaging App

## App Overview
ZIVR is a feature-rich iOS-style messaging app with unique innovations:
1. **Broadcast Check-In Groups** — members can't see each other, only sender sees replies, live reply progress bars, auto member reply simulation
2. **Musical Messages (two tiers)** — (a) raw audio clips via file picker shown as waveform player bubbles; (b) Music Card messages — 18 curated tracks across 6 moods (Energy/Vibe/Chill/Love/Good Mood/Attitude) rendered as gradient mini-player bubbles with animated EQ bars and play/pause
3. **Skin Store** — 3-tab (Store/AI Lab/My Skins) with ZivCoin purchases, AI-generated skins, gradient chat/bubble theming

### Key Features
- Optional per-chat lock on this device. Locked message text is kept in expo-secure-store (iOS Keychain / Android Keystore, WHEN_UNLOCKED_THIS_DEVICE_ONLY). The passcode check is a SHA-256 of the passcode plus a salt via expo-crypto, with no key stretching. Randomness comes from OS getRandomValues. The app bundles no cipher of its own. Messages stored on the server are the server copy and are not covered by the lock.
- Per-chat passcode lock (4-6 digit PIN) with hint and recovery email option
- A chat locked on this device shows "Locked on this device" in place of the message preview
- Export any chat thread to PDF (expo-print + expo-sharing) with full dates/times
- Advanced search: keyword, exact date, date range, time range, by sender — with highlighted results
- Multiple organize modes: Most Recent, Unread First, Alphabetical, Oldest First, Pinned First
- Filter tabs: All, Unread, Direct, Groups, Pinned, Locked
- Home screen widget configuration UI (Small/Medium/Large, up to 4 chat shortcuts) — **NOTE: True iOS home screen widgets require a native Swift/SwiftUI WidgetKit extension and a custom Expo config plugin. This cannot be implemented in JavaScript alone. The current widget-settings.tsx is a placeholder UI only and does NOT register any real iOS widget. Completing this feature requires native iOS development outside of Replit.**
- Beta Feedback pinned thread (`zivr-beta-feedback`) — messages stored in AsyncStorage queue (`@zivr_beta_feedback_queue`); email forwarding pathway is fully stubbed in `utils/betaFeedback.ts` — set `BETA_FEEDBACK_EMAIL` and add `POST /api/beta-feedback` route to activate
- Swipe-to-pin, swipe-to-mute, swipe-to-delete, swipe to Chat Settings
- Check-In broadcast groups with per-member reply panels and private side chats
- Audio message player with waveform visualization and pulse animation
- Emoji reactions on any message via long-press
- Read receipts, online status, "last seen" indicators
- Dark/light mode, Inter fonts, iOS-native design language

### ZivCoin In-App Purchases (IAP)
- `utils/purchases.ts` — `ZivCoinPackage` type with `emoji`, `fallbackPrice`, `bonus` fields; `VIBECOIN_PACKAGES` (100/500/1000/2500 coins); `fetchProducts()`, `purchaseZivCoinPackage()` using `expo-in-app-purchases`
- `context/SkinContext.tsx` — `addCoins(amount)` function to credit coin balance + persist to AsyncStorage; exposed in context
- `app/skin-store.tsx` — coin badge is now tappable, opens "Buy ZivCoins" bottom-sheet modal with 4 IAP packages, live store prices from IAP API (fallback to hardcoded), purchase spinner, success/failure handling
- **IAP product IDs**: `com.zivr.app.coins.100/500/1000/2500` (must be created in App Store Connect + Play Console before publishing)
- `expo-in-app-purchases` has no `app.plugin.js` config plugin — it is **not** listed in `app.json` plugins; native setup is handled automatically by EAS build

### AI Auto-Translation
- **`/api-server/translate`** (POST) — takes `{ text, targetLanguage, sourceLanguage? }`, returns `{ translatedText, targetLanguage }` via Anthropic claude-haiku-4-5
- **Profile → Language & Translation** — user sets their primary language (30 languages); stored as `primaryLanguage` ISO code in `ProfileContext` + `preferred_language` column in `vm_users`
- **Chat Settings → Auto-Translate** — per-chat `recipientLanguage` setting; when set, every plain-text message you send is translated to that language before delivery; `recipientLanguage` stored on the `Chat` type and persisted in AsyncStorage
- **Translation badge** — sent messages show a subtle `🌐 Translated to X` tag inside the bubble (only on sender's side)
- **Graceful fallback** — if translation fails, the original text is sent. Audio, image, and music messages are not translated. A device lock does not cover the server copy of a message.
- `artifacts/mobile/utils/languages.ts` — shared list of 30 languages with ISO code, English name, native name, flag emoji

### Real-Time Backend (NEW)
- **PostgreSQL** — `vm_users`, `vm_chats`, `vm_chat_members`, `vm_messages` tables (UUIDs, BigInt timestamps)
- **Socket.io** on the Express API server — rooms per chat, `user:join`, `message:send→message:new`, `typing:start/stop`, disconnect cleanup
- **REST routes**: `POST /api/users/register`, `GET /api/users/find`, `POST /api/chats/direct`, `POST /api/chats/group`, `GET /api/chats/:id/messages`
- **ServerContext** (`artifacts/mobile/context/ServerContext.tsx`) — socket client, server user ID (persisted in AsyncStorage), register, find users, create chats, typing events
- **Registration** happens silently on onboarding completion (fire-and-forget)
- **Find People tab** in New Chat screen searches live server users by name/@username
- **Live badge** + **typing indicator** appear in chat header for server chats
- All existing local-only features still work; server is opt-in per chat

### Architecture
- `artifacts/mobile/context/ServerContext.tsx` — socket connection, server user registration, user search, real-time events
- `artifacts/mobile/context/MessagingContext.tsx` — chat state, AsyncStorage persistence, the on-device lock, search, PDF export, socket integration
- `artifacts/mobile/utils/crypto.ts` — optional per-chat lock on this device. Locked text is stored with expo-secure-store (iOS Keychain / Android Keystore, WHEN_UNLOCKED_THIS_DEVICE_ONLY). The passcode check is SHA-256 of passcode plus salt via expo-crypto, with no key stretching. Randomness is OS getRandomValues. The app bundles no cipher of its own.
- `artifacts/mobile/app/(tabs)/index.tsx` — main chats screen with all filter/sort/organize features
- `artifacts/mobile/app/search.tsx` — advanced multi-mode search screen
- `artifacts/mobile/app/chat-settings/[id].tsx` — on-device lock, passcode, PDF export, delete
- `artifacts/mobile/app/widget-settings.tsx` — home screen widget configuration
- `artifacts/mobile/components/PasscodeModal.tsx` — 6-dot PIN entry with shake animation and hint/recovery
- `artifacts/mobile/components/MessageBubble.tsx` — message with audio player (expo-audio)
- `artifacts/mobile/components/ChatInput.tsx` — music note button for audio attachment

### Key packages
- expo-audio ~1.1.1 (replaces deprecated expo-av)
- expo-crypto (OS digests and getRandomValues) and expo-secure-store (iOS Keychain / Android Keystore)
- expo-print ~15.0.8 (PDF generation)
- expo-mail-composer ~15.0.8 (recovery email)
- expo-sharing (share PDF files)
- expo-document-picker (attach audio files)
- @react-native-async-storage/async-storage (local persistence)
- react-native-keyboard-controller (keyboard avoidance)
- expo-haptics (tactile feedback)

---

# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Structure

```text
artifacts-monorepo/
├── artifacts/              # Deployable applications
│   └── api-server/         # Express API server
├── lib/                    # Shared libraries
│   ├── api-spec/           # OpenAPI spec + Orval codegen config
│   ├── api-client-react/   # Generated React Query hooks
│   ├── api-zod/            # Generated Zod schemas from OpenAPI
│   └── db/                 # Drizzle ORM schema + DB connection
├── scripts/                # Utility scripts (single workspace package)
│   └── src/                # Individual .ts scripts, run via `pnpm --filter @workspace/scripts run <script>`
├── pnpm-workspace.yaml     # pnpm workspace (artifacts/*, lib/*, lib/integrations/*, scripts)
├── tsconfig.base.json      # Shared TS options (composite, bundler resolution, es2022)
├── tsconfig.json           # Root TS project references
└── package.json            # Root package with hoisted devDeps
```

## TypeScript & Composite Projects

Every package extends `tsconfig.base.json` which sets `composite: true`. The root `tsconfig.json` lists all packages as project references. This means:

- **Always typecheck from the root** — run `pnpm run typecheck` (which runs `tsc --build --emitDeclarationOnly`). This builds the full dependency graph so that cross-package imports resolve correctly. Running `tsc` inside a single package will fail if its dependencies haven't been built yet.
- **`emitDeclarationOnly`** — we only emit `.d.ts` files during typecheck; actual JS bundling is handled by esbuild/tsx/vite...etc, not `tsc`.
- **Project references** — when package A depends on package B, A's `tsconfig.json` must list B in its `references` array. `tsc --build` uses this to determine build order and skip up-to-date packages.

## Root Scripts

- `pnpm run build` — runs `typecheck` first, then recursively runs `build` in all packages that define it
- `pnpm run typecheck` — runs `tsc --build --emitDeclarationOnly` using project references

## Packages

### `artifacts/api-server` (`@workspace/api-server`)

Express 5 API server. Routes live in `src/routes/` and use `@workspace/api-zod` for request and response validation and `@workspace/db` for persistence.

- Entry: `src/index.ts` — reads `PORT`, starts Express
- App setup: `src/app.ts` — mounts CORS, JSON/urlencoded parsing, routes at `/api`
- Routes: `src/routes/index.ts` mounts sub-routers; `src/routes/health.ts` exposes `GET /health` (full path: `/api/health`)
- Depends on: `@workspace/db`, `@workspace/api-zod`
- `pnpm --filter @workspace/api-server run dev` — run the dev server
- `pnpm --filter @workspace/api-server run build` — production esbuild bundle (`dist/index.cjs`)
- Build bundles an allowlist of deps (express, cors, pg, drizzle-orm, zod, etc.) and externalizes the rest

### `lib/db` (`@workspace/db`)

Database layer using Drizzle ORM with PostgreSQL. Exports a Drizzle client instance and schema models.

- `src/index.ts` — creates a `Pool` + Drizzle instance, exports schema
- `src/schema/index.ts` — barrel re-export of all models
- `src/schema/<modelname>.ts` — table definitions with `drizzle-zod` insert schemas (no models definitions exist right now)
- `drizzle.config.ts` — Drizzle Kit config (requires `DATABASE_URL`, automatically provided by Replit)
- Exports: `.` (pool, db, schema), `./schema` (schema only)

Production migrations are handled by Replit when publishing. In development, we just use `pnpm --filter @workspace/db run push`, and we fallback to `pnpm --filter @workspace/db run push-force`.

### `lib/api-spec` (`@workspace/api-spec`)

Owns the OpenAPI 3.1 spec (`openapi.yaml`) and the Orval config (`orval.config.ts`). Running codegen produces output into two sibling packages:

1. `lib/api-client-react/src/generated/` — React Query hooks + fetch client
2. `lib/api-zod/src/generated/` — Zod schemas

Run codegen: `pnpm --filter @workspace/api-spec run codegen`

### `lib/api-zod` (`@workspace/api-zod`)

Generated Zod schemas from the OpenAPI spec (e.g. `HealthCheckResponse`). Used by `api-server` for response validation.

### `lib/api-client-react` (`@workspace/api-client-react`)

Generated React Query hooks and fetch client from the OpenAPI spec (e.g. `useHealthCheck`, `healthCheck`).

### `scripts` (`@workspace/scripts`)

Utility scripts package. Each script is a `.ts` file in `src/` with a corresponding npm script in `package.json`. Run scripts via `pnpm --filter @workspace/scripts run <script>`. Scripts can import any workspace package (e.g., `@workspace/db`) by adding it as a dependency in `scripts/package.json`.
