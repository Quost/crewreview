/** An avatar with initials (or one letter), colored by tone. */
export function Avatar({ label, size = 30, tone = "accent" }: { label: string; size?: number; tone?: "ok" | "warn" | "bad" | "accent" | "live" }) {
  const initials = label
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <span
      className={`avatar-simple ${tone}`}
      aria-label={label}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    >
      {initials}
    </span>
  );
}
