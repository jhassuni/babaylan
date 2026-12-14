# Babaylan Tales (`babaylantales.com`) — Design Reference

Synced with the Notion **Web Portal** design bible and **Babaylan — The Core Concept (Consciousness & Union)**.

## Core Concept
- **Babaylan** is the core concept of the game, novels, and web portal: a consciousness level akin to the Chinese Tao — the convergence of good and bad, uniting Body (**Blood**) and **Spirit** into oneness and citizenship in *Langit*.
- **Nusantara** is the five-region fictional archipelago inside the portal.

## Dual-State Visual System (`data-sight`)
- **Mortal Sight (`mortal`, default):** Bark-cloth parchment (`#F6F0E4`), iron-gall ink (`#1B2426`), lagoon turquoise (`#0F6B75`), sunlit brass gold (`#B5721D`), jade canopy (`#1E7358`).
- **Babaylan Sight (`babaylan`, Veil Lifted):** Deep ocean indigo (`#08131B`), moon-pearl ivory (`#F0EBE0`), bioluminescent sea-teal (`#35C2B6`), balete amber (`#E6A245`), coral ember (`#DD735B`).
- **Typography:** `Fraunces` (display), `Newsreader` (story prose), `Plus Jakarta Sans` (UI & Atlas labels).

## Single-Source-of-Truth Canon Graph
- All places, hubs, mountains, six Pukaw drums, and dungeons (`D1–D11`, `S5–S7`, `Lingkaran Bakunawa`) share the exact `1600 × 1050` coordinates from the Notion *Nusantara Atlas*.
- Every MDX story in `src/content/tales/` is validated at build time via `validateTaleRefs()` in `src/lib/canon.ts`.
