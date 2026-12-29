"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { type ReactNode } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { inputClass } from "./ui";

export type BoardColumn<T> = { id: string; title: string; total?: number; header?: ReactNode; footer?: ReactNode; accentClass?: string; items: T[] };

/**
 * Drag with mouse, touch or keyboard (focus the handle, Space, arrows, Space).
 * Every card also has a "Move to" control as a non-drag alternative.
 */
export function Board<T extends { id: string }>({
  columns,
  render,
  label,
  onMove,
  busy = false,
  cardClass,
}: {
  columns: BoardColumn<T>[];
  render: (item: T) => ReactNode;
  label: (item: T) => string;
  onMove: (item: T, columnId: string, index: number) => void;
  /** A move is being saved; further moves wait so none is sent with an old version. */
  busy?: boolean;
  cardClass?: (item: T) => string;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || busy) return;
    const from = columns.find((c) => c.items.some((i) => i.id === active.id));
    const to = columns.find((c) => c.id === over.id || c.items.some((i) => i.id === over.id));
    const item = from?.items.find((i) => i.id === active.id);
    if (!from || !to || !item) return;
    const overIndex = to.items.findIndex((i) => i.id === over.id);
    const index = overIndex < 0 ? to.items.filter((i) => i.id !== item.id).length : overIndex;
    if (from.id === to.id && from.items.indexOf(item) === index) return;
    onMove(item, to.id, index);
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragEnd={onDragEnd}>
      <div className="flex flex-col gap-3 md:flex-row md:overflow-x-auto md:pb-2">
        {columns.map((column) => (
          <Column key={column.id} column={column}>
            {column.items.map((item, index) => (
              <Card key={item.id} id={item.id} label={label(item)} className={cardClass?.(item)}>
                {render(item)}
                <NativeSelect
                  aria-label={`Move ${label(item)} to`}
                  className={`${inputClass} mt-2 text-xs`}
                  value=""
                  disabled={busy}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "up") onMove(item, column.id, index - 1);
                    else if (value === "down") onMove(item, column.id, index + 1);
                    else if (value) onMove(item, value, columns.find((c) => c.id === value)!.items.length);
                  }}
                >
                  <option value="">Move…</option>
                  {index > 0 ? <option value="up">Up</option> : null}
                  {index < column.items.length - 1 ? <option value="down">Down</option> : null}
                  {columns
                    .filter((c) => c.id !== column.id)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        To {c.title}
                      </option>
                    ))}
                </NativeSelect>
              </Card>
            ))}
          </Column>
        ))}
      </div>
    </DndContext>
  );
}

function Column<T extends { id: string }>({ column, children }: { column: BoardColumn<T>; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  return (
    <section
      ref={setNodeRef}
      aria-label={column.title}
      className={`flex w-full shrink-0 flex-col gap-2 rounded-lg border border-border p-2 md:w-72 ${column.accentClass ?? ""} ${isOver ? "bg-accent-soft" : "bg-muted/40"}`}
    >
      <div className="flex flex-col gap-2 px-1">
        {column.header ?? (
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{column.title}</h2>
            <span className="text-xs text-muted-foreground">{column.total ?? column.items.length}</span>
          </div>
        )}
      </div>
      <SortableContext items={column.items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <ul className="min-h-10 space-y-2">{children}</ul>
      </SortableContext>
      {column.footer ?? ((column.total ?? 0) > column.items.length ? (
        <p className="px-1 text-xs text-muted-foreground">Showing the first {column.items.length} by follow-up date.</p>
      ) : null)}
    </section>
  );
}

function Card({ id, label, children, className = "" }: { id: string; label: string; children: ReactNode; className?: string }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`rounded-md border border-border bg-card p-2.5 ${className} ${isDragging ? "relative z-10 shadow-lg" : ""}`}
    >
      <Button variant="unstyled" size="none"
        ref={setActivatorNodeRef}
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`Drag ${label}`}
        className="float-right ml-2 cursor-grab touch-none rounded px-1 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        ⠿
      </Button>
      {children}
    </li>
  );
}
