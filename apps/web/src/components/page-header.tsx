import type { ReactNode } from "react";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

/** Placeholder for pages built in later phases: lists what's coming so the shell is navigable. */
export function ComingSoon({ phase, items }: { phase: string; items: string[] }) {
  return (
    <section className="rounded-xl border border-dashed bg-surface p-(--pad)">
      <p className="text-xs font-semibold tracking-wide text-accent uppercase">{phase}</p>
      <ul className="mt-3 grid gap-2 text-sm text-muted sm:grid-cols-2">
        {items.map((item) => (
          <li key={item} className="flex gap-2">
            <span aria-hidden className="text-accent">
              •
            </span>
            {item}
          </li>
        ))}
      </ul>
    </section>
  );
}
