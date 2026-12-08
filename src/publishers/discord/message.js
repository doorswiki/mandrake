// Discord message builder: one "new tweet" line plus regular media attachments.
export const MAX_CONTENT_CHARS = 2000; // Discord message content limit
export const EMBED_HOST = "fixupx.com"; // mirror that lets Discord render the tweet embed

const TWITTER_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

export function tweetEmbedUrl(url) {
  // Rewrite x.com / twitter.com links to fixupx.com; other links are returned as-is.
  let parts;
  try {
    parts = new URL(url);
  } catch {
    return url;
  }
  if (!TWITTER_HOSTS.has(parts.hostname.toLowerCase())) return url;
  return `https://${EMBED_HOST}${parts.pathname}${parts.search}${parts.hash}`;
}

export function buildMessageContent(tweet) {
  const handle = (tweet.author_handle ?? "").replace(/^@+/, "");
  return (
    `New [tweet](${tweetEmbedUrl(tweet.url)}) ` +
    `from [@${handle}](<https://x.com/${handle}>) ⤵`
  );
}

export function buildTweetMessage(tweet) {
  // Plain message payload: content; media files are uploaded as regular attachments.
  let content = buildMessageContent(tweet);
  if (content.length > MAX_CONTENT_CHARS) {
    content = content.slice(0, MAX_CONTENT_CHARS - 1) + "…";
  }
  return { content };
}

export function attachmentNames(mediaFiles) {
  return mediaFiles.map((p) => p.split(/[\\/]/).at(-1));
}
