export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_SIZE_ERROR = "单张图片不能超过 10 MiB";

const imageTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export function imageMimeType(name: string): string | undefined {
  return imageTypes[name.slice(name.lastIndexOf(".")).toLowerCase()];
}

// Clipboard screenshots often all arrive as "image.png". Keep earlier turns immutable.
export function uniqueImageName(name: string, uploads: { name: string }[]) {
  if (!imageMimeType(name)) return name;
  const names = new Set(uploads.map((file) => file.name.toLowerCase()));
  const dot = name.lastIndexOf(".");
  const extension = name.slice(dot);
  // Keep the suffix inside the IPC limit, including for UTF-8 filenames on disk.
  const encoder = new TextEncoder();
  const stem = Array.from(name.slice(0, dot) || "image");
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? extension : `-${i}${extension}`;
    while (encoder.encode(stem.join("") + suffix).length > 200) stem.pop();
    const candidate = stem.join("") + suffix;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
}
