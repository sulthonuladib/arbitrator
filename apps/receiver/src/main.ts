/**
 * Receiver supervisor (`index.ts` is the worker): one worker per CPU, each
 * owning the exchanges whose slug hashes to its shard (`--shard=<i>/<n>`).
 * Workers never compete for a queue, so they never write the same quote; with
 * more CPUs than exchanges some shards simply stay idle.
 */
const workers = navigator.hardwareConcurrency;

// From source, run the source worker through bun; compiled (`src/bin.ts`),
// re-run this same executable as the worker: the image ships no bun.
// A compiled executable (plain or `--aot`) runs its modules from Bun's embedded
// filesystem; `--aot` keeps the `.ts` names, so the suffix proves nothing.
const compiled = import.meta.path.startsWith("/$bunfs/");

const command = (shard: string) =>
    compiled
        ? [process.execPath, "--worker", shard]
        : ["bun", "run", "src/index.ts", shard];

// Compiled workers show as `arbitrator-receiver-worker --worker
// --shard=<i>/<n>` in `ps`. A `bun` child keeps its own name: bun changes
// behaviour by argv0 (`bunx`, `node`).
const naming = compiled ? { argv0: "arbitrator-receiver-worker" } : {};

const children: Bun.Subprocess[] = [];

for (let index = 0; index < workers; index++) {
    children.push(
        Bun.spawn({
            cmd: command(`--shard=${index}/${workers}`),
            ...naming,
            stdout: "inherit",
            stderr: "inherit",
            stdin: "inherit",
        }),
    );
}

/**
 * on parent exit code (SIGTERM etc),
 */
function kill() {
    for (const child of children) {
        child.kill();
    }
}

function shutdown() {
    kill();
    process.exit(0);
}

process.on("SIGINT", shutdown);

process.on("SIGTERM", shutdown);

process.on("exit", kill);
