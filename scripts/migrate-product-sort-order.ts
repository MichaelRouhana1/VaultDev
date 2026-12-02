import "dotenv/config";
import { config } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local" });
config({ path: ".env" });

const url = process.env.DATABASE_URL!.replace(":6543/", ":5432/");
const sql = postgres(url);

async function main() {
  await sql.unsafe(
    `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "sort_order" integer`
  );
  console.log("products.sort_order: ok");

  await sql.unsafe(
    `CREATE INDEX IF NOT EXISTS "products_store_sort_order_idx" ON "products" USING btree ("store_type", "sort_order")`
  );
  console.log("products_store_sort_order_idx: ok");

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
