import type { CSSProperties } from "react";

import { contrastInk } from "../../lib/color";
import { ContextMark } from "../shell/ContextMark";

export function ContextBadge({
  name,
  color,
  icon,
}: {
  name: string;
  color: string;
  icon?: string | null;
}) {
  const ink = contrastInk(color);
  const style = {
    color: ink,
    background: color,
    borderColor: color,
  } as CSSProperties;
  return (
    <span
      className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full border px-1.5 py-0.5 text-[13px] font-medium"
      style={style}
    >
      <ContextMark icon={icon ?? null} color={color} size={16} />
      <span className="truncate">{name}</span>
    </span>
  );
}
