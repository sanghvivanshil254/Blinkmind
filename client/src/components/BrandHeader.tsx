export function BrandHeader({ showSubtitle = false }: { showSubtitle?: boolean }) {
  return (
    <header className="brand">
      <h1>Blinkmind</h1>
      {showSubtitle && <p className="subtitle">Live Quiz</p>}
      <p className="tagline">Think fast. Climb faster.</p>
    </header>
  );
}
