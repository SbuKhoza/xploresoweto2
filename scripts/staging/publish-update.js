"use strict"

const { execFileSync } = require("child_process")
const fs = require("fs")
const path = require("path")
const readline = require("readline")
const { varsFor } = require("../lib/envVars")

const root = path.resolve(__dirname, "../..")
process.chdir(root)

function fail(message) {
  console.error("BLOCKED: " + message)
  process.exit(1)
}

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8"
  }).trim()
}

const branch = git(["branch", "--show-current"])

if (!branch.startsWith("staging/")) {
  fail("Updates must originate from a staging branch.")
}

if (git(["status", "--porcelain"])) {
  fail("Commit your changes before publishing.")
}

const baselineTag = "staging-ota-runtime-1"
let baseline

try {
  baseline = git(["rev-parse", "--verify", baselineTag + "^{commit}"])
} catch {
  fail("No verified OTA-enabled APK baseline exists yet.")
}

try {
  git(["merge-base", "--is-ancestor", baseline, "HEAD"])
} catch {
  fail("The verified APK baseline is not an ancestor of HEAD.")
}

const changed = git([
  "diff", "--name-only", baseline, "HEAD"
]).split(/\r?\n/).filter(Boolean)

const nativeChanges = changed.filter(file =>
  /^(android\/|ios\/|plugins\/|patches\/)/.test(file) ||
  /^(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|app\.json|app\.config\..+|eas\.json|metro\.config\..+|babel\.config\..+|react-native\.config\..+)$/.test(file)
)

if (nativeChanges.length) {
  fail("Potentially incompatible changes:\n" +
    nativeChanges.join("\n") +
    "\nReview native compatibility and build a new APK if required.")
}

const app = require("../../app.json").expo
const eas = require("../../eas.json")

if (
  app.runtimeVersion !== "staging-1" ||
  app.extra?.eas?.projectId !==
    "9ca91ae0-7d47-40c4-8299-80b8595e5f27" ||
  app.updates?.url !==
    "https://u.expo.dev/9ca91ae0-7d47-40c4-8299-80b8595e5f27" ||
  eas.build.staging.channel !== "staging"
) {
  fail("Unexpected OTA configuration.")
}

const env = { ...process.env }

for (const key of Object.keys(env)) {
  if (key.startsWith("EXPO_PUBLIC_")) delete env[key]
}

Object.assign(env, varsFor("staging"))
env.EXPO_NO_DOTENV = "1"

if (
  env.EXPO_PUBLIC_APP_ENV !== "staging" ||
  env.EXPO_PUBLIC_FIREBASE_PROJECT_ID !== "xploresoweto-staging" ||
  env.EXPO_PUBLIC_AI_ASSISTANT !== "true"
) {
  fail("Staging environment validation failed.")
}

const message = process.argv.slice(2).join(" ").trim()

if (!message) {
  fail("Provide an update description.")
}

console.log("OTA preflight passed.")
console.log("Branch: " + branch)
console.log("Runtime: staging-1")
console.log("Channel: staging")
console.log("Firebase: xploresoweto-staging")
console.log("Platform: Android")
console.log("Message: " + message)

const os = require("os")

function runNode(cli, args, options = {}) {
  execFileSync(process.execPath, [cli, ...args], {
    cwd: root,
    env,
    stdio: "inherit",
    ...options
  })
}

function resolveEasCli() {
  const candidates = []

  try {
    candidates.push(require.resolve("eas-cli/package.json"))
  } catch {}

  const locations = execFileSync("where.exe", ["eas.cmd"], {
    encoding: "utf8"
  }).trim().split(/\r?\n/)

  for (const location of locations) {
    candidates.push(path.join(
      path.dirname(location),
      "node_modules",
      "eas-cli",
      "package.json"
    ))
  }

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue

    const pkg = JSON.parse(fs.readFileSync(candidate, "utf8"))
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.eas

    if (bin) {
      const cli = path.resolve(path.dirname(candidate), bin)
      if (fs.existsSync(cli)) return cli
    }
  }

  throw new Error("Unable to locate the installed EAS CLI.")
}

async function publish() {
  let outputDir

  try {
    const head = git(["rev-parse", "HEAD"])

    git(["fetch", "origin", branch])

    if (head !== git(["rev-parse", "FETCH_HEAD"])) {
      fail("Push your committed changes to GitHub first.")
    }

    const easCli = resolveEasCli()
    const expoCli = require.resolve("expo/bin/cli")

    runNode(easCli, ["channel:view", "staging"])

    outputDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "xploresoweto-ota-")
    )

    console.log("\nExporting Android staging bundle...")

    runNode(expoCli, [
      "export",
      "--platform", "android",
      "--output-dir", outputDir
    ])

    const metadataPath = path.join(outputDir, "metadata.json")

    if (!fs.existsSync(metadataPath)) {
      throw new Error("Export metadata is missing.")
    }

    const metadata = JSON.parse(
      fs.readFileSync(metadataPath, "utf8")
    )

    const bundle = metadata.fileMetadata?.android?.bundle

    if (!bundle || !fs.existsSync(path.join(outputDir, bundle))) {
      throw new Error("Android export bundle is missing.")
    }

    if (git(["status", "--porcelain"])) {
      throw new Error("Working tree changed during export.")
    }

    if (git(["rev-parse", "HEAD"]) !== head) {
      throw new Error("Git commit changed during export.")
    }

    console.log("\nAndroid staging export completed.")
    console.log("Commit: " + head)
    console.log("Runtime: staging-1")
    console.log("Channel: staging")
    console.log("Firebase: xploresoweto-staging")

    if (process.env.XS_OTA_DRY_RUN === "1") {
      console.log("\nDRY RUN PASSED. Nothing published.")
      return
    }

    console.log("\nVerify that the channel above points only to staging.")
    console.log("This update will be offered to compatible staging APKs.")

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    })

    const answer = await new Promise(resolve => {
      rl.question(
        'Type PUBLISH STAGING to continue: ',
        resolve
      )
    })

    rl.close()

    if (answer !== "PUBLISH STAGING") {
      console.log("Publishing cancelled.")
      return
    }

    if (
      git(["status", "--porcelain"]) ||
      git(["rev-parse", "HEAD"]) !== head
    ) {
      throw new Error("Repository changed before publishing.")
    }

    runNode(easCli, [
      "update",
      "--channel", "staging",
      "--platform", "android",
      "--environment", "preview",
      "--skip-bundler",
      "--input-dir", outputDir,
      "--message", message,
      "--non-interactive"
    ])

    console.log("\nSTAGING OTA UPDATE PUBLISHED.")
    console.log("Verify delivery on the OTA-enabled APK.")

  } catch (error) {
    console.error("\nOTA operation failed: " + error.message)
    console.error("Check EAS update history before retrying a publish.")
    process.exitCode = 1
  } finally {
    if (outputDir) {
      fs.rmSync(outputDir, {
        recursive: true,
        force: true
      })
    }
  }
}

publish()