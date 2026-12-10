// The photo log of a trail camera pin.
//
// Workflow it's built for: pull the SD card, put it in the phone (or an SD
// reader), pick all the new pictures at once. Each picture is dated from the
// time the CAMERA stamped inside it (see readExifDate), not when it was
// copied, so the log shows when the deer actually walked by.
//
// Then flip through them full-screen and tag what's in each (buck, doe,
// hogs...). Tags make the filter chips at the top work: "show me every buck
// on this camera".
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ImagePlus, Trash2, X } from 'lucide-react';
import { TRAIL_CAM_TAGS, type Photo, type TrailCamTag } from '@ok-hunt/shared';
import * as store from '../offline/store';
import { useDataVersion } from '../offline/hooks';
import { dayLabel, localDate } from '../dates';
import { Chips } from './Choice';

interface Props {
  propertyId: string;
  pinId: string;
  onError: (msg: string) => void;
}

const tagLabel = (key: string) => TRAIL_CAM_TAGS.find((t) => t.key === key)?.label ?? key;
const when = (p: Photo) => p.taken_at ?? p.created_at;
const timeText = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Filter: everything, one tag, or pictures nobody has tagged yet. */
type Filter = 'all' | 'untagged' | TrailCamTag;

export function TrailCamLog({ propertyId, pinId, onError }: Props) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [srcs, setSrcs] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<Filter>('all');
  /** Files picked but not added yet: we first ask how to tag them. */
  const [picked, setPicked] = useState<File[] | null>(null);
  const [batchTags, setBatchTags] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** Index (in `shown`) of the photo open full-screen. */
  const [viewing, setViewing] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const version = useDataVersion();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const list = (await store.listPhotos({ pin_id: pinId })).filter((p) => p.has_file);
      // Newest first: after a card pull you want to see the latest night.
      list.sort((a, b) => when(b).localeCompare(when(a)));
      const entries = await Promise.all(list.map(async (p) => [p.id, await store.photoSrc(p.id)] as const));
      if (cancelled) return entries.forEach(([, u]) => u.startsWith('blob:') && URL.revokeObjectURL(u));
      setPhotos(list);
      setSrcs((old) => {
        Object.values(old).forEach((u) => u.startsWith('blob:') && URL.revokeObjectURL(u));
        return Object.fromEntries(entries);
      });
    })();
    return () => void (cancelled = true);
  }, [pinId, version]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { untagged: 0 };
    for (const p of photos) {
      if (!p.tags?.length) c.untagged++;
      for (const t of p.tags ?? []) c[t] = (c[t] ?? 0) + 1;
    }
    return c;
  }, [photos]);

  const shown = useMemo(
    () =>
      photos.filter((p) =>
        filter === 'all' ? true : filter === 'untagged' ? !p.tags?.length : p.tags?.includes(filter),
      ),
    [photos, filter],
  );

  // Group by the day the camera took them.
  const days = useMemo(() => {
    const groups: { date: string; items: { photo: Photo; index: number }[] }[] = [];
    shown.forEach((photo, index) => {
      const date = localDate(new Date(when(photo)));
      if (groups.at(-1)?.date !== date) groups.push({ date, items: [] });
      groups.at(-1)!.items.push({ photo, index });
    });
    return groups;
  }, [shown]);

  async function addAll(files: File[], tags: TrailCamTag[]) {
    setPicked(null);
    setProgress({ done: 0, total: files.length });
    let failed = 0;
    // One at a time: shrinking a 12-megapixel picture takes the phone a
    // moment, and doing 40 at once would run it out of memory.
    for (const [i, file] of files.entries()) {
      try {
        await store.addPhoto(file, { property_id: propertyId, pin_id: pinId }, tags);
      } catch {
        failed++;
      }
      setProgress({ done: i + 1, total: files.length });
    }
    setProgress(null);
    if (failed) onError(`${failed} of ${files.length} pictures could not be added (not an image?).`);
  }

  async function setTags(photo: Photo, tags: string[]) {
    try {
      await store.updatePhoto(photo.id, { tags: tags as TrailCamTag[] });
    } catch (err) {
      onError(`Could not save tags: ${(err as Error).message}`);
    }
  }

  async function remove(photo: Photo) {
    if (!confirm('Delete this picture?')) return;
    try {
      await store.deletePhoto(photo.id);
      setViewing(null);
    } catch (err) {
      onError(`Delete failed: ${(err as Error).message}`);
    }
  }

  const filterOptions = [
    { key: 'all', label: `All ${photos.length}` },
    ...TRAIL_CAM_TAGS.filter((t) => counts[t.key]).map((t) => ({ key: t.key, label: `${t.label} ${counts[t.key]}` })),
    ...(counts.untagged && counts.untagged < photos.length ? [{ key: 'untagged', label: `Untagged ${counts.untagged}` }] : []),
  ];

  const open = viewing === null ? null : shown[viewing];

  return (
    <div className="trailcam">
      <button type="button" className="btn" onClick={() => input.current?.click()} disabled={!!progress}>
        <ImagePlus size={20} aria-hidden /> Add camera pictures
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) {
            setBatchTags([]);
            setPicked(files);
          }
        }}
      />

      {picked && (
        <div className="batch-panel" role="group" aria-label="New pictures">
          <p>
            <b>{picked.length} picture{picked.length === 1 ? '' : 's'}</b> to add. Tag them all now (optional), or tag each one later.
          </p>
          <Chips label="Tag all as" options={TRAIL_CAM_TAGS} value={batchTags} onChange={setBatchTags} />
          <div className="actions">
            <button type="button" className="btn primary" onClick={() => addAll(picked, batchTags as TrailCamTag[])}>
              Add {picked.length}
            </button>
            <button type="button" className="btn" onClick={() => setPicked(null)}>Cancel</button>
          </div>
        </div>
      )}

      {progress && (
        <div className="batch-progress" role="status">
          Adding {progress.done} of {progress.total}…
          <div className="progress" aria-hidden><div style={{ width: `${(progress.done / progress.total) * 100}%` }} /></div>
        </div>
      )}

      {photos.length > 0 && filterOptions.length > 1 && (
        <div className="chips filter-chips" role="radiogroup" aria-label="Show">
          {filterOptions.map((o) => (
            <button key={o.key} type="button" role="radio" aria-checked={filter === o.key} className={filter === o.key ? 'on' : ''}
              onClick={() => setFilter(o.key as Filter)}>
              {o.label}
            </button>
          ))}
        </div>
      )}

      {!photos.length && !progress && (
        <p className="hint">No pictures yet. Pull the SD card and add the new pictures; each is dated by the camera.</p>
      )}

      {days.map((day) => (
        <section key={day.date} className="cam-day">
          <h4>{dayLabel(day.date)} <small>{day.items.length}</small></h4>
          <div className="cam-grid">
            {day.items.map(({ photo, index }) => (
              <button key={photo.id} type="button" className="cam-thumb" onClick={() => setViewing(index)}
                aria-label={`Picture at ${timeText(when(photo))}${photo.tags?.length ? `: ${photo.tags.map(tagLabel).join(', ')}` : ''}`}>
                {srcs[photo.id] && <img src={srcs[photo.id]} alt="" loading="lazy" />}
                <span className="cam-time">{timeText(when(photo))}</span>
                {!!photo.tags?.length && <span className="cam-tags">{photo.tags.map(tagLabel).join(', ')}</span>}
              </button>
            ))}
          </div>
        </section>
      ))}

      {open && viewing !== null && (
        <Viewer
          photo={open}
          src={srcs[open.id]}
          position={`${viewing + 1} of ${shown.length}`}
          onPrev={viewing > 0 ? () => setViewing(viewing - 1) : undefined}
          onNext={viewing < shown.length - 1 ? () => setViewing(viewing + 1) : undefined}
          onTags={(tags) => setTags(open, tags)}
          onDelete={() => remove(open)}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}

/** Full-screen picture with tag buttons; swipe or use the arrows to flip through. */
function Viewer({ photo, src, position, onPrev, onNext, onTags, onDelete, onClose }: {
  photo: Photo; src?: string; position: string;
  onPrev?: () => void; onNext?: () => void;
  onTags: (tags: string[]) => void; onDelete: () => void; onClose: () => void;
}) {
  const touchX = useRef<number | null>(null);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') onPrev?.();
      if (e.key === 'ArrowRight') onNext?.();
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onPrev, onNext, onClose]);

  return (
    <div
      className="viewer"
      role="dialog"
      aria-label="Trail camera picture"
      onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touchX.current === null) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        touchX.current = null;
        if (dx > 60) onPrev?.();
        if (dx < -60) onNext?.();
      }}
    >
      {src && <img src={src} alt="" />}
      <div className="viewer-tags">
        <Chips label="What's in it" options={TRAIL_CAM_TAGS} value={photo.tags ?? []} onChange={onTags} />
      </div>
      <div className="viewer-bar">
        <button type="button" className="icon-btn" aria-label="Previous picture" onClick={onPrev} disabled={!onPrev}><ChevronLeft size={24} aria-hidden /></button>
        <span className="viewer-meta">
          {new Date(when(photo)).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
          <br />
          <small>{position}</small>
        </span>
        <button type="button" className="icon-btn" aria-label="Next picture" onClick={onNext} disabled={!onNext}><ChevronRight size={24} aria-hidden /></button>
        <button type="button" className="icon-btn" aria-label="Delete picture" onClick={onDelete}><Trash2 size={22} aria-hidden /></button>
        <button type="button" className="icon-btn" aria-label="Close picture" onClick={onClose}><X size={22} aria-hidden /></button>
      </div>
    </div>
  );
}
