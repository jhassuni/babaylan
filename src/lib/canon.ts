import regionsData from '../data/canon/regions.json';
import placesData from '../data/canon/places.json';
import dungeonsData from '../data/canon/dungeons.json';
import pathsData from '../data/canon/paths.json';
import glossaryData from '../data/canon/glossary.json';
import novelsData from '../data/canon/novels.json';
import spiritsData from '../data/canon/spirits.json';
import eventsData from '../data/canon/events.json';
import itemsData from '../data/canon/items.json';
import peopleData from '../data/canon/people.json';

export type Region = (typeof regionsData)[number];
export type Place = (typeof placesData)[number];
export type Dungeon = (typeof dungeonsData)[number];
export type ClassPath = (typeof pathsData)[number];
export type GlossaryEntry = (typeof glossaryData)[number];
export type Spirit = (typeof spiritsData)[number];
export type WorldEvent = (typeof eventsData)[number];
export type RelicItem = (typeof itemsData)[number];
export type Person = (typeof peopleData)[number];

export const regions = regionsData;
export const places = placesData;
export const dungeons = dungeonsData;
export const paths = pathsData;
export const glossary = glossaryData;
export const novels = novelsData;
export const spirits = spiritsData;
export const events = eventsData;
export const items = itemsData;
export const people = peopleData;

export const regionById = new Map(regions.map((r) => [r.id, r]));
export const placeById = new Map(places.map((p) => [p.id, p]));
export const dungeonById = new Map(dungeons.map((d) => [d.id, d]));
export const pathById = new Map(paths.map((c) => [c.id, c]));
export const glossaryByTerm = new Map(
  glossary.map((g) => [g.term.toLowerCase(), g])
);

export function getRegion(id: string) {
  return regionById.get(id);
}

export function getPlace(id: string) {
  return placeById.get(id);
}

export function getDungeon(id: string) {
  return dungeonById.get(id);
}

export function getPath(id: string) {
  return pathById.get(id);
}

export function getPlacesInRegion(regionId: string) {
  return places.filter((p) => p.regionId === regionId);
}

export function getDungeonsInRegion(regionId: string) {
  return dungeons.filter((d) => d.regionId === regionId);
}

export interface NovelChapterRef {
  number?: number;
  title: string;
  regionId?: string;
  placeId?: string;
  summary?: string;
}

export function getChaptersForPlace(placeId: string): NovelChapterRef[] {
  const vol1 = novels.volumes[0] as { chapters?: NovelChapterRef[] } | undefined;
  return (vol1?.chapters ?? []).filter((ch) => ch.placeId === placeId);
}

export function getChaptersForRegion(regionId: string): NovelChapterRef[] {
  const vol1 = novels.volumes[0] as { chapters?: NovelChapterRef[] } | undefined;
  return (vol1?.chapters ?? []).filter((ch) => ch.regionId === regionId);
}

export function validateTaleRefs(tale: {
  id: string;
  regions: string[];
  places: string[];
  dungeons: string[];
  classes: string[];
}) {
  for (const id of tale.regions) {
    if (!regionById.has(id)) {
      throw new Error(`Canon Graph error in "${tale.id}": unknown region "${id}"`);
    }
  }
  for (const id of tale.places) {
    if (!placeById.has(id)) {
      throw new Error(`Canon Graph error in "${tale.id}": unknown place "${id}"`);
    }
  }
  for (const id of tale.dungeons) {
    if (!dungeonById.has(id)) {
      throw new Error(`Canon Graph error in "${tale.id}": unknown dungeon "${id}"`);
    }
  }
  for (const id of tale.classes) {
    if (!pathById.has(id)) {
      throw new Error(`Canon Graph error in "${tale.id}": unknown class "${id}"`);
    }
  }
}
