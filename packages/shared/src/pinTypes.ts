// The fixed list of pin types. Adding a type later = add one entry here
// (and nothing else: the database stores the key as plain text and the
// server validates against this list).

export const PIN_TYPES = [
  { key: 'stand', label: 'Stand', icon: '🪜', color: '#f97316' },
  { key: 'blind', label: 'Ground blind', icon: '⛺', color: '#a16207' },
  { key: 'duck_blind', label: 'Duck blind', icon: '🦆', color: '#16a34a' },
  { key: 'feeder', label: 'Feeder', icon: '🌽', color: '#eab308' },
  { key: 'trail_camera', label: 'Trail camera', icon: '📷', color: '#64748b' },
  { key: 'scrape', label: 'Scrape', icon: '🟫', color: '#92400e' },
  { key: 'rub', label: 'Rub', icon: '🌳', color: '#65a30d' },
  { key: 'bedding', label: 'Bedding area', icon: '🛏️', color: '#b45309' },
  { key: 'water', label: 'Pond / water', icon: '💧', color: '#0ea5e9' },
  { key: 'flooded_field', label: 'Flooded field', icon: '🌾', color: '#06b6d4' },
  { key: 'roost', label: 'Roost', icon: '🌙', color: '#7c3aed' },
  { key: 'gate', label: 'Gate', icon: '🚧', color: '#dc2626' },
  { key: 'parking', label: 'Parking', icon: '🅿️', color: '#2563eb' },
  { key: 'other', label: 'Other', icon: '📍', color: '#e11d48' },
] as const;

export type PinTypeKey = (typeof PIN_TYPES)[number]['key'];
export type PinTypeInfo = (typeof PIN_TYPES)[number];

export const PIN_TYPE_KEYS = PIN_TYPES.map((t) => t.key) as [PinTypeKey, ...PinTypeKey[]];

export function pinTypeInfo(key: string): PinTypeInfo {
  return PIN_TYPES.find((t) => t.key === key) ?? PIN_TYPES[PIN_TYPES.length - 1];
}

/** Pin types that use the "good wind directions" field (the duck predictor reads it). */
export const WIND_AWARE_PIN_TYPES: readonly PinTypeKey[] = ['duck_blind', 'stand', 'blind'];
