if (process.argv.includes("--worker")) await import("./index");
else await import("./main");
