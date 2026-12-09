import "dotenv/config";
import { config } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local" });
config({ path: ".env" });

const url = process.env.DATABASE_URL!.replace(":6543/", ":5432/");
const sql = postgres(url);

async function main() {
  await sql.unsafe(
    `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "video_poster_url" text`
  );
  console.log("products.video_poster_url: ok");

  await sql.end();
  process.exit(0);
}

main().catch(async (err) => {
  console.error(err);
  try {
    await sql.end();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
