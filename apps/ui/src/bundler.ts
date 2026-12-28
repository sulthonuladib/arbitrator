import { readdir, rm } from "node:fs/promises";

import { $ } from "bun";

const DIST = "public/dist";

async function build_css() {
    await $`bunx -y tailwindcss -i ./assets/styles/styles.css -o ./public/css/styles.css --minify`;
}

async function bundle_dir(dirs: string) {
    const files = await readdir(dirs);

    const result = await Bun.build({
        entrypoints: files.map((file) => `${dirs}/${file}`),
        root: dirs,
        outdir: DIST,
        naming: "[name].js",
        target: "browser",
        // The compiled app doesn't read tsconfig.json, which names this for the
        // signal cards' JSX.
        jsx: { runtime: "automatic", importSource: "@kitajs/html" },
        // One IIFE per entry: these load as classic <script> tags, so top-level
        // names would otherwise share the global scope and collide.
        format: "iife",
        minify: true,
    });

    // Without this, a failed entry is only missing from `outputs` and the image
    // ships with a 404ing asset instead of failing the build.
    if (!result.success) {
        for (const log of result.logs) console.error(log);
        throw new Error(`Bundling ${dirs} failed`);
    }

    console.log(
        result.outputs
            .map(
                (output) => `${output.path.split("ui").pop()} | ${output.type}`,
            )
            .join("\n"),
        "\n",
    );
}

export async function bundleClientSideResources() {
    const start = Date.now();
    await rm(DIST, { recursive: true, force: true });
    await Promise.all([
        build_css(),
        bundle_dir("./assets/lib"),
        bundle_dir("./assets/scripts"),
    ]);
    const end = Date.now();
    console.log(`Bundling completed in ${end - start}ms`);
}
