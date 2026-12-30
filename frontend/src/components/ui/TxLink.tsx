import { EXPLORER } from "@/config/contracts";
import { Icon } from "@/components/ui/Icon";

export function TxLink({ hash }: { hash: string }) {
  return (
    <a href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer" className="icon-btn icon-btn-plain" aria-label="View transaction on the block explorer (opens in a new tab)">
      <Icon name="external" size={14} aria-hidden="true" />
    </a>
  );
}
