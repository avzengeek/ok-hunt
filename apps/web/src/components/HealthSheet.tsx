// Menu > Server health (admins): are backups running, is there disk space,
// are forecasts updating? The same checks alert admins' phones hourly.
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Disk, Health } from '@ok-hunt/shared';
import { api } from '../api';
import { ago } from './forecastText';
import { Sheet } from './Sheet';

const gb = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
const diskText = (d: Disk | null) =>
  d ? `${gb(d.free_bytes)} free of ${gb(d.total_bytes)} (${Math.round((100 * d.free_bytes) / d.total_bytes)}%)` : 'Unknown';

export function HealthSheet({ onClose }: { onClose: () => void }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      setHealth(await api.adminHealth());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => void load(), []);

  const b = health?.backup;
  return (
    <Sheet title="Server health" onClose={onClose}>
      <div className="forecast-meta">
        <p className="hint">{health ? `Checked ${ago(health.checked_at)}.` : error ? 'Needs a connection to the server.' : 'Checking…'}</p>
        <button type="button" className="btn small" onClick={load} disabled={loading}>
          <RefreshCw size={18} aria-hidden /> Check again
        </button>
      </div>
      {error && <p className="hint warn">{error}</p>}

      {health && (
        <>
          {health.problems.length ? (
            <ul className="health-problems">
              {health.problems.map((p) => <li key={p.kind}>{p.text}</li>)}
            </ul>
          ) : (
            <p className="health-ok">Everything looks fine.</p>
          )}

          <h4>Backups</h4>
          <dl className="meta">
            <dt>Last backup</dt>
            <dd>{b?.last ? `${ago(b.last.started_at)}, ${b.last.ok && b.last.verified ? 'restore test passed' : 'FAILED'}` : 'None yet'}</dd>
            {b?.last?.message && (<><dt>Details</dt><dd>{b.last.message}</dd></>)}
            {b?.last?.db_bytes != null && (<><dt>Database backup</dt><dd>{gb(b.last.db_bytes)}</dd></>)}
            {b?.last_ok_at && b.last_ok_at !== b.last?.started_at && (<><dt>Last good one</dt><dd>{ago(b.last_ok_at)}</dd></>)}
            <dt>Backup disk</dt><dd>{diskText(b?.disk ?? null)}</dd>
          </dl>

          <h4>Server</h4>
          <dl className="meta">
            <dt>Disk</dt><dd>{diskText(health.data_disk)}</dd>
            <dt>Database</dt><dd>{gb(health.database_bytes)}</dd>
            <dt>Running since</dt><dd>{new Date(health.started_at).toLocaleString()}</dd>
            <dt>Saved</dt>
            <dd>
              {health.counts.pins} pins, {health.counts.hunt_logs} hunt logs, {health.counts.photos} photos,{' '}
              {health.counts.tracks} tracks, {health.counts.users} hunters
            </dd>
          </dl>

          <h4>Forecasts</h4>
          <dl className="meta">
            {health.forecasts.length ? health.forecasts.map((f) => (
              <div key={f.property} style={{ display: 'contents' }}>
                <dt>{f.property}</dt><dd>{f.updated_at ? `Updated ${ago(f.updated_at)}` : 'Never'}</dd>
              </div>
            )) : <dd>No property has a boundary yet.</dd>}
          </dl>
          <p className="hint fine-print">Admins with phone alerts on get a notification when something here needs attention, at most once a day per problem.</p>
        </>
      )}
    </Sheet>
  );
}
