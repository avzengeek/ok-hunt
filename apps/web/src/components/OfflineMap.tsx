// The "Offline map" part of the property sheet: download this property's
// map tiles so the map works with no signal, or remove them.
import { useRef, useState } from 'react';
import type { Property } from '@ok-hunt/shared';
import { type OfflinePack, canDownload, downloadPack, estimateMb, getPacks, offlineTileUrls, removePack } from '../offline/tiles';

export function OfflineMap({ property, onToast }: { property: Property; onToast: (msg: string) => void }) {
  const [pack, setPack] = useState<OfflinePack | undefined>(() => getPacks()[property.id]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const abort = useRef<AbortController | null>(null);

  if (!property.boundary) return <p className="hint">Draw the boundary first, then you can download the map for offline use.</p>;
  if (!canDownload()) return <p className="hint">Offline maps need the app opened over https:// (see the README).</p>;

  const total = offlineTileUrls(property.boundary).length;

  async function download() {
    abort.current = new AbortController();
    setProgress({ done: 0, total });
    try {
      const { failed } = await downloadPack(property.id, property.boundary!, (done, t) => setProgress({ done, total: t }), abort.current.signal);
      setPack(getPacks()[property.id]);
      onToast(failed ? `Map saved, but ${failed} tiles failed. Tap Update to try those again.` : 'Map saved for offline use.');
    } catch (err) {
      if ((err as Error).name !== 'AbortError') onToast(`Download failed: ${(err as Error).message}`);
    } finally {
      setProgress(null);
    }
  }

  async function remove() {
    if (!confirm('Remove the offline map for this property?')) return;
    await removePack(property.id);
    setPack(undefined);
  }

  return (
    <div className="offline-map">
      <label className="field-label">Offline map</label>
      {progress ? (
        <>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <div style={{ width: `${(progress.done / progress.total) * 100}%` }} />
          </div>
          <p className="hint">Downloading {progress.done.toLocaleString()} of {progress.total.toLocaleString()} tiles. Keep the app open.</p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => abort.current?.abort()}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="hint">
            {pack
              ? `Saved on this phone ${new Date(pack.downloadedAt).toLocaleDateString()}, ${Math.max(1, Math.round(pack.bytes / 1048576))} MB. Satellite, topo and section lines work with no signal.`
              : `Save satellite, topo and section lines for the property and a mile around it: ${total.toLocaleString()} tiles, about ${estimateMb(total)} MB. Do this on Wi-Fi before the hunt.`}
          </p>
          <div className="actions">
            <button type="button" className="btn" onClick={download}>{pack ? 'Update' : 'Download for offline'}</button>
            {pack && <button type="button" className="btn" onClick={remove}>Remove</button>}
          </div>
        </>
      )}
    </div>
  );
}
