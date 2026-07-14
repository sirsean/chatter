import type { MediaType } from "./types";

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_AVATAR_BYTES = 10 * 1024 * 1024;

export function detectMediaKind(contentType: string): MediaType | null {
  const ct = contentType.toLowerCase().split(";")[0].trim();
  if (IMAGE_TYPES.has(ct)) return "image";
  if (VIDEO_TYPES.has(ct) || ct === "video/mp4") return "video";
  return null;
}

export function maxBytesFor(kind: MediaType | "avatar"): number {
  if (kind === "avatar") return MAX_AVATAR_BYTES;
  if (kind === "image") return MAX_IMAGE_BYTES;
  return MAX_VIDEO_BYTES;
}

export function extensionFor(contentType: string): string {
  const ct = contentType.toLowerCase().split(";")[0].trim();
  switch (ct) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "video/webm":
      return "webm";
    case "video/quicktime":
      return "mov";
    default:
      return "mp4";
  }
}

export async function putMediaObject(
  bucket: R2Bucket,
  key: string,
  data: ArrayBuffer | ReadableStream | Blob,
  contentType: string,
): Promise<void> {
  await bucket.put(key, data, {
    httpMetadata: { contentType },
  });
}

export async function getMediaObject(bucket: R2Bucket, key: string) {
  return bucket.get(key);
}
