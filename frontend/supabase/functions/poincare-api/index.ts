/**
 * `poincare-api`: the public HTTP API. Read-only and keyless; every write comes back as an unsigned
 * transaction for the caller's own wallet. Code and tests: packages/api. Settings: ../README.md
 */
import { poincareApi } from "../_shared/poincare.js";

Deno.serve(poincareApi(Deno.env.toObject()));
