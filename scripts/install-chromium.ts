import { join } from "node:path";

type BrowserDescriptor = {
  name: string;
  revision: string;
  browserVersion: string;
};

const textDecoder = new TextDecoder();
const mirror = Deno.env.get("CHROME_FOR_TESTING_DOWNLOAD_HOST") ??
  "https://npmmirror.com/mirrors/chrome-for-testing";

if (Deno.build.os !== "linux" || Deno.build.arch !== "x86_64") {
  throw new Error("This installer currently supports linux x86_64 only.");
}

const playwrightCoreDir = await findPlaywrightCoreDir();
const browsersJsonPath = join(playwrightCoreDir, "browsers.json");
const browsersJson = JSON.parse(await Deno.readTextFile(browsersJsonPath)) as {
  browsers: BrowserDescriptor[];
};
const chromium = browsersJson.browsers.find((browser) =>
  browser.name === "chromium"
);

if (!chromium) {
  throw new Error(`Chromium descriptor not found in ${browsersJsonPath}`);
}

const browserDir = join(
  playwrightCoreDir,
  ".local-browsers",
  `chromium-${chromium.revision}`,
);
const chromePath = join(browserDir, "chrome-linux64", "chrome");
const markerPath = join(browserDir, "INSTALLATION_COMPLETE");

if (await exists(chromePath) && await exists(markerPath)) {
  await printChromeVersion(chromePath, "Chromium already installed:");
  Deno.exit(0);
}

const tmpDir = Deno.env.get("TMPDIR") ?? "/tmp";
const zipPath = join(
  tmpDir,
  `playwright-chromium-${chromium.browserVersion}-linux64.zip`,
);
const url = joinUrl(
  mirror,
  chromium.browserVersion,
  "linux64",
  "chrome-linux64.zip",
);

if (!(await zipLooksValid(zipPath))) {
  console.log(`Downloading Chromium from ${url}`);
  await run("curl", [
    "-L",
    "--fail",
    "--continue-at",
    "-",
    "--retry",
    "5",
    "--retry-delay",
    "2",
    "--connect-timeout",
    "20",
    "--output",
    zipPath,
    url,
  ]);
}

await run("unzip", ["-tq", zipPath]);
await Deno.remove(browserDir, { recursive: true }).catch((error) => {
  if (!(error instanceof Deno.errors.NotFound)) {
    throw error;
  }
});
await Deno.mkdir(browserDir, { recursive: true });
await run("unzip", ["-q", zipPath, "-d", browserDir]);
await Deno.writeTextFile(markerPath, "");
await printChromeVersion(chromePath, "Chromium installed:");

async function findPlaywrightCoreDir(): Promise<string> {
  const denoModulesDir = join(Deno.cwd(), "node_modules", ".deno");
  const candidates: string[] = [];

  for await (const entry of Deno.readDir(denoModulesDir)) {
    if (entry.isDirectory && entry.name.startsWith("playwright-core@")) {
      candidates.push(
        join(denoModulesDir, entry.name, "node_modules", "playwright-core"),
      );
    }
  }

  candidates.sort();

  for (const candidate of candidates) {
    if (await exists(join(candidate, "browsers.json"))) {
      return candidate;
    }
  }

  throw new Error("Could not find playwright-core under node_modules/.deno.");
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return false;
    }
    throw error;
  }
}

async function zipLooksValid(path: string): Promise<boolean> {
  if (!(await exists(path))) {
    return false;
  }

  const output = await new Deno.Command("unzip", {
    args: ["-tq", path],
    stdout: "null",
    stderr: "null",
  }).output();

  return output.success;
}

async function run(command: string, args: string[]): Promise<void> {
  const status = await new Deno.Command(command, {
    args,
    stdout: "inherit",
    stderr: "inherit",
  }).spawn().status;

  if (!status.success) {
    throw new Error(`${command} ${args.join(" ")} failed with ${status.code}`);
  }
}

async function printChromeVersion(path: string, prefix: string): Promise<void> {
  const output = await new Deno.Command(path, {
    args: ["--version"],
    stdout: "piped",
    stderr: "piped",
  }).output();

  if (!output.success) {
    const stderr = textDecoder.decode(output.stderr).trim();
    throw new Error(stderr || `Failed to run ${path} --version`);
  }

  console.log(`${prefix} ${textDecoder.decode(output.stdout).trim()}`);
}

function joinUrl(...parts: string[]): string {
  return parts.map((part, index) => {
    if (index === 0) {
      return part.replace(/\/+$/, "");
    }
    return part.replace(/^\/+|\/+$/g, "");
  }).join("/");
}
