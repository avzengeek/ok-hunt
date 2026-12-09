// A row of photo thumbnails with an "Add photo" button.
//
// Two ways to use it:
//  - with `owner`: the pin or hunt log already exists, so photos are saved
//    right away (to the phone, then uploaded by the sync).
//  - with `pending`: a brand-new hunt log that isn't saved yet. Photos are
//    held in memory and saved right after the log is.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Trash2, X } from 'lucide-react';
import type { Photo } from '@ok-hunt/shared';
import * as store from '../offline/store';
import { useDataVersion } from '../offline/hooks';

type Owner = { property_id: string; pin_id: string } | { property_id: string; hunt_log_id: string };

interface Props {
  owner?: Owner;
  pending?: File[];
  onPendingChange?: (files: File[]) => void;
  onError: (msg: string) => void;
}

export function Photos({ owner, pending, onPendingChange, onError }: Props) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [uploading, setUploading] = useState(0);
  const [viewing, setViewing] = useState<{ src: string; photo?: Photo; file?: File } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // Image addresses by photo id: the phone's copy (blob: URL) for photos not
  // uploaded yet, else the server's address.
  const [srcs, setSrcs] = useState<Record<string, string>>({});
  const ownerKey = owner ? JSON.stringify(owner) : '';
  const version = useDataVersion();

  useEffect(() => {
    if (!owner) return;
    const { property_id: _, ...which } = owner;
    let cancelled = false;
    void (async () => {
      const list = await store.listPhotos(which as { pin_id: string });
      const entries = await Promise.all(list.map(async (p) => [p.id, await store.photoSrc(p.id)] as const));
      if (cancelled) return entries.forEach(([, u]) => u.startsWith('blob:') && URL.revokeObjectURL(u));
      setPhotos(list);
      setSrcs((old) => {
        Object.values(old).forEach((u) => u.startsWith('blob:') && URL.revokeObjectURL(u));
        return Object.fromEntries(entries);
      });
    })();
    return () => void (cancelled = true);
  }, [ownerKey, version]);

  // Thumbnails for photos not uploaded yet.
  const pendingUrls = useMemo(() => (pending ?? []).map((f) => URL.createObjectURL(f)), [pending]);
  useEffect(() => () => pendingUrls.forEach((u) => URL.revokeObjectURL(u)), [pendingUrls]);

  async function add(files: FileList | null) {
    if (!files?.length) return;
    const list = [...files];
    if (!owner) return onPendingChange?.([...(pending ?? []), ...list]);
    setUploading((n) => n + list.length);
    for (const file of list) {
      try {
        await store.addPhoto(file, owner);
      } catch (err) {
        onError(`Could not add that photo: ${(err as Error).message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  async function remove() {
    if (!viewing) return;
    if (viewing.file) {
      onPendingChange?.((pending ?? []).filter((f) => f !== viewing.file));
    } else if (viewing.photo && confirm('Delete this photo?')) {
      try {
        await store.deletePhoto(viewing.photo.id);
      } catch (err) {
        return onError(`Delete failed: ${(err as Error).message}`);
      }
    } else return;
    setViewing(null);
  }

  return (
    <>
      <div className="photo-strip">
        {photos.filter((p) => p.has_file && srcs[p.id]).map((p) => (
          <button key={p.id} type="button" className="thumb" onClick={() => setViewing({ src: srcs[p.id], photo: p })}>
            <img src={srcs[p.id]} alt={p.caption || 'Photo'} loading="lazy" />
          </button>
        ))}
        {(pending ?? []).map((f, i) => (
          <button key={pendingUrls[i]} type="button" className="thumb" onClick={() => setViewing({ src: pendingUrls[i], file: f })}>
            <img src={pendingUrls[i]} alt="Photo to upload" />
          </button>
        ))}
        {Array.from({ length: uploading }, (_, i) => <div key={`u${i}`} className="thumb uploading" aria-label="Uploading" />)}
        <button type="button" className="thumb add" onClick={() => input.current?.click()}>
          <ImagePlus size={24} aria-hidden />
          <span>Add photo</span>
        </button>
        {/* No "capture" attribute: the phone then offers both camera and library. */}
        <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
      </div>

      {viewing && (
        <div className="viewer" role="dialog" aria-label="Photo">
          <img src={viewing.src} alt="" />
          <div className="viewer-bar">
            {viewing.photo && (
              <span className="viewer-meta">
                {viewing.photo.created_by_name ?? ''}
                {viewing.photo.taken_at ? `, ${new Date(viewing.photo.taken_at).toLocaleString()}` : ''}
              </span>
            )}
            <button type="button" className="icon-btn" aria-label="Delete photo" onClick={remove}><Trash2 size={22} aria-hidden /></button>
            <button type="button" className="icon-btn" aria-label="Close photo" onClick={() => setViewing(null)}><X size={22} aria-hidden /></button>
          </div>
        </div>
      )}
    </>
  );
}
