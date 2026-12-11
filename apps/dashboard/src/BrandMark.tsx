/**
 * Brand lockup mark. Two sources are mounted so the correct icon follows `data-theme`
 * instead of `prefers-color-scheme`, which can disagree with a pinned `?ui=` theme.
 */
export function BrandMark({ size = 30, className = "" }: { size?: number; className?: string }) {
  return (
    <span className={`brand-mark${className ? ` ${className}` : ""}`} style={{ width: size, height: size }} aria-hidden="true">
      <img className="brand-mark-light" src="/brand/app-icon-light.svg" alt="" width={size} height={size} />
      <img className="brand-mark-dark" src="/brand/app-icon-dark.svg" alt="" width={size} height={size} />
    </span>
  );
}
