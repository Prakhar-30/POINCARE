import { useEffect, type ReactNode } from "react";
import { WagmiProvider, useConfig } from "wagmi";
import { reconnect } from "wagmi/actions";
import { RainbowKitProvider, lightTheme, darkTheme } from "@rainbow-me/rainbowkit";
import "@rainbow-me/rainbowkit/styles.css";
import { wagmiConfig } from "@/config/wagmi";
import { useTheme } from "./ThemeProvider";
import { RainbowAvatar } from "@/components/ui/WalletAvatar";

// The wallet button in the top bar is the app's nav action, so it takes the same ink as the landing
// page's nav "Launch app": near-black in light mode, near-white in dark. Every other action keeps
// the theme lavender (the wallet gate renders its own .btn-primary).
const rkInk = {
  light: { accentColor: "#17151f", accentColorForeground: "#ffffff" },
  dark: { accentColor: "#f6f3fb", accentColorForeground: "#15131c" },
} as const;

const rkBase = {
  borderRadius: "large",
  fontStack: "system",
  overlayBlur: "small",
} as const;

/**
 * The wallet layer, loaded with /app only: the full wagmi config (connectors) and RainbowKit.
 * It nests inside the read-only provider from `Providers`, so the app's hooks see the wallet
 * config while sharing the same query cache. On mount wagmi reconnects the last wallet from
 * storage (through WalletReconnect, which skips one needless SDK download), so a returning user
 * stays connected.
 */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <WalletReconnect />
      <WalletUi>{children}</WalletUi>
    </WagmiProvider>
  );
}

/** Reads the theme here, not in AppProviders: with reconnectOnMount off, wagmi drops the connected
 *  wallet every time WagmiProvider renders, so nothing above it may re-render on a theme switch. */
function WalletUi({ children }: { children: ReactNode }) {
  const { theme } = useTheme();
  return (
    <RainbowKitProvider
      theme={theme === "dark" ? darkTheme({ ...rkBase, ...rkInk.dark }) : lightTheme({ ...rkBase, ...rkInk.light })}
      modalSize="compact"
      avatar={RainbowAvatar}
    >
      {children}
    </RainbowKitProvider>
  );
}

/**
 * wagmi's reconnect-on-mount, minus one probe. wagmi asks every connector whether it is already
 * authorised, and the Base account connector downloads its SDK (about 120 KB) just to answer, on
 * every /app visit. This runs the same reconnect over the same connectors, in the same order, but
 * leaves Base out unless it was the wallet used last. Everything else, including an approved
 * browser wallet connecting on its own and Safe's embedded frame, behaves exactly as before.
 */
function WalletReconnect() {
  const config = useConfig();
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let recent: string | null | undefined;
      try { recent = await config.storage?.getItem("recentConnectorId"); } catch { recent = null; }
      if (cancelled) return;
      const connectors = config.connectors.filter((c) => c.type !== "baseAccount" || c.id === recent);
      await reconnect(config, { connectors });
    })();
    return () => { cancelled = true; };
  }, [config]);
  return null;
}
