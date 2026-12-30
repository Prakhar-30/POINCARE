/**
 * `indexer`: copies the pool's and the DCA contract's events into the database, every minute from
 * cron.sql. The only writer of trading history. Code and tests: packages/api. Settings: ../README.md
 */
import { indexer } from "../_shared/poincare.js";

Deno.serve(indexer(Deno.env.toObject()));
