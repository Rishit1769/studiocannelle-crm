"use client";

import { Input } from "@/components/ui/input";
import { useId } from "react";
import { SERVICE_CATALOG, type ServiceKey } from "@/lib/validation/clients/constants";

export type ServiceSelection = { key: ServiceKey; otherDetail?: string | null };

const ALL_OF_ABOVE_KEYS: ServiceKey[] = [
  "brand_identity",
  "digital_experiences",
  "creative_direction",
];

export function ServiceSelector({
  selected,
  onChange,
  disabled = false,
  idPrefix,
}: {
  selected: ServiceSelection[];
  onChange: (next: ServiceSelection[]) => void;
  disabled?: boolean;
  idPrefix?: string;
}) {
  const autoPrefix = useId();
  const prefix = idPrefix ?? autoPrefix;
  const selectedMap = new Map(selected.map((entry) => [entry.key, entry.otherDetail ?? ""]));
  const keySet = new Set(selectedMap.keys());
  const allSelected = ALL_OF_ABOVE_KEYS.every((key) => keySet.has(key));
  const otherDetail = selectedMap.get("other") ?? "";
  const otherSelected = keySet.has("other");

  function emit(keys: Set<ServiceKey>, detail: string) {
    const next: ServiceSelection[] = [];
    for (const service of SERVICE_CATALOG) {
      if (!keys.has(service.key)) continue;
      if (service.key === "other") {
        next.push({ key: "other", otherDetail: detail.trim() ? detail : null });
      } else {
        next.push({ key: service.key });
      }
    }
    onChange(next);
  }

  function toggleService(key: ServiceKey, checked: boolean) {
    const nextKeys = new Set(keySet);
    if (checked) nextKeys.add(key);
    else nextKeys.delete(key);
    emit(nextKeys, key === "other" && !checked ? "" : otherDetail);
  }

  function toggleAll(checked: boolean) {
    const nextKeys = new Set(keySet);
    for (const key of ALL_OF_ABOVE_KEYS) {
      if (checked) nextKeys.add(key);
      else nextKeys.delete(key);
    }
    emit(nextKeys, otherDetail);
  }

  return (
    <div className="space-y-2">
      <fieldset>
        <legend className="text-sm font-medium text-foreground">Services</legend>
        <p className="mt-1 text-xs text-muted-foreground">
          Select every requirement for this lead. &ldquo;All of the above&rdquo; selects Brand
          Identity, Digital Experiences and Creative Direction.
        </p>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          <label
            htmlFor={`${prefix}-all`}
            className="inline-flex items-center gap-2 text-sm text-foreground"
          >
            <input
              id={`${prefix}-all`}
              type="checkbox"
              checked={allSelected}
              disabled={disabled}
              onChange={(event) => toggleAll(event.target.checked)}
              className="h-4 w-4 rounded border-border"
            />
            All of the above
          </label>
          {SERVICE_CATALOG.map((service) => (
            <label
              key={service.key}
              htmlFor={`${prefix}-${service.key}`}
              className="inline-flex items-center gap-2 text-sm text-foreground"
            >
              <input
                id={`${prefix}-${service.key}`}
                type="checkbox"
                checked={keySet.has(service.key)}
                disabled={disabled}
                onChange={(event) => toggleService(service.key, event.target.checked)}
                className="h-4 w-4 rounded border-border"
              />
              {service.name}
            </label>
          ))}
        </div>
      </fieldset>
      {otherSelected ? (
        <div className="space-y-1">
          <label
            htmlFor={`${prefix}-other-detail`}
            className="block text-sm font-medium text-foreground"
          >
            Other service detail
          </label>
          <Input
            id={`${prefix}-other-detail`}
            type="text"
            value={otherDetail}
            disabled={disabled}
            maxLength={1000}
            onChange={(event) => emit(keySet, event.target.value)}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      ) : null}
    </div>
  );
}
