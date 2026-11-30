export function characterImageKey(characterId: string) {
  return JSON.stringify(["character", characterId]);
}

type OutfitImage = { name?: string; usesBaseReference?: boolean };

export function outfitImageKeys(char: { _id: string; outfits?: readonly OutfitImage[] }) {
  const names = new Map<string, number>();
  return (char.outfits ?? []).map(outfit => {
    const name = (outfit.name ?? "").trim().normalize("NFC").toLowerCase();
    const occurrence = (names.get(name) ?? 0) + 1;
    names.set(name, occurrence);
    return outfit.usesBaseReference ? characterImageKey(char._id) : JSON.stringify(["outfit", char._id, name, occurrence]);
  });
}

export function locationImageKey(locationId: string) {
  return JSON.stringify(["location", locationId]);
}

export function propImageKey(propId: string) {
  return JSON.stringify(["prop", propId]);
}

type NamedImageEntity = { _id: unknown; name: string };
type CharacterImageEntity = { _id: unknown; outfits?: readonly OutfitImage[]; singleImageReference?: boolean };

export function characterReferenceKeys(char: CharacterImageEntity) {
  const id = String(char._id);
  if (char.singleImageReference) return [characterImageKey(id)];
  const keys = outfitImageKeys({ _id: id, outfits: char.outfits });
  return keys.length ? keys : [characterImageKey(id)];
}

export function previousCharacterReferenceKeys(char: CharacterImageEntity) {
  const id = String(char._id);
  return char.singleImageReference
    ? outfitImageKeys({ _id: id, outfits: char.outfits }).filter(key => key !== characterImageKey(id))
    : [];
}

export function imageReferenceChoices(
  characters: readonly (NamedImageEntity & CharacterImageEntity)[],
  locations: readonly NamedImageEntity[], props: readonly (NamedImageEntity & { referenceOnly?: boolean })[],
) {
  return [
    ...characters.flatMap(char => {
      return characterReferenceKeys(char).map((resourceKey, i) => ({
        role: "character" as const, resourceKey,
        name: !char.singleImageReference && !char.outfits?.[i]?.usesBaseReference && char.outfits?.[i]?.name
          ? `${char.name} · ${char.outfits[i].name}` : char.name,
      }));
    }),
    ...locations.map(loc => ({ role: "location" as const, name: loc.name, resourceKey: locationImageKey(String(loc._id)) })),
    ...props.map(prop => ({ role: prop.referenceOnly ? "extra" as const : "prop" as const, name: prop.name, resourceKey: propImageKey(String(prop._id)) })),
  ];
}
