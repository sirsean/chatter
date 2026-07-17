import { describe, expect, it } from "vitest";
import {
  detectMediaKind,
  extensionFor,
  MAX_AVATAR_BYTES,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  maxBytesFor,
} from "../../worker/src/media";

describe("detectMediaKind", () => {
  it("detects common image types", () => {
    expect(detectMediaKind("image/jpeg")).toBe("image");
    expect(detectMediaKind("image/png")).toBe("image");
    expect(detectMediaKind("image/gif")).toBe("image");
    expect(detectMediaKind("image/webp")).toBe("image");
  });

  it("detects common video types", () => {
    expect(detectMediaKind("video/mp4")).toBe("video");
    expect(detectMediaKind("video/webm")).toBe("video");
    expect(detectMediaKind("video/quicktime")).toBe("video");
  });

  it("strips parameters and is case-insensitive", () => {
    expect(detectMediaKind("Image/JPEG; charset=binary")).toBe("image");
    expect(detectMediaKind("VIDEO/MP4; codecs=avc1")).toBe("video");
  });

  it("returns null for unsupported types", () => {
    expect(detectMediaKind("application/pdf")).toBeNull();
    expect(detectMediaKind("text/plain")).toBeNull();
    expect(detectMediaKind("image/svg+xml")).toBeNull();
  });
});

describe("maxBytesFor", () => {
  it("returns the documented limits", () => {
    expect(maxBytesFor("image")).toBe(MAX_IMAGE_BYTES);
    expect(maxBytesFor("video")).toBe(MAX_VIDEO_BYTES);
    expect(maxBytesFor("avatar")).toBe(MAX_AVATAR_BYTES);
    expect(MAX_IMAGE_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_VIDEO_BYTES).toBe(50 * 1024 * 1024);
  });
});

describe("extensionFor", () => {
  it("maps content types to file extensions", () => {
    expect(extensionFor("image/jpeg")).toBe("jpg");
    expect(extensionFor("image/png")).toBe("png");
    expect(extensionFor("image/gif")).toBe("gif");
    expect(extensionFor("image/webp")).toBe("webp");
    expect(extensionFor("video/webm")).toBe("webm");
    expect(extensionFor("video/quicktime")).toBe("mov");
    expect(extensionFor("video/mp4")).toBe("mp4");
  });

  it("defaults unknown types to mp4", () => {
    expect(extensionFor("application/octet-stream")).toBe("mp4");
  });
});
