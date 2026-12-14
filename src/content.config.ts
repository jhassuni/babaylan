import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const tales = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/tales' }),
  schema: z.object({
    title: z.string(),
    subtitle: z.string(),
    kind: z.enum(['quest-tale', 'side-story', 'ballad', 'ledger-entry']),
    era: z.enum(['era:novel-vol1', 'era:game', 'era:mythic']),
    eraLabel: z.string(),
    spoilerTier: z.enum(['spoiler-free', 'after-vol-1', 'game-era']),
    questRef: z.string().optional(),
    regions: z.array(z.string()),
    places: z.array(z.string()),
    dungeons: z.array(z.string()).default([]),
    classes: z.array(z.string()).default([]),
    novelBeat: z.string().optional(),
    readingMinutes: z.number(),
    cover: z.string().optional(),
    excerpt: z.string(),
    publishedAt: z.string(),
    featured: z.boolean().default(false),
    premiumPreview: z.boolean().default(false),
  }),
});

export const collections = { tales };
