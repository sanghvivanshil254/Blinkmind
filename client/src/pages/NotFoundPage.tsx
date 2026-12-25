import { Link } from "react-router-dom";
import { BackButton } from "../components/BackButton";
import { BrandHeader } from "../components/BrandHeader";

export function NotFoundPage() {
  return (
    <main className="page center">
      <div className="back-bar">
        <BackButton fallbackTo="/" />
      </div>
      <BrandHeader />
      <section className="card">
        <h2>Page not found</h2>
        <p className="muted">That route does not exist.</p>
        <Link className="btn" to="/" style={{ display: "inline-block", textDecoration: "none" }}>
          Back to home
        </Link>
      </section>
    </main>
  );
}
