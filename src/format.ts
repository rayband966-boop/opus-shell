// Small helpers for showing token counts in a short form.
export function formatTokens(n: number): string {
  const value = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  if (value < 1000) return String(value);
  if (value < 1_000_000) return (value / 1000).toFixed(value < 10_000 ? 2 : 1).replace(/\.0+$/, '') + 'k';
  return (value / 1_000_000).toFixed(2).replace(/\.?0+$/, '') + 'M';
}
