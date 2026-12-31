import type { ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";
import { TokenIcon } from "@/components/ui/TokenIcon";

/** One amount and its token. Give `onChange` for a field, leave it out for a result. `max` adds the Max button,
 *  `onToken` makes the token a button that changes it. */
export function AmountBox({ id, label, sym, icon, value, onChange, balance, max, sub, error, onToken }: {
  id: string;
  label: string;
  sym: string;
  icon?: ReactNode;
  value: string;
  onChange?: (v: string) => void;
  balance?: string;
  max?: () => void;
  sub?: ReactNode;
  error?: string | null;
  onToken?: () => void;
}) {
  const token = <>{icon ?? <TokenIcon sym={sym} size={22} />}{sym}</>;
  return (
    <div>
      <div className="amount-box" data-readonly={!onChange || undefined} data-error={error ? true : undefined}>
        <div className="amount-row">
          {onChange ? <label htmlFor={id}>{label}</label> : <span>{label}</span>}
          {balance !== undefined && (
            <span className="amount-balance">
              <span className="truncate">Balance {balance}</span>
              {max && <button type="button" className="amount-max" onClick={max}>Max</button>}
            </span>
          )}
        </div>
        <div className="amount-main" data-long={value.length > 11 ? "very" : value.length > 7 || undefined}>
          {onChange ? (
            <input id={id} name={id} value={value} onChange={(e) => onChange(cleanAmount(e.target.value))} inputMode="decimal" autoComplete="off" aria-label={`${label}, ${sym}`}
              spellCheck={false} placeholder="0" aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} className="num-input" />
          ) : (
            <output id={id} className="truncate">{value || "0"}</output>
          )}
          {onToken ? (
            <button type="button" className="token-chip token-pick" onClick={onToken} aria-haspopup="dialog" aria-label={`${sym}, choose another token`}>
              {token}<Icon name="chevronDown" size={15} aria-hidden="true" />
            </button>
          ) : <span className="token-chip">{token}</span>}
        </div>
        {sub && <div className="amount-sub">{sub}</div>}
      </div>
      {error && <p id={`${id}-error`} role="alert" className="field-error">{error}</p>}
    </div>
  );
}

/** Digits and one decimal point; a comma counts as the point. */
export function cleanAmount(v: string): string {
  const [whole, ...rest] = v.replace(/,/g, ".").replace(/[^0-9.]/g, "").split(".");
  return rest.length ? `${whole}.${rest.join("")}` : whole;
}
