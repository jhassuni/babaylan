import peopleSeed from '../src/data/canon/people.json';
import placesSeed from '../src/data/canon/places.json';
import dungeonsSeed from '../src/data/canon/dungeons.json';
import spiritsSeed from '../src/data/canon/spirits.json';
import eventsSeed from '../src/data/canon/events.json';
import itemsSeed from '../src/data/canon/items.json';
import glossarySeed from '../src/data/canon/glossary.json';

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run(): Promise<{ success: boolean; meta: Record<string, unknown> }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]>;
}

const TALES_SEED = [
  {
    id: 'tale:song-on-the-cracked-flute',
    slug: 'song-on-the-cracked-flute',
    regionId: 'region:segara-raya',
    title: 'The Song on the Cracked Flute',
    subtitle: 'A Kampung Air Chronicle',
    eraLabel: 'Age of the Waking Drums',
    novelTie: 'The Flute That Should Not Be Played',
    cover: '/images/tale-cracked-flute.jpg',
    categorySlug: 'chronicle',
    tags: ['segara-raya', 'music', 'nakhoda'],
    linkedEntries: [
      { id: 'item:cracked-sea-flute', type: 'item', title: "Awang's Cracked Sea-Flute", href: '/library#entry=item%3Acracked-sea-flute' },
      { id: 'place:kampung-air', type: 'place', title: 'Kampung Air', href: '/library#entry=place%3Akampung-air' },
      { id: 'dungeon:d10-coral-cathedral', type: 'dungeon', title: 'The Coral Cathedral', href: '/library#entry=dungeon%3Ad10-coral-cathedral' },
    ],
    excerpt:
      "Decades after Captain Awang's perahu was hauled onto the dry racks of Kampung Air, a tide-walker finds a bamboo sea-flute split down the grain—and learns why some flaws should never be mended.",
    bodyMd: `The old boatwrights of **Kampung Air** still keep the *Layag* hauled high above the spring tide, her cedar ribs bleached silver by thirty monsoons. Nobody strips her planking for repairs, and nobody scrubs the salt-ring off her prow. In Segara Raya, a vessel that answered the Reef Court belongs half to the timber and half to the ledger.

Every sailor knows the *pantang larang* of open water: *never whistle at sea, and never blow a reed after dusk without first naming the tide.* The wind has ears, and the fog beneath *Istana Karang* has a longer memory than any harbourmaster.

Yet on the third evening of the dry monsoon, wedged behind a coiled anchor-rope beside the Debt House pier, a young traveller found a length of dark highland bamboo bound with three turns of smoked rattan.

A hairline crack ran from the fourth finger-hole to the bevel.

"Don't bring that to a smith," muttered the lantern-keeper without looking up from his wick. "A Pemahat can splint it tight with resin and bone in half an hour. You'll get a clean note out of it, sure enough. Calm Water. Call the Wind. Safe enough for merchant barges."

He lifted his lantern so its amber pool spilled across the wet planks toward the distant coral arch shimmering in silver mist.

"Captain Awang never mended it," the old man said quietly. "Not once in all his crossings. When your breath slips on the third beat, that split wood sours into the first bar of *The Wrong Melody*. The reef-fog rolls in from the Coral Cathedral, and things that do not appear on any mortal chart swim up to listen."

The traveller turned the bamboo over in their palms. Beneath the rattan lashing, faint salt-crystals caught the lantern glow—tiny specks like crushed *mutiara*.

To mend the flute was to stay safe inside the charted lanes. To leave the crack open was to accept that harm and wonder travel on the same breath—that the sea does not separate its gifts from its perils.

Out beyond the stilt houses, the tide shifted against the pilings in a slow, steady pulse—low, mid, high—the rhythm of the *Pukaw* and the sea-swell beating as one.`,
  },
  {
    id: 'tale:first-drum-of-sinag',
    slug: 'first-drum-of-sinag',
    regionId: 'region:maharlika',
    title: 'The First Drum of Sinag',
    subtitle: 'Keeper of the Beringin Canopy',
    eraLabel: 'Age of the Waking Drums',
    novelTie: 'Kampung Sinag & The First Pukaw',
    cover: '/images/hero-surface.jpg',
    categorySlug: 'chronicle',
    tags: ['maharlika', 'pukaw', 'eclipse'],
    linkedEntries: [
      { id: 'place:kampung-sinag', type: 'place', title: 'Kampung Sinag', href: '/library#entry=place%3Akampung-sinag' },
      { id: 'dungeon:d1-ugat', type: 'dungeon', title: 'Ugat — The First Root', href: '/library#entry=dungeon%3Ad1-ugat' },
      { id: 'person:drumkeeper-sula', type: 'person', title: 'Drumkeeper Sula', href: '/library#entry=person%3Adrumkeeper-sula' },
    ],
    excerpt:
      'In Kampung Sinag, the beringin roots grow thicker than ship-masts and the kapre ferryman keeps strict hours—until the night the seventh moon dims and the drum tower begins to tremble.',
    bodyMd: `When the trade-wind drops flat over **Kampung Sinag**, the village does not grow quiet. It holds its breath.

Above the drying sails and the forge-smoke of Pandai Laya's hearth rises the great *beringin*—older than the timber docks, older than the stone steps climbing toward Ilaya's rice terraces. Its aerial roots braid down through the village square like dark pillars, vanishing beneath the damp earth toward the hollow corridors of the *Ilalim*.

Drumkeeper Sula stood with both palms flat against the skin of the First Drum. Beside the fire pit below, a small dusk-coated *sigbin* raised its head, ears pivoting not toward the harbour, but straight down at the soil.

"It's early," Sula murmured.

From the shadow of the lower boughs came a slow puff of sweet clove smoke and the dry creak of a heavy branch shifting. Berong—harbourmaster, ferryman, and *kapre* landlord of the lower canopy—leaned his elbow on a root thick as a bull's waist.

"Nothing in *Nusantara* is early, girl," Berong grumbled. "People just stop keeping the calendar. Look at the water."

Out past the headland beacon, the reflection of the lone moon had begun to blur at its southern edge, as if ink were bleeding into lagoon glass. Somewhere miles inland, cupped inside Maharlika's palm at Lake Ranaw, the water was stirring over a sunken stone island.

Most villagers saw only a coming squall and hurried to lash their nets. That was mortal sight—good for saving hemp and salt-fish, useless for understanding why the sky held only one moon left of seven.

Sula closed her eyes, let go of the fear of the storm, and listened beneath the wind. Under the surf, under the roots, a deeper pulse answered—neither wholly cruel nor wholly kind, vast as the ocean trench where *Bakunawa* turned in its sleep.

She lifted the wooden mallet. When the First Drum spoke, the sound did not fight the night; it met it. And far up the eastern mist of Ilaya, a second drum answered.`,
  },
  {
    id: 'tale:no-green-on-pantai-hitam',
    slug: 'no-green-on-pantai-hitam',
    regionId: 'region:nusa-kawa',
    title: 'No Green on Pantai Hitam',
    subtitle: 'A Nusa Kawa Ledger Entry',
    eraLabel: 'Age of the First Voyages',
    novelTie: 'Pantai Hitam & The Keris and the Queen',
    cover: '/images/realm-codex.jpg',
    categorySlug: 'ledger',
    tags: ['nusa-kawa', 'sea-taboo', 'keris'],
    linkedEntries: [
      { id: 'item:caldera-keris', type: 'item', title: 'Folded Caldera Keris', href: '/library#entry=item%3Acaldera-keris' },
      { id: 'event:labuhan-tide', type: 'event', title: 'The Labuhan Spring Tide', href: '/library#entry=event%3Alabuhan-tide' },
      { id: 'dungeon:d9-first-forge', type: 'dungeon', title: 'The First Forge', href: '/library#entry=dungeon%3Ad9-first-forge' },
    ],
    excerpt:
      'Before your prow touches the black sand of Kampung Wedi, stow every thread of jade and leaf-cloth below deck—for the Southern Sea Queen remembers every courtesy and every careless boast.',
    bodyMd: `*From the harbour ledger of Kampung Wedi, copied on smoked bark-cloth for captains rounding the western cape of Nusa Kawa:*

1. **Before the outer surf breaks:** Check your crew's sashes, beadwork, and sail-patches. Stow every cloth of sea-green, moss, or young leaf inside a sealed chest until you leave the southern coast. Green belongs to the sovereign beyond the Queen's Door; to wear it on her wrack line is to dress for a summons you did not request.
2. **Walk the tide line at dawn:** Do not pocket what the spring tide lays upon the black volcanic sand. What the sea returns to **Pantai Hitam** carries a name. Bring tokens to the village elder, not to the pawnbroker.
3. **If you climb the Forge Road:** Between the sea-cave and the village stands the lone workshop of Empu Galih, last apprentice of the old crater bench. Do not ask him to mend a cursed *keris* for coin. A blade folded in Gunung Perahu's fire remembers every oath sworn over its steel—and the mountain always takes its accounting before the iron cools.

Those who arrive at Nusa Kawa expecting a battle soon learn the harder truth of *Babaylan*: the deepest courts of the archipelago cannot be conquered by steel. They are met as equals—with clean hands, steady breath, and a bargain you are willing to keep.`,
  },
];

