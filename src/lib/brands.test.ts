import { describe, expect, it } from "vitest";
import * as web from "./brands";
import * as bot from "../../agent/src/brands";

// ZAO Devz was renamed to ZAO CreatorZ. The old hashtags must keep working on
// both the web and the bot, which each hold their own copy of the slug list.
describe.each([
  ["web", web],
  ["bot", bot],
])("retired ZAO Devz tags (%s)", (_name, brands) => {
  it.each(["zaodevz", "zao-devz", "devz"])("#%s resolves to ZAO CreatorZ", (slug) => {
    expect(brands.parseBrandHashtags(`#${slug} fix the board`)).toEqual({
      brands: ["ZAO CreatorZ"],
      cleaned: "fix the board",
    });
    expect(brands.canonicalizeBrand(slug)).toBe("ZAO CreatorZ");
  });
});
