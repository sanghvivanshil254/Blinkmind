import { LeaderboardEntry } from "@blinkmind/shared";

export function formatPoints(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
}

function rankLabel(rank: number): string {
  if (rank === 1) return "#1 🥇";
  if (rank === 2) return "#2 🥈";
  if (rank === 3) return "#3 🥉";
  return `#${rank}`;
}

export function LeaderboardCard({
  entries,
  title = "Top 10 Leaderboard",
  highlightPlayerId,
  ownRank,
  ownScore,
  ownNickname,
}: {
  entries: LeaderboardEntry[];
  title?: string;
  highlightPlayerId?: string;
  ownRank?: number | null;
  ownScore?: number;
  ownNickname?: string;
}) {
  const inTopList =
    Boolean(highlightPlayerId) &&
    entries.some((entry) => entry.playerId === highlightPlayerId);
  const showPinnedOwn =
    Boolean(highlightPlayerId) && !inTopList && ownRank != null;

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>{title}</h3>
      {entries.length === 0 && !showPinnedOwn ? (
        <p className="muted">No scores yet.</p>
      ) : (
        <div>
          {entries.map((entry) => {
            const isYou = Boolean(
              highlightPlayerId && entry.playerId === highlightPlayerId
            );
            return (
              <div
                key={entry.playerId}
                className={`leaderboard-row ${isYou ? "leaderboard-row-you" : ""}`}
              >
                <span className="leaderboard-name">
                  <span>{rankLabel(entry.rank)}</span>
                  <span>{entry.nickname}</span>
                  {isYou && <span className="badge badge-you">You</span>}
                </span>
                <span>{formatPoints(entry.score)} pts</span>
              </div>
            );
          })}
          {showPinnedOwn && (
            <div className="leaderboard-row leaderboard-row-you leaderboard-row-pinned">
              <span className="leaderboard-name">
                <span>#{ownRank}</span>
                <span>{ownNickname ?? "Player"}</span>
                <span className="badge badge-you">You</span>
              </span>
              <span>{formatPoints(ownScore ?? 0)} pts</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
