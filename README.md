# Babaylan Tales (`babaylantales.com`)

The official web portal, interactive **Atlas of Nusantara**, **Quest Chronicles**, and **Six-Volume Novel Hub** for ***Babaylan: Blood & Spirit***.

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
