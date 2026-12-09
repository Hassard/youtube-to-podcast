import fs from "fs";
import path from "path";
import {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { lookup } from "mime-types";
import { getEnv } from "../config/env";

const MAX_AUDIO_SIZE = 100 * 1024 * 1024; // 100 MB
const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10 MB
const MAX_RETRIES = 3;
const INITIAL_BACKOFF_MS = 1000;

let s3: S3Client | null = null;

function getClient(): S3Client {
  if (!s3) {
    const env = getEnv();
    s3 = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    });
  }
  return s3;
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < MAX_RETRIES - 1) {
        const delay = INITIAL_BACKOFF_MS * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
}

export async function uploadFile(
  filePath: string,
  key: string,
  contentType: string
): Promise<string> {
  const env = getEnv();
  const stats = fs.statSync(filePath);

  const isAudio = contentType.startsWith("audio/");
  const maxSize = isAudio ? MAX_AUDIO_SIZE : MAX_IMAGE_SIZE;
  if (stats.size > maxSize) {
    const maxMB = maxSize / 1024 / 1024;
    throw new Error(`File exceeds ${maxMB}MB limit: ${stats.size} bytes`);
  }

  const body = fs.readFileSync(filePath);

  await withRetry(() =>
    getClient().send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    )
  );

  return `${env.S3_PUBLIC_URL}/${key}`;
}

export function getAudioVersion(audioUrl: string): number {
  const match = audioUrl.match(/-v(\d+)\.mp3$/);
  return match ? parseInt(match[1], 10) : 1;
}

export function audioKey(title: string, date: string, version?: number): string {
  const year = date.slice(0, 4);
  const slug = slugify(title);
  const suffix = version && version > 1 ? `-v${version}` : "";
  return `audio/${year}/${slug}${suffix}.mp3`;
}

export async function uploadAudio(
  filePath: string,
  title: string,
  date: string,
  version?: number
): Promise<string> {
  return uploadFile(filePath, audioKey(title, date, version), "audio/mpeg");
}

/**
 * Uploads a new sermon's audio without ever replacing an existing object: if
 * another sermon this year already has the same title's key, the sermon date
 * is appended (audio/2026/psalm-23-2026-11-15.mp3).
 */
export async function uploadNewAudio(
  filePath: string,
  title: string,
  date: string
): Promise<string> {
  const base = audioKey(title, date);
  if (!(await fileExists(base))) {
    return uploadFile(filePath, base, "audio/mpeg");
  }
  const dated = base.replace(/\.mp3$/, `-${date.slice(0, 10)}.mp3`);
  if (await fileExists(dated)) {
    throw new Error(`Audio already exists at ${base} and ${dated}; refusing to overwrite`);
  }
  return uploadFile(filePath, dated, "audio/mpeg");
}

/** The R2 key for a URL under S3_PUBLIC_URL, or null if it isn't one of ours. */
export function keyFromPublicUrl(url: string, publicUrl: string): string | null {
  const prefix = publicUrl.replace(/\/+$/, "") + "/";
  if (!url.startsWith(prefix)) return null;
  const key = decodeURIComponent(url.slice(prefix.length));
  return key && !key.split("/").includes("..") ? key : null;
}

export async function deleteFile(key: string): Promise<void> {
  const env = getEnv();
  await withRetry(() =>
    getClient().send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }))
  );
}

export async function uploadImage(
  filePath: string,
  slug: string
): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = lookup(ext) || "image/jpeg";
  const key = `images/${slug}${ext}`;
  return uploadFile(filePath, key, contentType);
}

export async function uploadFeed(xmlContent: string): Promise<string> {
  const env = getEnv();

  await withRetry(() =>
    getClient().send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: "feed.xml",
        Body: Buffer.from(xmlContent, "utf-8"),
        ContentType: "application/rss+xml; charset=utf-8",
      })
    )
  );

  return `${env.S3_PUBLIC_URL}/feed.xml`;
}

export async function fileExists(key: string): Promise<boolean> {
  const env = getEnv();
  try {
    await getClient().send(
      new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: key })
    );
    return true;
  } catch (error) {
    // Only a definite "not found" means absent; anything else (network,
    // auth) is rethrown so callers guarding against overwrites stay safe.
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e.name === "NotFound" || e.$metadata?.httpStatusCode === 404) return false;
    throw error;
  }
}

/** Small text object (e.g. automation state); null if it doesn't exist. */
export async function readTextObject(key: string): Promise<string | null> {
  const env = getEnv();
  try {
    const res = await getClient().send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
    return (await res.Body?.transformToString("utf-8")) ?? null;
  } catch (error) {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

export async function writeTextObject(key: string, body: string, contentType = "application/json"): Promise<void> {
  const env = getEnv();
  await withRetry(() =>
    getClient().send(
      new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: Buffer.from(body, "utf-8"), ContentType: contentType })
    )
  );
}
