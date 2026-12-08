// Filter rule chain: rules run in order; DROP/DEFER short-circuits.
import { logger } from "../logger.js";

export const VerdictKind = Object.freeze({
  PASS: "pass", // explicitly allowed
  DROP: "drop", // filtered out (terminal)
  ABSTAIN: "abstain", // rule has no opinion
  DEFER: "defer", // temporarily unavailable; leave pending for next round
});

export class FilterChain {
  constructor(rules) {
    this.rules = rules;
  }

  async run(ctx) {
    for (const rule of this.rules) {
      const verdict = await rule.check(ctx);
      if (verdict.kind === VerdictKind.DROP || verdict.kind === VerdictKind.DEFER) {
        logger.info(
          `filter[${verdict.rule}] ${verdict.kind}: ` +
            `${ctx.tweet.tweet_id} ${verdict.reason ?? ""}`,
        );
        return verdict;
      }
    }
    return { kind: VerdictKind.PASS, rule: "chain", reason: "" };
  }
}

export function makeContext(tweet, extras = {}) {
  return { tweet, extras };
}
