import { useRef, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

/** Virtualized list for long logs and histories: only visible rows are in the DOM. */
export function VirtualList<T>({ items, estimate = 56, height = 520, render, getKey }: { items: T[]; estimate?: number; height?: number | string; render: (item: T, i: number) => ReactNode; getKey: (item: T) => string }) {
  const parent = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: items.length, getScrollElement: () => parent.current, estimateSize: () => estimate, overscan: 8, getItemKey: (i) => getKey(items[i]!) });
  return (
    <div ref={parent} className="vlist" style={{ height, overflow: "auto" }}>
      <div style={{ height: v.getTotalSize(), position: "relative" }}>
        {v.getVirtualItems().map((row) => (
          <div key={row.key} data-index={row.index} ref={v.measureElement} style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${row.start}px)` }}>
            {render(items[row.index]!, row.index)}
          </div>
        ))}
      </div>
    </div>
  );
}
