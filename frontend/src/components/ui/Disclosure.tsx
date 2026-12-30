import type { ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";

/** Detail most visitors do not need, one tap away. `value` stays visible when closed. */
export function Disclosure({ label, value, open, onOpen, children }: { label: string; value?: ReactNode; open?: boolean; onOpen?: () => void; children: ReactNode }) {
  return (
    <details className="disclosure" open={open} onToggle={(e) => e.currentTarget.open && onOpen?.()}>
      <summary>
        <span>{label}</span>
        <span className="disclosure-value">
          {value}
          <Icon name="chevronDown" size={16} aria-hidden="true" className="disclosure-chevron" />
        </span>
      </summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}
