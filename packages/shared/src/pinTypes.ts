// The fixed list of pin types. Adding a type later = add one entry here
// (plus its icon in apps/web/src/pinIcons.tsx). The database stores the key
// as plain text and the server validates against this list.

export const PIN_TYPES = [
  { key: 'stand', label: 'Stand' },
  { key: 'blind', label: 'Ground blind' },
  { key: 'duck_blind', label: 'Duck blind' },
  { key: 'feeder', label: 'Feeder' },
  { key: 'trail_camera', label: 'Trail camera' },
  { key: 'scrape', label: 'Scrape' },
  { key: 'rub', label: 'Rub' },
  { key: 'bedding', label: 'Bedding area' },
  { key: 'water', label: 'Pond / water' },
  { key: 'flooded_field', label: 'Flooded field' },
  { key: 'roost', label: 'Roost' },
  { key: 'gate', label: 'Gate' },
  { key: 'parking', label: 'Parking' },
  { key: 'other', label: 'Other' },
] as const;

export type PinTypeKey = (typeof PIN_TYPES)[number]['key'];
export type PinTypeInfo = (typeof PIN_TYPES)[number];

export const PIN_TYPE_KEYS = PIN_TYPES.map((t) => t.key) as [PinTypeKey, ...PinTypeKey[]];

export function pinTypeInfo(key: string): PinTypeInfo {
  return PIN_TYPES.find((t) => t.key === key) ?? PIN_TYPES[PIN_TYPES.length - 1];
}

/** Pin types that use the "good wind directions" field (the duck predictor reads it). */
export const WIND_AWARE_PIN_TYPES: readonly PinTypeKey[] = ['duck_blind', 'stand', 'blind'];
