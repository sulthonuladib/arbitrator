/**
 * Entry of the compiled `arbitrator-receiver` executable (`build.ts`): one
 * binary, two roles, picked by flag. The supervisor re-runs this same
 * executable (`process.execPath`) as its workers instead of needing bun.
 *
 *   arbitrator-receiver                               supervisor (src/main.ts)
 *   arbitrator-receiver --worker --shard=<i>/<n>      worker     (src/index.ts)
 *
 * Workers are named through `argv0` (`arbitrator-receiver-worker`) so `ps`
 * tells them apart; Bun does not reflect `process.title` in `ps`.
 */
if (process.argv.includes("--worker")) await import("./index");
else await import("./main");
