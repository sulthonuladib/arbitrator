import * as fs from "node:fs/promises";

const appsDir = "apps";
const packagesDir = "packages";

type PackageJSON = {
    name: string;
    version: string;
};

/** Every workspace `package.json` names itself; that is all this reads. */
function isPackageJson(value: unknown): value is PackageJSON {
    return (
        typeof value === "object" &&
        value !== null &&
        "name" in value &&
        typeof value.name === "string"
    );
}

async function readPackageJson(path: string): Promise<PackageJSON> {
    const json = await Bun.file(path).json();

    if (!isPackageJson(json)) throw new Error(`${path} has no name`);

    return json;
}

async function main() {
    const apps = await fs.readdir(appsDir);
    const packages = await fs.readdir(packagesDir);

    console.log("\napps:");

    for (const app of apps) {
        const packageJson = await readPackageJson(
            `${appsDir}/${app}/package.json`,
        );

        console.log(packageJson.name);
    }

    console.log("\npackages:");

    for (const packageName of packages) {
        const packageJson = await readPackageJson(
            `${packagesDir}/${packageName}/package.json`,
        );

        console.log(packageJson.name);
    }
}

main();
