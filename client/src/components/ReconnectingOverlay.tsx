export function ReconnectingOverlay({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div className="overlay" role="status" aria-live="polite">
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Reconnecting…</h3>
        <p className="muted" style={{ marginBottom: 0 }}>
          Connection dropped. Syncing your game state as soon as you&apos;re back online.
        </p>
      </div>
    </div>
  );
}
