import { useEffect, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { EXPLORER } from "@/config/contracts";
import { shorten } from "@/lib/format";

/** A contract address: opens on the explorer, and copies in full. */
export function CopyAddress({ value, name }: { value: string; name: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <span className="inline-flex items-center gap-1">
      <a href={`${EXPLORER}/address/${value}`} target="_blank" rel="noreferrer" className="link-quiet" translate="no"
        aria-label={`${name} ${value} on the block explorer (opens in a new tab)`}>{shorten(value)}</a>
      <button type="button" className="copy-btn" aria-label={`Copy the ${name}`}
        onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}>
        <Icon name={copied ? "check" : "copy"} size={14} aria-hidden="true" />
      </button>
      <span className="sr-only" role="status">{copied ? "Copied" : ""}</span>
    </span>
  );
}
