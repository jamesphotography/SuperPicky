import { describe, expect, it } from "vitest";
import { latestGate } from "./latest";

describe("latestGate", () => {
  it("lets only the newest request use its answer", async () => {
    const begin = latestGate();
    const shown: string[] = [];
    const search = async (query: string, wait: Promise<void>) => {
      const isLatest = begin();
      await wait;
      if (isLatest()) shown.push(query);
    };
    let answerSlow = () => {};
    const slow = search("翠", new Promise((r) => (answerSlow = r)));
    await search("翠鸟", Promise.resolve());
    answerSlow();
    await slow;
    expect(shown).toEqual(["翠鸟"]);
  });
});
