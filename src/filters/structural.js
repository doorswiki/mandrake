// Structural filter: retweets / replies / quote tweets.
import { VerdictKind } from "./chain.js";

export class StructuralFilter {
  name = "structural";

  constructor(cfg) {
    this.cfg = cfg;
  }

  async check(ctx) {
    const t = ctx.tweet;
    if (this.cfg.skip_retweets && t.is_retweet) {
      return { kind: VerdictKind.DROP, rule: this.name, reason: "retweet" };
    }
    if (this.cfg.skip_replies && t.is_reply) {
      return { kind: VerdictKind.DROP, rule: this.name, reason: "reply" };
    }
    if (this.cfg.skip_quotes && t.is_quote) {
      return { kind: VerdictKind.DROP, rule: this.name, reason: "quote tweet" };
    }
    return { kind: VerdictKind.ABSTAIN, rule: this.name };
  }
}
