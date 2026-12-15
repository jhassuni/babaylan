# Babaylan Tales (`babaylantales.com`)

The home of the lore of ***Babaylan: Blood & Spirit***: the interactive **Atlas of Nusantara**, the **Library**, **Tales & Chronicles** and the **Novels**.

> *Six paths walk Nusantara—Warrior, King, Sorcerer, Smith, Hunter, Seafarer. None of them is born a Babaylan. **Babaylan** is what happens when the veil thins: when you hear the drum-beat beneath the typhoon, see the landlord inside the kapre, and realize the seventh moon still hangs only because someone is listening. It is not a class. It is the bridge between **Blood** and **Spirit**.*

## Architecture

- **Framework:** Astro (static-first HTML, MDX Content Collections, Sitemap)
- **Styling:** Vanilla CSS custom properties powering the dual-state **Mortal Sight (Blood) ↔ Babaylan Sight (Spirit)** theme ("Revelation, not relocation")
- **Canon Graph (`src/data/canon/`):** Single source of truth synced with the Notion *Nusantara Atlas* (`1600 × 1050` coordinate grid), `Novel–Game Quest Map`, and `Naming & Language Policy`
- **Hosting:** Built for zero-config static deployment on **Cloudflare Pages**

## Commands

```bash
npm install
npm run dev      # Start local development server
npm run build    # Validate Canon Graph & build static site to ./dist
npm run preview  # Preview the production build locally
```

## Deploying to Cloudflare Pages

1. Connect GitHub repository **`jhassuni/babaylan`** in Cloudflare Pages (**Create a project → Connect to Git**).
2. Build command: `npm run build` · Build output directory: `dist`.
3. Attach custom domain **`babaylantales.com`** via Cloudflare DNS.

## The backoffice (`/admin`)

The backoffice is where the Library, Tales and Novels are written, and where their categories are kept.

- **Signing in:** open `/admin` and sign in with the admin account. Only admins and editors can open the backoffice; readers who sign up on the site can only react and comment.
- **Who else can post:** only an admin can invite editors (Access tab → Invites). Under Access you can also set sign-ups to *open*, *invite only* or *closed*.
- **Library:** every shelf you see on `/library` is a Library category. Choose the shelf when you write an entry; the kind of entry (person, place, sanctuary, spirit, event, relic or lore entry) is picked for you from the shelf.
- **Tales and Novels:** each tale and each book has a category, chosen from the Tales or Novels categories.
- **Categories & Tags tab:** add, rename, reorder (smaller numbers show first), describe or remove any category or tag. Renaming a category's short name moves every entry with it. The seven built-in Library shelves keep their short name but can be renamed and reordered freely. A category that still holds entries can't be removed until those entries move to another category.
- **Page titles:** the titles and introductions of `/library`, `/tales` and `/novels` are edited on the Dashboard under "Page Titles & Intro Copy". When these are filled in, they replace the wording built into the pages.

No new database, table or secret is needed for this: the backoffice uses the existing D1 database (`DB`) and media bucket (`MEDIA`) set in `wrangler.jsonc`.