const INITIAL_LINKS: Record<string, Array<{ id: string; type: string; title: string; href: string }>> = {
  'item:cracked-sea-flute': [
    { id: 'tale:song-on-the-cracked-flute', type: 'tale', title: 'Tale: The Song on the Cracked Flute', href: '/tales/read?slug=song-on-the-cracked-flute' },
    { id: 'dungeon:d10-coral-cathedral', type: 'dungeon', title: 'Found in: The Coral Cathedral', href: '/library#entry=dungeon%3Ad10-coral-cathedral' },
    { id: 'person:captain-awang', type: 'person', title: 'Bearer: Captain Awang', href: '/library#entry=person%3Acaptain-awang' },
  ],
  'item:caldera-keris': [
    { id: 'tale:no-green-on-pantai-hitam', type: 'tale', title: 'Tale: No Green on Pantai Hitam', href: '/tales/read?slug=no-green-on-pantai-hitam' },
    { id: 'dungeon:d9-first-forge', type: 'dungeon', title: 'Forged near: The First Forge', href: '/library#entry=dungeon%3Ad9-first-forge' },
  ],
  'item:sinag-kulintang': [
    { id: 'tale:first-drum-of-sinag', type: 'tale', title: 'Tale: The First Drum of Sinag', href: '/tales/read?slug=first-drum-of-sinag' },
    { id: 'event:last-moon', type: 'event', title: 'Rite: The Pukaw — Eclipse of the Seventh Moon', href: '/library#entry=event%3Alast-moon' },
  ],
  'place:kampung-sinag': [
    { id: 'tale:first-drum-of-sinag', type: 'tale', title: 'Tale: The First Drum of Sinag', href: '/tales/read?slug=first-drum-of-sinag' },
    { id: 'dungeon:d1-ugat', type: 'dungeon', title: 'Beneath Roots: Ugat — The First Root', href: '/library#entry=dungeon%3Ad1-ugat' },
  ],
};

