import { useEffect, useState } from "react";

export function useCountdown(
  startTime: number | null,
  deadline: number | null,
  clockOffsetMs: number
) {
  const [now, setNow] = useState(() => Date.now() + clockOffsetMs);

  useEffect(() => {
    if (!deadline) return;
    const tick = () => setNow(Date.now() + clockOffsetMs);
    tick();
    const id = window.setInterval(tick, 50);
    return () => window.clearInterval(id);
  }, [startTime, deadline, clockOffsetMs]);

  const waiting = startTime !== null && now < startTime;
  const remainingMs = deadline !== null ? Math.max(0, deadline - now) : 0;
  const startsInMs = startTime !== null ? Math.max(0, startTime - now) : 0;
  const totalMs =
    startTime !== null && deadline !== null
      ? Math.max(1, deadline - startTime)
      : 10_000;
  const progressPct = Math.min(100, Math.max(0, (remainingMs / totalMs) * 100));

  return {
    waiting,
    remainingMs,
    startsInMs,
    progressPct,
    secondsLeft: Math.ceil(remainingMs / 1000),
  };
}
