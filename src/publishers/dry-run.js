// DryRunPublisher: print the Discord message that would be sent, never send it.
import { attachmentNames, buildTweetMessage } from "./discord/message.js";

export class DryRunPublisher {
  async publish(bundle) {
    const payload = buildTweetMessage(bundle.tweet);
    const preview = [
      "---- DRY-RUN [discord] ----",
      `tweet: ${bundle.tweet.url}`,
      `files: ${attachmentNames(bundle.media_files).join(", ") || "-"}`,
      "payload:",
      JSON.stringify(payload, null, 2),
      "---------------------------",
    ].join("\n");
    console.log(preview);
    return {
      ok: true,
      kind: "dry_run",
      message_id: null,
      channel_id: null,
      error: null,
      dry_run_preview: preview,
    };
  }
}
