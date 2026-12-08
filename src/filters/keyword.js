// Keyword blacklist filter (regex supported with the `re:` prefix).
import { VerdictKind } from "./chain.js";

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class KeywordFilter {
  name = "keyword";

  constructor(cfg) {
    this.patterns = (cfg.keyword_blacklist ?? []).map((item) =>
      item.startsWith("re:")
        ? new RegExp(item.slice(3), "i")
        : new RegExp(escapeRegExp(item), "i"),
    );
  }

  async check(ctx) {
    const text = ctx.tweet.text ?? "";
    for (const pat of this.patterns) {
      if (pat.test(text)) {
        return {
          kind: VerdictKind.DROP,
          rule: this.name,
          reason: `matched keyword /${pat.source}/`,
        };
      }
    }
    return { kind: VerdictKind.ABSTAIN, rule: this.name };
  }
}
