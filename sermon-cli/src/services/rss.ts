import { XMLBuilder } from "fast-xml-parser";
import { getDb } from "../db/client";
import { getEnv } from "../config/env";
import { uploadFeed } from "./storage";

export function formatDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

function toRfc2822(date: Date): string {
  return date.toUTCString();
}

export async function generateFeed(): Promise<string> {
  const db = getDb();
  const env = getEnv();

  const feed = await db.podcastFeed.findFirst({
    include: { church: true },
  });

  if (!feed) {
    throw new Error(
      "No PodcastFeed record found. Run 'sermon-cli feed setup' first."
    );
  }

  const sermons = await db.sermon.findMany({
    where: { published_at: { not: null } },
    include: { speaker: true, series: true },
    orderBy: { date: "desc" },
  });

  const op3Enabled = env.OP3_ENABLED === "true";

  const items = sermons.map((sermon, index) => {
    let audioUrl = sermon.audio_url ?? "";
    if (op3Enabled && audioUrl) {
      audioUrl = `https://op3.dev/e/${audioUrl}`;
    }

    return {
      title: sermon.title,
      description: `${sermon.reference} — ${sermon.summary}`,
      pubDate: toRfc2822(sermon.date),
      guid: {
        "#text": `sermon-${sermon.id}`,
        "@_isPermaLink": "false",
      },
      enclosure: {
        "@_url": audioUrl,
        "@_length": String(sermon.audio_file_size ?? 0),
        "@_type": "audio/mpeg",
      },
      "itunes:duration": sermon.duration
        ? formatDuration(sermon.duration)
        : "00:00:00",
      "itunes:author": sermon.speaker.name,
      "itunes:episode": sermons.length - index,
      "itunes:image": {
        "@_href": sermon.series.image_url || feed.image_url,
      },
      "itunes:explicit": "false",
    };
  });

  const feedUrl = feed.feed_url || `${env.S3_PUBLIC_URL}/feed.xml`;

  const channel = {
    title: feed.title,
    description: feed.description,
    link: feed.website_url || feedUrl,
    language: feed.language,
    "atom:link": {
      "@_href": feedUrl,
      "@_rel": "self",
      "@_type": "application/rss+xml",
    },
    "itunes:new-feed-url": feedUrl,
    "itunes:author": feed.author,
    "itunes:owner": {
      "itunes:name": feed.author,
      "itunes:email": feed.email,
    },
    "itunes:image": { "@_href": feed.image_url },
    "itunes:category": {
      "@_text": feed.category,
      ...(feed.subcategory
        ? { "itunes:category": { "@_text": feed.subcategory } }
        : {}),
    },
    "itunes:explicit": feed.explicit ? "true" : "false",
    item: items,
  };

  const rss = {
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    rss: {
      "@_version": "2.0",
      "@_xmlns:itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd",
      "@_xmlns:atom": "http://www.w3.org/2005/Atom",
      channel,
    },
  };

  const builder = new XMLBuilder({
    ignoreAttributes: false,
    format: true,
    suppressEmptyNode: true,
    processEntities: true,
  });

  return builder.build(rss) as string;
}

export async function generateAndUploadFeed(): Promise<string> {
  const xml = await generateFeed();
  return uploadFeed(xml);
}
