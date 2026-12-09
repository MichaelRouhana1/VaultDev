import "dotenv/config";
import { config } from "dotenv";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import postgres from "postgres";
import sharp from "sharp";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { productVideoSource } from "../lib/cf-image";

config({ path: ".env.local" });
config({ path: ".env" });

const execFileAsync = promisify(execFile);

const MAX_POSTER_WIDTH_PX = 1080;
const POSTER_ASPECT = 2 / 3;
const POSTER_JPEG_QUALITY = 85;

const FFMPEG_BIN = process.env.FFMPEG_PATH?.trim() || "ffmpeg";
const FFPROBE_BIN = process.env.FFPROBE_PATH?.trim() || "ffprobe";

async function probeDurationSeconds(videoUrl: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      FFPROBE_BIN,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        videoUrl,
      ],
      { timeout: 15_000 },
    );
    const parsed = parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function extractFrameWithFfmpeg(videoUrl: string, seekSeconds: number): Promise<Buffer> {
  const { stdout } = await execFileAsync(
    FFMPEG_BIN,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      seekSeconds.toFixed(3),
      "-i",
      videoUrl,
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ],
    {
      encoding: "buffer",
      maxBuffer: 50 * 1024 * 1024,
      timeout: 30_000,
    },
  );
  if (!stdout || stdout.length === 0) {
    throw new Error("ffmpeg returned empty frame buffer");
  }
  return Buffer.from(stdout);
}

async function cropFrameToPosterJpeg(framePng: Buffer): Promise<Buffer> {
  const meta = await sharp(framePng).metadata();
  const srcW = meta.width ?? MAX_POSTER_WIDTH_PX;
  const srcH = meta.height ?? Math.round(MAX_POSTER_WIDTH_PX / POSTER_ASPECT);

  const maxCropW = Math.min(srcW, Math.round(srcH * POSTER_ASPECT));
  const outW = Math.max(1, Math.min(MAX_POSTER_WIDTH_PX, maxCropW));
  const outH = Math.max(1, Math.round(outW / POSTER_ASPECT));

  return sharp(framePng)
    .resize({
      width: outW,
      height: outH,
      fit: "cover",
      position: "centre",
    })
    .jpeg({ quality: POSTER_JPEG_QUALITY })
    .toBuffer();
}

async function main() {
  const dbUrl = process.env.DATABASE_URL?.replace(":6543/", ":5432/");
  if (!dbUrl) {
    throw new Error("DATABASE_URL is not set.");
  }

  const sql = postgres(dbUrl);

  try {
    const rows = await sql<Array<{ id: number; name: string; video_url: string }>>`
      SELECT id, name, video_url
      FROM products
      WHERE video_url IS NOT NULL
        AND trim(video_url) <> ''
        AND (video_poster_url IS NULL OR trim(video_poster_url) = '')
      ORDER BY id ASC
    `;

    if (rows.length === 0) {
      console.log("No products need video poster backfill. Updated 0 products.");
      return;
    }

    const accountId = process.env.R2_ACCOUNT_ID?.trim();
    const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
    const bucket = process.env.R2_BUCKET_NAME?.trim();
    const publicBase = process.env.NEXT_PUBLIC_R2_PUBLIC_URL?.trim().replace(/\/$/, "");

    if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicBase) {
      throw new Error(
        "R2 env vars missing. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, NEXT_PUBLIC_R2_PUBLIC_URL.",
      );
    }

    // Verify ffmpeg is available before iterating.
    try {
      await execFileAsync(FFMPEG_BIN, ["-version"], { timeout: 5_000 });
    } catch {
      throw new Error(
        `ffmpeg binary not found (${FFMPEG_BIN}). Install ffmpeg or set FFMPEG_PATH to run this backfill for ${rows.length} product(s).`,
      );
    }

    const s3 = new S3Client({
      region: "auto",
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
    });

    let updated = 0;
    let failed = 0;

    for (const row of rows) {
      const sourceUrl = productVideoSource(row.video_url);
      try {
        const duration = await probeDurationSeconds(sourceUrl);
        const seek =
          duration && duration > 0.15
            ? Math.min(1, duration * 0.1, Math.max(0, duration - 0.05))
            : 0.5;
        const frame = await extractFrameWithFfmpeg(sourceUrl, seek);
        const jpeg = await cropFrameToPosterJpeg(frame);

        const key = `product-images/${Date.now()}-${Math.random().toString(36).slice(2)}-poster.jpg`;
        await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: jpeg,
            ContentType: "image/jpeg",
          }),
        );

        const posterUrl = `${publicBase}/${key}`;
        await sql`
          UPDATE products
          SET video_poster_url = ${posterUrl}
          WHERE id = ${row.id}
        `;
        updated += 1;
        console.log(`Updated product #${row.id} (${row.name}) -> ${posterUrl}`);
      } catch (err) {
        failed += 1;
        console.error(`Failed product #${row.id} (${row.name}):`, err);
      }
    }

    console.log(`Backfill complete. Updated ${updated} product(s), failed ${failed}.`);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
