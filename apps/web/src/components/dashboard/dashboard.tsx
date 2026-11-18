"use client";

import "react-grid-layout/css/styles.css";
import * as Popover from "@radix-ui/react-popover";
import {
  BREAKPOINT_COLS,
  BREAKPOINT_WIDTHS,
  BREAKPOINTS,
  type Breakpoint,
  type Dashboard,
  type LayoutItem,
  type WidgetInstance,
  type WidgetType,
} from "@trading/shared";
import {
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  LayoutGrid,
  Minus,
  Plus,
  RotateCcw,
  Settings2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Responsive, useContainerWidth } from "react-grid-layout";
import { cn } from "@/lib/cn";
import { useDashboard, useResetDashboard, useSaveDashboard } from "@/lib/dashboard";
import { WidgetMessage } from "./bits";
import { defaultDashboard, settingsFields, WIDGETS, widgetSettings } from "./registry";

const ROW_HEIGHT = 36;
const MARGIN: [number, number] = [12, 12];

const strip = (items: readonly LayoutItem[]): LayoutItem[] =>
  items.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));

const sorted = (items: LayoutItem[]) => [...items].sort((a, b) => a.y - b.y || a.x - b.x);

export function DashboardGrid() {
  const saved = useDashboard();
  const save = useSaveDashboard();
  const reset = useResetDashboard();
  const [board, setBoard] = useState<Dashboard | null>(null);
  const [editing, setEditing] = useState(false);
  const [bp, setBp] = useState<Breakpoint>("lg");
  const [status, setStatus] = useState<string>("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { width, containerRef, mounted } = useContainerWidth();

  useEffect(() => {
    if (board === null && saved.isSuccess) setBoard(saved.data ?? defaultDashboard());
    if (board === null && saved.isError) setBoard(defaultDashboard());
  }, [board, saved.isSuccess, saved.isError, saved.data]);

  /** Update the board and save it shortly after the last change. */
  const commit = useCallback(
    (next: Dashboard) => {
      setBoard(next);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        save.mutate(next, {
          onSuccess: () => setStatus("Saved"),
          onError: () => setStatus("Couldn't save your layout"),
        });
      }, 700);
    },
    [save],
  );
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // Layout per breakpoint with size limits from each widget's definition.
  const layouts = useMemo(() => {
    if (!board) return {};
    const out: Partial<Record<Breakpoint, LayoutItem[]>> = {};
    for (const b of BREAKPOINTS) {
      const items = board.layouts[b];
      if (!items) continue;
      const cols = BREAKPOINT_COLS[b];
      out[b] = items
        .filter((it) => board.widgets.some((w) => w.id === it.i))
        .map((it) => {
          const type = board.widgets.find((w) => w.id === it.i)?.type as WidgetType;
          const d = WIDGETS[type];
          return {
            ...it,
            w: Math.min(it.w, cols),
            minW: Math.min(d.minSize.w, cols),
            minH: d.minSize.h,
          };
        });
    }
    return out;
  }, [board]);

  if (!board) return <WidgetMessage loading>Loading your dashboard…</WidgetMessage>;

  const setSettings = (id: string, settings: Record<string, unknown>) =>
    commit({
      ...board,
      widgets: board.widgets.map((w) => (w.id === id ? { ...w, settings } : w)),
    });

  const addWidget = (type: WidgetType) => {
    const id = `w-${type}-${Math.random().toString(36).slice(2, 8)}`;
    const d = WIDGETS[type];
    const next: Dashboard = {
      widgets: [...board.widgets, { id, type, settings: {} }],
      layouts: Object.fromEntries(
        BREAKPOINTS.map((b) => {
          const items = board.layouts[b];
          const bottom = Math.max(0, ...(items ?? []).map((it) => it.y + it.h));
          const cols = BREAKPOINT_COLS[b];
          return [
            b,
            [
              ...(items ?? []),
              { i: id, x: 0, y: bottom, w: Math.min(d.defaultSize.w, cols), h: d.defaultSize.h },
            ],
          ];
        }),
      ),
    };
    commit(next);
    setStatus(`${d.title} added at the bottom`);
  };

  const removeWidget = (id: string) =>
    commit({
      widgets: board.widgets.filter((w) => w.id !== id),
      layouts: Object.fromEntries(
        Object.entries(board.layouts).map(([b, items]) => [b, items.filter((it) => it.i !== id)]),
      ),
    });

  /** Keyboard alternative to dragging: swap places with the previous/next widget. */
  const move = (id: string, dir: -1 | 1) => {
    const items = board.layouts[bp] ?? layouts[bp] ?? [];
    const order = sorted(strip(items));
    const i = order.findIndex((it) => it.i === id);
    const j = i + dir;
    const a = order[i];
    const b = order[j];
    if (!a || !b) return;
    const swapped = order.map((it) =>
      it.i === a.i ? { ...it, x: b.x, y: b.y } : it.i === b.i ? { ...it, x: a.x, y: a.y } : it,
    );
    commit({ ...board, layouts: { ...board.layouts, [bp]: swapped } });
    setStatus(`Moved ${dir < 0 ? "up" : "down"}`);
  };

  const resize = (id: string, dw: number, dh: number) => {
    const items = board.layouts[bp] ?? [];
    const type = board.widgets.find((w) => w.id === id)?.type as WidgetType;
    const d = WIDGETS[type];
    const cols = BREAKPOINT_COLS[bp];
    commit({
      ...board,
      layouts: {
        ...board.layouts,
        [bp]: items.map((it) =>
          it.i === id
            ? {
                ...it,
                w: Math.max(Math.min(d.minSize.w, cols), Math.min(cols, it.w + dw)),
                h: Math.max(d.minSize.h, Math.min(40, it.h + dh)),
              }
            : it,
        ),
      },
    });
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            <AddWidgetMenu onAdd={addWidget} present={board.widgets.map((w) => w.type)} />
            <button
              type="button"
              onClick={() =>
                reset.mutate(undefined, {
                  onSuccess: () => {
                    setBoard(defaultDashboard());
                    setStatus("Reset to the default layout");
                  },
                })
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm text-muted hover:text-text"
            >
              <RotateCcw className="size-4" aria-hidden /> Reset
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-fg"
            >
              <Check className="size-4" aria-hidden /> Done
            </button>
            <span className="text-xs text-muted">
              Drag a widget by its title bar, resize from the corner, or use the arrow buttons.
            </span>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm text-muted hover:text-text"
          >
            <LayoutGrid className="size-4" aria-hidden /> Customize
          </button>
        )}
        <span role="status" className="ml-auto text-xs text-muted">
          {save.isPending ? "Saving…" : status}
        </span>
      </div>

      <div ref={containerRef}>
        {mounted && (
          <Responsive
            width={width}
            layouts={layouts}
            breakpoints={BREAKPOINT_WIDTHS}
            cols={BREAKPOINT_COLS}
            rowHeight={ROW_HEIGHT}
            margin={MARGIN}
            dragConfig={{ enabled: editing, handle: ".widget-drag" }}
            resizeConfig={{ enabled: editing, handles: ["se"] }}
            onBreakpointChange={(b) => setBp(b as Breakpoint)}
            onLayoutChange={(_current, all) => {
              if (!editing) return;
              const next = Object.fromEntries(
                Object.entries(all).map(([b, items]) => [b, strip(items as LayoutItem[])]),
              );
              if (JSON.stringify(next) !== JSON.stringify(board.layouts)) {
                commit({ ...board, layouts: next });
              }
            }}
          >
            {board.widgets.map((w) => (
              <div key={w.id}>
                <WidgetFrame
                  widget={w}
                  editing={editing}
                  onSettings={(s) => setSettings(w.id, s)}
                  onRemove={() => removeWidget(w.id)}
                  onMove={(dir) => move(w.id, dir)}
                  onResize={(dw, dh) => resize(w.id, dw, dh)}
                />
              </div>
            ))}
          </Responsive>
        )}
      </div>
      {board.widgets.length === 0 && (
        <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted">
          Your dashboard is empty. Choose <strong>Customize</strong> to add widgets.
        </p>
      )}
    </div>
  );
}

