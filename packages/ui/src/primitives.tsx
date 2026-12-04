import type { ButtonHTMLAttributes, ReactNode, InputHTMLAttributes } from "react";

export function Button({ variant, size, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" | "approve"; size?: "sm" }) {
  return <button type="button" className={className ? `n-btn ${className}` : "n-btn"} data-variant={variant} data-size={size} {...rest} />;
}

export function Panel({ title, hint, actions, children, className, id }: { title?: ReactNode; hint?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; id?: string }) {
  return (
    <section className={`n-panel ${className ?? ""}`} id={id} aria-label={typeof title === "string" ? title : undefined}>
      {(title || actions) && (
        <header>
          <div>
            {title && <h2>{title}</h2>}
            {hint && <p>{hint}</p>}
          </div>
          {actions && <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="n-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input className="n-input" {...props} />;
}

export type Tone = "ok" | "arc" | "wait" | "bad" | "off";
export function Badge({ tone = "off", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className="n-badge" data-tone={tone} title={title}>
      {children}
    </span>
  );
}

export function Skeleton({ width = "100%", height = 14, style }: { width?: number | string; height?: number | string; style?: React.CSSProperties }) {
  return <div className="n-skeleton" aria-hidden style={{ width, height, ...style }} />;
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="n-empty" role="status">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className="n-switch">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Meter({ value, label }: { value: number | null; label: string }) {
  const v = value === null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div className="n-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value ?? undefined} data-level={v > 90 ? "critical" : v > 75 ? "high" : "ok"}>
      <i style={{ width: `${v}%` }} />
    </div>
  );
}

/** The NULL mark: the empty-set glyph, drawn rather than typed so it is identical everywhere. */
export function NullMark({ size = 22, title = "NULL" }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={title}>
      <circle cx="12" cy="12" r="7.2" fill="none" stroke="currentColor" strokeWidth="2.2" />
      <line x1="5" y1="20.5" x2="19" y2="3.5" stroke="var(--arc)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}
