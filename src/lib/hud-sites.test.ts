import { describe, it, expect } from "vitest";
import { parseSites, checkSite, openPrs, DEFAULT_SITES } from "./hud-sites";

const res = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("parseSites", () => {
  it("falls back to the default list when unset", () => {
    expect(parseSites(undefined)).toHaveLength(DEFAULT_SITES.length);
  });
  it("reads Name|url pairs and drops anything that is not http(s)", () => {
    expect(parseSites("A|https://a.com, B|ftp://b, https://c.com")).toEqual([
      { name: "A", url: "https://a.com" },
      { name: "c.com", url: "https://c.com" },
    ]);
  });
});

describe("checkSite", () => {
  const site = { name: "A", url: "https://a.com" };
  it("a login wall (401) is up", async () => {
    const r = await checkSite(site, async () => res(401));
    expect(r.up).toBe(true);
    expect(r.status).toBe(401);
  });
  it("a 5xx is down", async () => {
    expect((await checkSite(site, async () => res(502))).up).toBe(false);
  });
  it("no answer is down with a null status, not a clean result", async () => {
    const r = await checkSite(site, async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(r).toMatchObject({ up: false, status: null, ms: null });
  });
});

describe("openPrs: a failed search is not an empty queue", () => {
  it("maps search items", async () => {
    const prs = await openPrs("t", "q", async () =>
      res(200, {
        items: [
          {
            repository_url: "https://api.github.com/repos/bettercallzaal/sparkz",
            number: 606,
            title: "Signal on the Torch",
            html_url: "https://github.com/bettercallzaal/sparkz/pull/606",
            user: { login: "ZAODEVZ" },
            updated_at: "2026-12-13T00:00:00Z",
          },
        ],
      }),
    );
    expect(prs).toEqual([
      {
        repo: "bettercallzaal/sparkz",
        number: 606,
        title: "Signal on the Torch",
        url: "https://github.com/bettercallzaal/sparkz/pull/606",
        author: "ZAODEVZ",
        updated_at: "2026-12-13T00:00:00Z",
      },
    ]);
  });
  it("a 403 rate limit reads as null", async () => {
    expect(await openPrs("t", "q", async () => res(403))).toBeNull();
  });
  it("a thrown fetch reads as null", async () => {
    expect(
      await openPrs("t", "q", async () => {
        throw new Error("x");
      }),
    ).toBeNull();
  });
  it("an empty search stays []", async () => {
    expect(await openPrs("t", "q", async () => res(200, { items: [] }))).toEqual([]);
  });
});
