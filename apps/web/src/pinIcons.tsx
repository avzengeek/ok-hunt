// One line icon per pin type (Lucide icons, ISC license). Kept in the web app
// because icons are purely visual; the shared package only knows the keys.
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  Bed,
  Binoculars,
  Bird,
  Camera,
  Droplet,
  Fence,
  Footprints,
  MapPin,
  Moon,
  SquareParking,
  Tent,
  TreeDeciduous,
  Waves,
  Wheat,
  type LucideProps,
} from 'lucide-react';
import type { PinTypeKey } from '@ok-hunt/shared';

export const PIN_ICONS: Record<PinTypeKey, ComponentType<LucideProps>> = {
  stand: Binoculars,
  blind: Tent,
  duck_blind: Bird,
  feeder: Wheat,
  trail_camera: Camera,
  scrape: Footprints,
  rub: TreeDeciduous,
  bedding: Bed,
  water: Droplet,
  flooded_field: Waves,
  roost: Moon,
  gate: Fence,
  parking: SquareParking,
  other: MapPin,
};

export function PinIcon({ type, ...props }: { type: string } & LucideProps) {
  const Icon = PIN_ICONS[type as PinTypeKey] ?? MapPin;
  return <Icon aria-hidden {...props} />;
}

// Map markers are plain DOM elements (MapLibre owns them, not React), so we
// turn each icon into an SVG string once and reuse it.
const svgCache = new Map<string, string>();
export function pinIconSvg(type: string): string {
  let svg = svgCache.get(type);
  if (!svg) {
    svg = renderToStaticMarkup(<PinIcon type={type} size={20} strokeWidth={2} />);
    svgCache.set(type, svg);
  }
  return svg;
}