function WidgetFrame({
  widget,
  editing,
  onSettings,
  onRemove,
  onMove,
  onResize,
}: {
  widget: WidgetInstance;
  editing: boolean;
  onSettings: (s: Record<string, unknown>) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
  onResize: (dw: number, dh: number) => void;
}) {
  const d = WIDGETS[widget.type];
  const settings = widgetSettings(widget);
  const { Component } = d;
  const icon =
    "grid size-6 place-items-center rounded text-muted hover:bg-surface-2 hover:text-text";
  return (
    <section
      aria-label={d.title}
      className={cn(
        "flex h-full flex-col overflow-hidden rounded-xl border bg-surface",
        editing && "ring-1 ring-accent/30",
      )}
    >
      <header
        className={cn(
          "flex h-9 shrink-0 items-center gap-1 border-b pr-1.5 pl-3",
          editing && "widget-drag cursor-move bg-surface-2/60",
        )}
      >
        {editing && <GripVertical className="-ml-1 size-4 text-muted" aria-hidden />}
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{d.title}</h2>
        {editing && (
          <>
            <button
              type="button"
              className={icon}
              onClick={() => onMove(-1)}
              aria-label={`Move ${d.title} up`}
            >
              <ArrowUp className="size-3.5" />
            </button>
            <button
              type="button"
              className={icon}
              onClick={() => onMove(1)}
              aria-label={`Move ${d.title} down`}
            >
              <ArrowDown className="size-3.5" />
            </button>
          </>
        )}
        <SettingsPopover
          title={d.title}
          widget={widget}
          settings={settings}
          onSettings={onSettings}
          onResize={onResize}
          editing={editing}
        />
        {editing && (
          <button
            type="button"
            className={cn(icon, "hover:text-down")}
            onClick={onRemove}
            aria-label={`Remove ${d.title}`}
          >
            <X className="size-3.5" />
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">
        <Component settings={settings} onSettings={(s) => onSettings({ ...settings, ...s })} />
      </div>
    </section>
  );
}

function SettingsPopover({
  title,
  widget,
  settings,
  onSettings,
  onResize,
  editing,
}: {
  title: string;
  widget: WidgetInstance;
  settings: Record<string, unknown>;
  onSettings: (s: Record<string, unknown>) => void;
  onResize: (dw: number, dh: number) => void;
  editing: boolean;
}) {
  const fields = settingsFields(WIDGETS[widget.type].schema);
  const base = useId();
  if (fields.length === 0 && !editing) return null;
  const input =
    "h-8 w-full rounded-lg border bg-surface-2 px-2 text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="grid size-6 place-items-center rounded text-muted hover:bg-surface-2 hover:text-text"
          aria-label={`${title} settings`}
        >
          <Settings2 className="size-3.5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 w-64 space-y-3 rounded-xl border bg-surface p-3 shadow-xl"
        >
          <p className="text-sm font-semibold">{title}</p>
          {fields.map((f) => {
            const id = `${base}-${f.key}`;
            const value = settings[f.key];
            return (
              <div key={f.key}>
                {f.kind === "boolean" ? (
                  <label htmlFor={id} className="flex items-center gap-2 text-sm">
                    <input
                      id={id}
                      type="checkbox"
                      checked={Boolean(value)}
                      onChange={(e) => onSettings({ ...settings, [f.key]: e.target.checked })}
                    />
                    {f.label}
                  </label>
                ) : (
                  <>
                    <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted">
                      {f.label}
                    </label>
                    {f.kind === "enum" ? (
                      <select
                        id={id}
                        value={String(value)}
                        onChange={(e) => onSettings({ ...settings, [f.key]: e.target.value })}
                        className={input}
                      >
                        {f.options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    ) : f.kind === "symbols" ? (
                      <SymbolsInput
                        id={id}
                        value={(value as string[]) ?? []}
                        onChange={(v) => onSettings({ ...settings, [f.key]: v })}
                        className={input}
                      />
                    ) : (
                      <input
                        id={id}
                        type={f.kind === "number" ? "number" : "text"}
                        defaultValue={String(value ?? "")}
                        onBlur={(e) =>
                          onSettings({
                            ...settings,
                            [f.key]: f.kind === "number" ? Number(e.target.value) : e.target.value,
                          })
                        }
                        className={input}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
          {editing && (
            <div className="flex items-center gap-3 border-t pt-3 text-xs">
              <span className="text-muted">Size</span>
              <SizeButtons label="Width" onChange={(n) => onResize(n, 0)} />
              <SizeButtons label="Height" onChange={(n) => onResize(0, n)} />
            </div>
          )}
          <Popover.Arrow className="fill-(--surface)" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SizeButtons({ label, onChange }: { label: string; onChange: (n: number) => void }) {
  const btn = "grid size-6 place-items-center rounded border text-muted hover:text-text";
  return (
    <span className="flex items-center gap-1">
      <button
        type="button"
        className={btn}
        onClick={() => onChange(-1)}
        aria-label={`Less ${label.toLowerCase()}`}
      >
        <Minus className="size-3" />
      </button>
      <span>{label}</span>
      <button
        type="button"
        className={btn}
        onClick={() => onChange(1)}
        aria-label={`More ${label.toLowerCase()}`}
      >
        <Plus className="size-3" />
      </button>
    </span>
  );
}

function SymbolsInput({
  id,
  value,
  onChange,
  className,
}: {
  id: string;
  value: string[];
  onChange: (v: string[]) => void;
  className: string;
}) {
  const [text, setText] = useState(value.join(", "));
  const apply = () =>
    onChange(
      [
        ...new Set(
          text
            .split(/[\s,]+/)
            .map((s) => s.trim().toUpperCase())
            .filter((s) => /^[A-Z][A-Z0-9.]{0,9}$/.test(s)),
        ),
      ].slice(0, 24),
    );
  return (
    <input
      id={id}
      value={text}
      onChange={(e) => setText(e.target.value.toUpperCase())}
      onBlur={apply}
      onKeyDown={(e) => e.key === "Enter" && apply()}
      className={cn(className, "font-mono uppercase")}
    />
  );
}

function AddWidgetMenu({
  onAdd,
  present,
}: {
  onAdd: (t: WidgetType) => void;
  present: WidgetType[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium"
        >
          <Plus className="size-4" aria-hidden /> Add widget
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          className="z-50 max-h-[70vh] w-80 overflow-y-auto rounded-xl border bg-surface p-1 shadow-xl"
        >
          {(Object.keys(WIDGETS) as WidgetType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                onAdd(t);
                setOpen(false);
              }}
              className="block w-full rounded-lg px-3 py-2 text-left hover:bg-surface-2"
            >
              <span className="text-sm font-medium">{WIDGETS[t].title}</span>
              {present.includes(t) && <span className="ml-2 text-xs text-muted">(on board)</span>}
              <span className="block text-xs text-muted">{WIDGETS[t].description}</span>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
