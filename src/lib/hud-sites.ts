// Site watch + PR queue for the phone HUD.
//
// Same rule as hud-read.ts: a check that could not run is not a clean bill of
// health. A site that times out reads "down", and a PR search that fails
// returns null (UNKNOWN on the page), never [].

export interface SiteCheck {
  name: string;
  url: string;
  up: boolean;
  status: number | null; // null = no answer at all (timeout, DNS, refused)
  ms: number | null;
}

export interface PrRow {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  updated_at: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

// Edit with HUD_SITES="Name|https://url,Name 2|https://url2" in Vercel.
export const DEFAULT_SITES = [
  "The ZAO|https://thezao.com",
  "ZAO HUD|https://www.thezao.xyz",
  "ZAOstock|https://zaostock.com",
  "Sparkz|https://trysparkz.com",
  "SONGCHAINN|https://songchainn.com",
];

export function parseSites(raw: string | undefined): { name: string; url: string }[] {
  const items = raw && raw.trim() ? raw.split(",") : DEFAULT_SITES;
  return items
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf("|");
      const url = (i >= 0 ? s.slice(i + 1) : s).trim();
      const name = (i >= 0 ? s.slice(0, i) : url.replace(/^https?:\/\//, "")).trim();
      return { name, url };
    })
    .filter((s) => /^https?:\/\//.test(s.url));
}

// Up means the site answered with anything below 500 after redirects. A 401 or
// 403 is up (it is a login wall); a 5xx or no answer is down.
export async function checkSite(
  site: { name: string; url: string },
  fetchImpl: FetchLike = fetch,
  timeoutMs = 8000,
): Promise<SiteCheck> {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(site.url, { method: "GET", redirect: "follow", signal: ctrl.signal, cache: "no-store" });
    return { ...site, up: r.status < 500, status: r.status, ms: Date.now() - started };
  } catch {
    return { ...site, up: false, status: null, ms: null };
  } finally {
    clearTimeout(timer);
  }
}

// Open PRs waiting on a merge. Default: every open PR in bettercallzaal's repos.
// Override with HUD_PR_QUERY (GitHub search syntax).
export const DEFAULT_PR_QUERY = "is:pr is:open archived:false user:bettercallzaal";

export async function openPrs(
  token: string | undefined,
  query: string = DEFAULT_PR_QUERY,
  fetchImpl: FetchLike = fetch,
): Promise<PrRow[] | null> {
  try {
    const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetchImpl(
      `https://api.github.com/search/issues?per_page=20&sort=updated&q=${encodeURIComponent(query)}`,
      { headers, cache: "no-store" },
    );
    if (!r.ok) return null;
    const j = (await r.json()) as { items?: unknown };
    if (!Array.isArray(j.items)) return null;
    return (j.items as Array<Record<string, unknown>>).map((it) => ({
      repo: String(it.repository_url ?? "").replace("https://api.github.com/repos/", ""),
      number: Number(it.number),
      title: String(it.title ?? ""),
      url: String(it.html_url ?? ""),
      author: String((it.user as { login?: string } | undefined)?.login ?? ""),
      updated_at: String(it.updated_at ?? ""),
    }));
  } catch {
    return null;
  }
}
