import { useLocation, useNavigate } from "react-router-dom";

export function BackButton({
  fallbackTo = "/",
  label = "Back",
}: {
  fallbackTo?: string;
  label?: string;
}) {
  const navigate = useNavigate();
  const location = useLocation();

  function handleClick() {
    if (location.key !== "default" && window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(fallbackTo);
    }
  }

  return (
    <button type="button" className="btn-back" onClick={handleClick}>
      ← {label}
    </button>
  );
}
