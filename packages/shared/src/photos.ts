// Photos attached to a pin or a hunt log.
import { z } from 'zod';
import { TRAIL_CAM_TAG_KEYS } from './fieldwork';

export const PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Upload cap. The app shrinks photos to ~0.5 MB before sending, so this is slack. */
export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

export const photoInputSchema = z
  .object({
    updated_at: z.iso.datetime({ offset: true }),
    property_id: z.uuid(),
    pin_id: z.uuid().nullable().default(null),
    hunt_log_id: z.uuid().nullable().default(null),
    caption: z.string().max(500).default(''),
    taken_at: z.iso.datetime({ offset: true }).nullable().default(null),
    width: z.number().int().min(1).max(20000).nullable().default(null),
    height: z.number().int().min(1).max(20000).nullable().default(null),
    // What's in a trail camera picture (see TRAIL_CAM_TAGS). Empty for others.
    tags: z.array(z.enum(TRAIL_CAM_TAG_KEYS)).max(TRAIL_CAM_TAG_KEYS.length).default([]),
  })
  .refine((p) => (p.pin_id === null) !== (p.hunt_log_id === null), {
    message: 'A photo belongs to exactly one pin or one hunt log.',
  });
export type PhotoInput = z.infer<typeof photoInputSchema>;

export interface Photo extends PhotoInput {
  id: string;
  /** False until the image bytes are uploaded. */
  has_file: boolean;
  mime_type: string | null;
  size_bytes: number | null;
  created_at: string;
  deleted_at: string | null;
  created_by: string | null;
  created_by_name: string | null;
  server_seq: string;
}