function regionSlugFromName(region: string): string {
  const lower = region.toLowerCase();
  if (lower.includes('maharlika')) return 'region:maharlika';
  if (lower.includes('suwarna')) return 'region:suwarna-wipa';
  if (lower.includes('nusa')) return 'region:nusa-kawa';
  if (lower.includes('segara')) return 'region:segara-raya';
  if (lower.includes('maluku')) return 'region:maluku';
  if (lower.includes('sea')) return 'region:sea-road';
  return 'region:maharlika';
}

export async function seedInitialCms(db: D1Database): Promise<void> {
  const check = await db
    .prepare(`SELECT value FROM site_settings WHERE key = 'cms_seeded_v2' LIMIT 1`)
    .first<{ value: string }>();
  if (check?.value !== '1') {
    const stmts: D1PreparedStatement[] = [];

  // 1. Default Editable Page Headers
  const pageDefaults: Array<[string, string]> = [
    ['library_title', 'The World of Nusantara'],
    [
      'library_subtitle',
      'Every figure, harbour, sanctuary, spirit, coastal omen, and named relic across the archipelago. Items discovered inside sanctuaries or chronicles are cross-linked directly to their stories.',
    ],
    ['tales_title', 'Tales & Chronicles of Nusantara'],
    [
      'tales_subtitle',
      'Short fiction, harbour ledgers, and oral histories gathered across the five seas. Every tale shares the same living coastline and thresholds of the Ilalim.',
    ],
    ['novels_title', 'The Novels'],
    [
      'novels_subtitle',
      'Full chapters serialize first on external reading platforms and arrive here later as companion volumes and chapters.',
    ],
  ];
  for (const [k, v] of pageDefaults) {
    stmts.push(
      db.prepare(`INSERT OR IGNORE INTO site_settings (key, value) VALUES (?, ?)`).bind(k, v)
    );
  }

  // 2. Default Categories & Starter Tags
  const defaultTaxonomies: Array<[string, string, string, string, string, string, number]> = [
    ['tax_cat_people', 'category', 'library', 'people', 'People', 'Notable figures, captains, smiths, and elders', 10],
    ['tax_cat_places', 'category', 'library', 'places', 'Places', 'Harbours, peaks, and coastal settlements', 20],
    ['tax_cat_dungeons', 'category', 'library', 'dungeons', 'Sanctuaries', 'Deep Ilalim thresholds and hidden sanctuaries', 30],
    ['tax_cat_monsters', 'category', 'library', 'monsters', 'Spirits & Beasts', 'Guardians, veiled folk, and deep-sea entities', 40],
    ['tax_cat_events', 'category', 'library', 'events', 'Events', 'Eclipses, tides, and seasonal omens', 50],
    ['tax_cat_items', 'category', 'library', 'items', 'Relics & Items', 'Heirlooms, instruments, charts, and charms', 60],
    ['tax_cat_chronicle', 'category', 'tales', 'chronicle', 'Chronicle', 'Standalone stories and quest tales', 10],
    ['tax_cat_ledger', 'category', 'tales', 'ledger', 'Harbour Ledger', 'Recorded port rules, warnings, and lore', 20],
    ['tax_cat_folklore', 'category', 'tales', 'folklore', 'Folklore', 'Oral myths and regional parables', 30],
    ['tax_cat_main_series', 'category', 'novels', 'main-series', 'Main Series', 'Primary numbered volumes', 10],
    ['tax_cat_side_novel', 'category', 'novels', 'side-novel', 'Side Novel', 'Spin-off and companion books', 20],
    ['tax_tag_nakhoda', 'tag', 'all', 'nakhoda', 'Nakhoda', 'Seafarer lore', 10],
    ['tax_tag_ilalim', 'tag', 'all', 'ilalim', 'Ilalim', 'Subsurface spirit world', 20],
    ['tax_tag_heirloom', 'tag', 'all', 'heirloom', 'Heirloom', 'Named crafted items and relics', 30],
    ['tax_tag_pukaw', 'tag', 'all', 'pukaw', 'Pukaw', 'Seventh moon eclipse lore', 40],
    ['tax_tag_music', 'tag', 'all', 'music', 'Sacred Sound', 'Flutes, drums, and kulintang', 50],
    ['tax_tag_maharlika', 'tag', 'all', 'maharlika', 'Maharlika', 'Eastern ring islands', 60],
    ['tax_tag_segara', 'tag', 'all', 'segara-raya', 'Segara Raya', 'Southern reef and stilt-sea', 70],
    ['tax_tag_nusa', 'tag', 'all', 'nusa-kawa', 'Nusa Kawa', 'Southern volcanic arc', 80],
  ];
  for (const [id, kind, scope, slug, name, desc, sort] of defaultTaxonomies) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO taxonomies (id, kind, scope, slug, name, description, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(id, kind, scope, slug, name, desc, sort)
    );
  }

  // 3. Seed People
  for (const pe of peopleSeed) {
    const pathSlug = (pe.pathName || '').split(' ')[0].toLowerCase();
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO people
           (id, slug, region_id, name, epithet, path_slug, era_label, veil_only, summary, lore_note, category_slug, tags, linked_entries, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'people', ?, ?, 'published')`
        )
        .bind(
          pe.id,
          pe.slug,
          pe.regionId,
          pe.name,
          pe.epithet || '',
          pathSlug,
          pe.era || '',
          pe.veilOnly ? 1 : 0,
          pe.summary,
          pe.loreNote || '',
          JSON.stringify(pathSlug ? [pathSlug] : []),
          JSON.stringify(INITIAL_LINKS[pe.id] || [])
        )
    );
  }

  // 4. Seed Places
  for (const pl of placesSeed) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO places
           (id, slug, region_id, name, kind, veil_only, map_x, map_y, summary, first_age, second_age, folklore_note, category_slug, tags, linked_entries, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'places', ?, ?, 'published')`
        )
        .bind(
          pl.id,
          pl.slug,
          pl.regionId,
          pl.name,
          pl.kind,
          pl.veilOnly ? 1 : 0,
          pl.x,
          pl.y,
          pl.summary,
          pl.novelEra || '',
          pl.gameEra || '',
          pl.folkloreNote || '',
          JSON.stringify(pl.veilOnly ? ['ilalim'] : []),
          JSON.stringify(INITIAL_LINKS[pl.id] || [])
        )
    );
  }

  // 5. Seed Dungeons (Sanctuaries)
  for (const d of dungeonsSeed) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO dungeons
           (id, slug, region_id, name, kind, ilalim_layer, veil_only, map_x, map_y, summary, first_age, second_age, category_slug, tags, linked_entries, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'dungeons', ?, ?, 'published')`
        )
        .bind(
          d.id,
          d.slug,
          d.regionId,
          d.name,
          d.kind || 'main',
          d.ilalimLayer || 'Ugat',
          d.veilOnly ? 1 : 0,
          d.x,
          d.y,
          d.summary,
          d.novelEra || '',
          d.gameEra || '',
          JSON.stringify(['ilalim']),
          JSON.stringify(INITIAL_LINKS[d.id] || [])
        )
    );
  }

  // 6. Seed Monsters / Spirits
  for (const sp of spiritsSeed) {
    const slug = sp.id.replace(/^spirit:/, '');
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO monsters
           (id, slug, region_id, name, pronunciation, epithet, kind, veil_only, mortal_rumor, spirit_etiquette, heritage_credit, category_slug, tags, linked_entries, status)
           VALUES (?, ?, ?, ?, ?, ?, 'spirit', 1, ?, ?, ?, 'monsters', ?, ?, 'published')`
        )
        .bind(
          sp.id,
          slug,
          regionSlugFromName(sp.region),
          sp.name,
          sp.pronunciation || '',
          sp.epithet || '',
          sp.mortalRumor,
          sp.spiritEtiquette || '',
          sp.heritage || '',
          JSON.stringify(['ilalim']),
          JSON.stringify([])
        )
    );
  }

  // 7. Seed Events
  for (const ev of eventsSeed) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO events
           (id, slug, region_id, name, kind, season, veil_only, summary, lore_note, category_slug, tags, linked_entries, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'events', ?, ?, 'published')`
        )
        .bind(
          ev.id,
          ev.slug,
          ev.regionId,
          ev.name,
          ev.kind,
          ev.season || '',
          ev.veilOnly ? 1 : 0,
          ev.summary,
          ev.loreNote || '',
          JSON.stringify(ev.id.includes('last-moon') ? ['pukaw'] : []),
          JSON.stringify([])
        )
    );
  }

  // 8. Seed Items
  for (const it of itemsSeed) {
    const pathSlug = (it.pathName || '').split(' ')[0].toLowerCase();
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO items
           (id, slug, region_id, name, kind, path_slug, veil_only, summary, lore_note, category_slug, tags, linked_entries, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'items', ?, ?, 'published')`
        )
        .bind(
          it.id,
          it.slug,
          it.regionId,
          it.name,
          it.kind,
          pathSlug,
          it.veilOnly ? 1 : 0,
          it.summary,
          it.loreNote || '',
          JSON.stringify(['heirloom']),
          JSON.stringify(INITIAL_LINKS[it.id] || [])
        )
    );
  }

  // 9. Seed Tales / Chronicles
  for (const t of TALES_SEED) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO quests
           (id, slug, region_id, title, subtitle, era_label, novel_tie, excerpt, body_md, cover_r2_key, category_slug, tags, linked_entries, status, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', datetime('now'))`
        )
        .bind(
          t.id,
          t.slug,
          t.regionId,
          t.title,
          t.subtitle,
          t.eraLabel,
          t.novelTie,
          t.excerpt,
          t.bodyMd,
          t.cover,
          t.categorySlug,
          JSON.stringify(t.tags),
          JSON.stringify(t.linkedEntries)
        )
    );
  }

  // 10. Seed Book 1 Novel (Non-revealing clean description)
  stmts.push(
    db
      .prepare(
        `INSERT OR IGNORE INTO novels
         (id, slug, volume_number, series_label, title, subtitle, description, status_badge, cover_r2_key, primary_platform_name, primary_platform_url, secondary_platform_name, secondary_platform_url, release_note, category_slug, tags, status, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 1)`
      )
      .bind(
        'novel:vol-1',
        'the-map-that-should-not-exist',
        1,
        'Babaylan: Blood & Spirit',
        'The Map That Should Not Exist',
        'Book I',
        'A young sea captain sets sail across an uncharted archipelago with a weathered bark-cloth chart and a debt that refuses to stay buried beneath the tide.',
        'Serializing',
        '/images/vol1-cover.jpg',
        'Royal Road',
        'https://www.royalroad.com/',
        '',
        '',
        'Chapters serialize externally first and are archived here afterward.',
        'main-series',
        JSON.stringify(['nakhoda'])
      )
  );

  // Mark seed complete
  stmts.push(
    db.prepare(`INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('cms_seeded_v2', '1', datetime('now'))`)
  );

    // Batch in chunks of 40 statements for D1 reliability
    for (let i = 0; i < stmts.length; i += 40) {
      await db.batch(stmts.slice(i, i + 40));
    }
  }

  const glossCheck = await db
    .prepare(`SELECT value FROM site_settings WHERE key = 'cms_seeded_glossary_v1' LIMIT 1`)
    .first<{ value: string }>();
  if (glossCheck?.value !== '1') {
    const gStmts: D1PreparedStatement[] = [];
    gStmts.push(
      db.prepare(
        `INSERT OR IGNORE INTO taxonomies (id, kind, scope, slug, name, description, sort_order)
         VALUES ('tax_cat_glossary', 'category', 'library', 'glossary', 'Glossary', 'Archipelago terms, pronunciations, and cultural meanings', 70)`
      )
    );
    for (const g of glossarySeed) {
      const slug = g.term
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      gStmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO world_entries
             (id, slug, category_slug, region_id, name, subtitle, veil_only, summary, lore_note, tags, linked_entries, status)
             VALUES (?, ?, 'glossary', NULL, ?, ?, 0, ?, ?, ?, '[]', 'published')`
          )
          .bind(
            `glossary:${slug}`,
            slug,
            g.term,
            `${g.category} · /${g.pronunciation}/`,
            g.gloss,
            g.note,
            JSON.stringify(['Glossary', g.category])
          )
      );
    }
    gStmts.push(
      db.prepare(
        `INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('cms_seeded_glossary_v1', '1', datetime('now'))`
      )
    );
    for (let i = 0; i < gStmts.length; i += 40) {
      await db.batch(gStmts.slice(i, i + 40));
    }
  }
}
