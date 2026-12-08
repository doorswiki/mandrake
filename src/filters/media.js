// Media rule pre-checks: image count, video duration (from metadata).
import { VerdictKind } from "./chain.js";

export class MediaRuleFilter {
  name = "media_rule";

  constructor(cfg) {
    this.cfg = cfg;
  }

  async check(ctx) {
    const t = ctx.tweet;
    const photos = (t.media ?? []).filter((m) => m.kind === "photo");
    const videos = (t.media ?? []).filter(
      (m) => m.kind === "video" || m.kind === "gif",
    );

    if (photos.length > this.cfg.max_images) {
      // Do not drop over the limit: flag it so the download stage truncates
      ctx.extras.truncateImages = this.cfg.max_images;
    }

    for (const v of videos) {
      if (v.duration_s && v.duration_s > this.cfg.max_video_s) {
        return {
          kind: VerdictKind.DROP,
          rule: this.name,
          reason:
            `video duration ${Math.round(v.duration_s)}s exceeds ` +
            `${this.cfg.max_video_s}s`,
        };
      }
    }
    return { kind: VerdictKind.ABSTAIN, rule: this.name };
  }
}
