import { useId, useState, type ReactNode } from "react";
import { CodeTabs } from "./ui";

/** The command builder on the Regime alerts page. It only turns choices into text to copy: nothing
 *  is submitted or stored, and secrets are never typed here (they go in env vars or repo secrets). */

export const ALERTS_VERSION = "0.1.5";
export const ALERTS_NPX = `npx -y -p @poincaretrade/sdk@${ALERTS_VERSION} -p viem@2 poincare-alerts`;

const EVENTS = [
  { id: "trend-started", label: "A trend starts" },
  { id: "trend-ended", label: "A trend ends" },
  { id: "trend-flipped", label: "A trend flips direction" },
  { id: "spread-engaged", label: "A trend spread engages" },
  { id: "spread-released", label: "A trend spread is released" },
  { id: "evidence-building", label: "A trend may be forming (early, noisier)" },
] as const;
const DEFAULT_EVENTS = EVENTS.filter((e) => e.id !== "evidence-building").map((e) => e.id as string);

type Dest = "discord" | "slack" | "telegram" | "webhook";
/** secret: read without echo (kept out of shell history and off the screen); otherwise a plain export. */
type Env = { name: string; hint: string; prompt?: string; optional?: boolean };
const DESTS: { id: Dest; label: string; env: Env[]; flag?: string; notes?: string[] }[] = [
  { id: "discord", label: "Discord", env: [{ name: "DISCORD_WEBHOOK_URL", hint: "https://discord.com/api/webhooks/<id>/<token>", prompt: "Discord webhook URL" }] },
  { id: "slack", label: "Slack", env: [{ name: "SLACK_WEBHOOK_URL", hint: "https://hooks.slack.com/services/<id>", prompt: "Slack webhook URL" }] },
  {
    id: "telegram", label: "Telegram", flag: "--telegram",
    env: [{ name: "TELEGRAM_BOT_TOKEN", hint: "<your-bot-token>", prompt: "Telegram bot token" }, { name: "TELEGRAM_CHAT_ID", hint: "-1001234567890" }],
    notes: ["TELEGRAM_CHAT_ID is a user ID, or a -100… ID for a channel or group.", "In a channel or group, add the bot as an admin first."],
  },
  {
    id: "webhook", label: "My webhook",
    env: [{ name: "POINCARE_WEBHOOK_URL", hint: "https://example.com/poincare" }, { name: "POINCARE_ALERT_SECRET", hint: "<a long random string>", prompt: "Signing secret (Enter to skip)", optional: true }],
    notes: ["POINCARE_ALERT_SECRET is optional. When set, every request is signed."],
  },
];

