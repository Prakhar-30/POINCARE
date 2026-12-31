/** Icons of listed tokens, one file per address in assets/tokens (see the README there). Kept with the site:
 *  an icon follows the address, never the name a token gives itself, and no outside service is asked. */
const files = import.meta.glob<string>("/src/assets/tokens/0x*.{webp,png}", { eager: true, query: "?url", import: "default" });

const ICONS = new Map(Object.entries(files).map(([path, url]) => [path.split("/").pop()!.replace(/\.\w+$/, "").toLowerCase(), url]));

export const tokenIcon = (address?: string) => (address ? ICONS.get(address.toLowerCase()) : undefined);
