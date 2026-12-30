import {
    BestPricesKey,
    OpportunityQuotesKey,
    OrderbooksKey,
} from "@arbitrator/contracts";
import { redis } from "bun";

const workers = navigator.hardwareConcurrency;

// Books are ephemeral per run: clearing the hashes before the shards start makes
// "no message yet" in analytics mean no book arrived since this receiver began.
await redis
    .del(OpportunityQuotesKey, OrderbooksKey, BestPricesKey)
    .catch(() => {});

const compiled = import.meta.path.startsWith("/$bunfs/");

const command = (shard: string) =>
    compiled
        ? [process.execPath, "--worker", shard]
        : ["bun", "run", "src/index.ts", shard];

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