/** A positive decimal, or undefined when empty; NaN when it is not a number. */
function num(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

export function buildAlerts(o: { events: string[]; spread: string; below: string; above: string; dest: Dest }) {
  const errors: string[] = [];
  const spread = num(o.spread), below = num(o.below), above = num(o.above);
  if (spread !== undefined && (Number.isNaN(spread) || spread <= 0 || spread > 100)) errors.push("Spread must be a percent above 0 and at most 100.");
  if (below !== undefined && (Number.isNaN(below) || below <= 0)) errors.push("Price below must be a positive number.");
  if (above !== undefined && (Number.isNaN(above) || above <= 0)) errors.push("Price above must be a positive number.");
  if (below !== undefined && above !== undefined && below >= above) errors.push("Price below must be lower than price above.");
  if (o.events.length === 0 && spread === undefined && below === undefined && above === undefined) errors.push("Pick at least one event or threshold.");

  const flags: string[] = [];
  const ordered = EVENTS.map((e) => e.id as string).filter((id) => o.events.includes(id));
  const isDefault = ordered.length === DEFAULT_EVENTS.length && ordered.every((id) => DEFAULT_EVENTS.includes(id));
  // no events at all (thresholds only) is an explicit empty list; the default set needs no flag
  if (!isDefault) flags.push(`--on ${ordered.length ? ordered.join(",") : '""'}`);
  if (spread !== undefined && !Number.isNaN(spread)) flags.push(`--spread-above ${o.spread.trim()}`);
  if (below !== undefined && !Number.isNaN(below)) flags.push(`--price-below ${o.below.trim()}`);
  if (above !== undefined && !Number.isNaN(above)) flags.push(`--price-above ${o.above.trim()}`);
  const d = DESTS.find((x) => x.id === o.dest)!;
  if (d.flag) flags.push(d.flag);

  const join = (base: string, extra: string[]) => [base, ...extra].join(" \\\n  ");
  const setEnv = d.env.map((e) => e.prompt
    ? `printf "${e.prompt}: " && read -rs ${e.name} && echo && export ${e.name}`
    : `export ${e.name}="${e.hint}"`).join("\n");
  const why: string[] = [];
  if (flags.some((f) => f.startsWith("--on "))) {
    why.push(ordered.length === 0 ? "#    --on \"\": no trend events, only the thresholds below"
      : ordered.includes("evidence-building") && DEFAULT_EVENTS.every((id) => ordered.includes(id)) ? "#    --on: the default events plus evidence-building"
      : "#    --on: only the events you picked");
  }
  if (spread !== undefined && !Number.isNaN(spread)) why.push(`#    --spread-above: a percent, so ${o.spread.trim()} means ${o.spread.trim()}%`);
  if ((below !== undefined && !Number.isNaN(below)) || (above !== undefined && !Number.isNaN(above))) why.push("#    --price-below / --price-above: ETH price in USDC");
  const terminal = `# 1. Put your secrets in the environment, not on the command line.
#    \`read -s\` keeps them out of your shell history and off the screen\n#    (works in bash and zsh).
${(d.notes ?? []).map((n) => `#    ${n}`).join("\n")}${d.notes?.length ? "\n" : ""}${setEnv}

# Optional: use your own RPC. The public Unichain Sepolia endpoint is the default,
# and the first thing to fail or hit rate limits.
# export POINCARE_RPC_URL="https://your-unichain-sepolia-rpc"

# 2. Test: take one reading and print the alerts instead of sending them
${why.join("\n")}${why.length ? "\n" : ""}${join(ALERTS_NPX, [...flags, "--once --notify-current --dry-run"])}

# 3. Watch the pool and send alerts (one reading every 6s by default; Ctrl+C to stop)
${join(ALERTS_NPX, flags)}

# 4. Or run it from cron: one reading each run, with state kept in a file.
#    The first run only saves a reading. Alerts start on the second run.
#    The env vars from step 1 must also be set where cron runs it.
${join(ALERTS_NPX, [...flags, "--once --state ./poincare-alerts.json"])}`;

  const envYaml = d.env.map((e) => `          ${e.name}: \${{ secrets.${e.name} }}`).join("\n");
  const actions = `# .github/workflows/poincare-alerts.yml
# Add ${d.env.filter((e) => !e.optional).map((e) => e.name).join(" and ")}${d.env.some((e) => e.optional) ? ` (and ${d.env.filter((e) => e.optional).map((e) => e.name).join(", ")} if you use it)` : ""} under Settings → Secrets and variables → Actions.
name: Poincaré alerts
on:
  schedule:
    - cron: "*/5 * * * *"   # every 5 minutes, GitHub's shortest
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: poincare-alerts
  cancel-in-progress: false
jobs:
  check:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Restore the last reading
        uses: actions/cache/restore@v4
        with:
          path: .poincare-alerts.json
          key: poincare-alerts-\${{ github.run_id }}
          restore-keys: poincare-alerts-
      - name: Check the pool and alert on changes
        env:
${envYaml}
        run: >
          ${[ALERTS_NPX, ...flags, "--once --state .poincare-alerts.json"].join("\n          ")}
      - name: Save the reading
        if: always() && hashFiles('.poincare-alerts.json') != ''
        uses: actions/cache/save@v4
        with:
          path: .poincare-alerts.json
          key: poincare-alerts-\${{ github.run_id }}`;

  return { errors, terminal, actions, flags };
}

const box = { padding: "16px 18px", borderRadius: 14, background: "var(--lx-card)", boxShadow: "inset 0 0 0 1px var(--lx-card-line)" } as const;
const legend = { fontSize: 13, fontWeight: 600, color: "var(--lx-sub)", marginBottom: 8 } as const;
const input = { width: "100%", minHeight: 40, padding: "6px 10px", borderRadius: 10, fontSize: 15, background: "var(--lx-tint-soft)", color: "var(--lx-ink)", boxShadow: "inset 0 0 0 1px var(--lx-card-line)", border: "none" } as const;

function Field({ label, unit, value, onChange, placeholder }: { label: string; unit: string; value: string; onChange: (v: string) => void; placeholder: string }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} style={{ fontSize: 14, color: "var(--lx-ink)", display: "block", marginBottom: 6 }}>{label} <span style={{ color: "var(--lx-sub)" }}>({unit})</span></label>
      <input id={id} inputMode="decimal" autoComplete="off" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} style={input} />
    </div>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2.5" style={{ minHeight: 34, fontSize: 15, color: "var(--lx-ink)", cursor: "pointer" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 18, height: 18, accentColor: "var(--lav)" }} />
      {children}
    </label>
  );
}

export function AlertsBuilder() {
  const [events, setEvents] = useState<string[]>(DEFAULT_EVENTS);
  const [spread, setSpread] = useState("");
  const [below, setBelow] = useState("");
  const [above, setAbove] = useState("");
  const [dest, setDest] = useState<Dest>("discord");
  const out = buildAlerts({ events, spread, below, above, dest });
  const toggle = (id: string, on: boolean) => setEvents((xs) => (on ? [...new Set([...xs, id])] : xs.filter((x) => x !== id)));

  return (
    <div style={{ marginTop: 18 }}>
      <div className="grid gap-3 md:grid-cols-2">
        <fieldset style={box}>
          <legend className="sr-only">Events to alert on</legend>
          <div aria-hidden="true" style={legend}>Tell me when</div>
          {EVENTS.map((e) => (
            <Check key={e.id} checked={events.includes(e.id)} onChange={(v) => toggle(e.id, v)}>{e.label}</Check>
          ))}
        </fieldset>
        <div className="flex flex-col gap-3 min-w-0">
          <fieldset style={box}>
            <legend className="sr-only">Thresholds (optional)</legend>
            <div aria-hidden="true" style={legend}>And when (optional)</div>
            <div className="grid gap-3">
              <Field label="Spread reaches" unit="percent" value={spread} onChange={setSpread} placeholder="e.g. 3" />
              <div className="grid gap-3 grid-cols-2">
                <Field label="Price below" unit="USDC" value={below} onChange={setBelow} placeholder="e.g. 2200" />
                <Field label="Price above" unit="USDC" value={above} onChange={setAbove} placeholder="e.g. 2500" />
              </div>
            </div>
          </fieldset>
          <fieldset style={box}>
            <legend className="sr-only">Where to send alerts</legend>
            <div aria-hidden="true" style={legend}>Send to</div>
            <div className="flex flex-wrap gap-2">
              {DESTS.map((d) => (
                <label key={d.id} className="inline-flex items-center gap-2 rounded-full px-3" style={{ minHeight: 34, fontSize: 14, cursor: "pointer", color: "var(--lx-ink)", background: dest === d.id ? "var(--lav-soft)" : "var(--lx-tint-soft)", boxShadow: dest === d.id ? "inset 0 0 0 1px var(--lav)" : "inset 0 0 0 1px var(--lx-card-line)" }}>
                  <input type="radio" name="poincare-alert-dest" value={d.id} checked={dest === d.id} onChange={() => setDest(d.id)} style={{ accentColor: "var(--lav)" }} />
                  {d.label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      </div>
      {out.errors.length > 0 ? (
        <div role="alert" style={{ ...box, marginTop: 16, color: "var(--honey-ink)", background: "var(--warn-bg)", boxShadow: "none", fontSize: 15 }}>
          {out.errors.map((e) => <div key={e}>{e}</div>)}
        </div>
      ) : (
        <CodeTabs tabs={[
          { label: "Terminal", lang: "bash", code: out.terminal },
          { label: "GitHub Actions", lang: "yaml", code: out.actions },
        ]} />
      )}
    </div>
  );
}
