/**
 * `dca-keeper`: fills due DCA slices, every minute from cron.sql. The only function that holds a
 * key, and that key can only trigger fills the contract itself allows. Code and tests: packages/api.
 * Settings: ../README.md
 */
import { dcaKeeper } from "../_shared/poincare.js";

Deno.serve(dcaKeeper(Deno.env.toObject()));
