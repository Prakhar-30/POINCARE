/**
 * `explain`: the written pool report on the Analytics page. It reads its own figures and shares one
 * note between all visitors. Code and tests: packages/api. Settings: ../README.md
 */
import { explain } from "../_shared/poincare.js";

Deno.serve(explain(Deno.env.toObject()));
