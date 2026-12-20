import { Icon } from "./Icon";

const TOKEN_PAGES = [
  { sym: "WETH", href: "https://www.coingecko.com/en/coins/weth" },
  { sym: "USDC", href: "https://www.coingecko.com/en/coins/usd-coin" },
] as const;

/** Where to get WETH and USDC: the tokens' CoinGecko pages, each in a new tab. `className` styles every link. */
export function GetTokens({ className = "link-quiet", style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <span className="inline-flex items-center gap-x-3 gap-y-1 flex-wrap">
      {TOKEN_PAGES.map((t) => (
        <a key={t.sym} href={t.href} target="_blank" rel="noreferrer" className={`${className} inline-flex items-center gap-1`} style={style}
          aria-label={`Get ${t.sym} on CoinGecko (opens in a new tab)`}>
          Get {t.sym} <Icon name="external" size={12} aria-hidden="true" />
        </a>
      ))}
    </span>
  );
}
