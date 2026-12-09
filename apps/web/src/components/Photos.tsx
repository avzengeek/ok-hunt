// A row of photo thumbnails with an "Add photo" button.
//
// Two ways to use it:
//  - with `owner`: the pin or hunt log already exists, so photos upload
//    right away and the list comes from the server.
//  - with `pending`: a brand-new hunt log that isn't saved yet. Photos are
//    held on the phone and uploaded right after the log is saved.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Trash2, X } from 'lucide-react';
import type { Photo } from '@ok-hunt/shared';
import { api } from '../api';
import { uploadPhoto } from '../photoUpload';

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
  const ownerKey = owner ? JSON.stringify(owner) : '';

  useEffect(() => {
    if (!owner) return;
    const { property_id: _, ...which } = owner;
    api.listPhotos(which as { pin_id: string }).then(setPhotos, (err) => onError(`Could not load photos: ${err.message}`));
  }, [ownerKey]);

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
        const photo = await uploadPhoto(file, owner);
        setPhotos((p) => [...p, photo]);
      } catch (err) {
        onError(`Photo upload failed: ${(err as Error).message}`);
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
        await api.deletePhoto(viewing.photo.id);
        setPhotos((p) => p.filter((x) => x.id !== viewing.photo!.id));
      } catch (err) {
        return onError(`Delete failed: ${(err as Error).message}`);
      }
    } else return;
    setViewing(null);
  }

  return (
    <>
      <div className="photo-strip">
        {photos.filter((p) => p.has_file).map((p) => (
          <button key={p.id} type="button" className="thumb" onClick={() => setViewing({ src: api.photoUrl(p.id), photo: p })}>
            <img src={api.photoUrl(p.id)} alt={p.caption || 'Photo'} loading="lazy" />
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
