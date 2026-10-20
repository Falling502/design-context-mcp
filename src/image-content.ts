// Check the advertised image format before returning downloaded bytes as an MCP image.
export function imageMatchesMime(body: Buffer, mimeType: string): boolean {
  switch (mimeType) {
    case "image/png":
      return body.length >= 24 && body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        && body.toString("ascii", 12, 16) === "IHDR" && body.readUInt32BE(16) > 0 && body.readUInt32BE(20) > 0;
    case "image/jpeg":
      return body.length >= 4 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
    case "image/gif":
      return body.length >= 10 && /^(GIF87a|GIF89a)$/.test(body.toString("ascii", 0, 6));
    case "image/webp":
      return body.length >= 16 && body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP";
    case "image/avif":
      return body.length >= 16 && body.toString("ascii", 4, 8) === "ftyp" && /avif|avis/.test(body.toString("ascii", 8, Math.min(body.length, 64)));
    case "image/svg+xml":
      return /^(?:\uFEFF)?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(body.toString("utf8"));
    case "image/bmp":
      return body.length >= 26 && body.toString("ascii", 0, 2) === "BM";
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return body.length >= 22 && body.readUInt32LE(0) === 0x00010000 && body.readUInt16LE(4) > 0;
    default:
      return false;
  }
}
