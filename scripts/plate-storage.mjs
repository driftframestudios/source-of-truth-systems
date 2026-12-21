import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createPlateStorageConfig,
  readPlateStorageConfig,
} from "../server/data/plate-storage.mjs";

// Allow named profiles and their local caches, without ambient credentials,
// role overrides, endpoint redirection or unrelated application secrets.
function cliEnvironment() {
  const env = {
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "true",
    AWS_EC2_METADATA_DISABLED: "true",
    AWS_MAX_ATTEMPTS: "1",
  };
  for (const key of [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "AWS_CONFIG_FILE",
    "AWS_SHARED_CREDENTIALS_FILE",
    "AWS_CA_BUNDLE",
    "HTTPS_PROXY",
    "NO_PROXY",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function matchesTable(table, { accountId, region, table: name }) {
  const partition = region.startsWith("cn-")
    ? "aws-cn"
    : region.startsWith("us-gov-")
      ? "aws-us-gov"
      : "aws";
  const definitions = table?.AttributeDefinitions;
  const schema = table?.KeySchema;
  return (
    table?.TableStatus === "ACTIVE" &&
    table.TableName === name &&
    table.TableArn ===
      `arn:${partition}:dynamodb:${region}:${accountId}:table/${name}` &&
    Array.isArray(schema) &&
    schema.length === 2 &&
    Array.isArray(definitions) &&
    [
      ["pk", "HASH"],
      ["sk", "RANGE"],
    ].every(
      ([name, kind]) =>
        schema.some(
          (key) => key.AttributeName === name && key.KeyType === kind,
        ) &&
        definitions.some(
          (field) =>
            field.AttributeName === name && field.AttributeType === "S",
        ),
    )
  );
}

export function checkPlateStorage(config, execute = execFileSync) {
  const { profile, region, accountId, bucket, table } = config;
  const options = {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15000,
    killSignal: "SIGKILL",
    maxBuffer: 128 * 1024,
    env: cliEnvironment(),
  };
  function read(...args) {
    return JSON.parse(
      execute(
        "aws",
        [
          ...args,
          "--profile",
          profile,
          "--region",
          region,
          "--output",
          "json",
          "--no-cli-pager",
          "--no-cli-auto-prompt",
        ],
        options,
      ),
    );
  }

  // Never surface command arguments, raw CLI output or provider errors.
  let message = "Install AWS CLI v2 and make aws available on PATH.";
  try {
    if (!/^aws-cli\/2\./.test(execute("aws", ["--version"], options)))
      throw new Error();
    message = "Check the AWS profile, sign-in and expected caller account.";
    if (read("sts", "get-caller-identity").Account !== accountId)
      throw new Error();

    const target = ["--bucket", bucket, "--expected-bucket-owner", accountId];
    message = "Check the S3 bucket owner, region and GetBucketLocation access.";
    const location = read(
      "s3api",
      "get-bucket-location",
      ...target,
    ).LocationConstraint;
    const actual =
      location === null
        ? "us-east-1"
        : location === "EU"
          ? "eu-west-1"
          : location;
    if (actual !== region) throw new Error();

    message =
      "Check GetBucketPublicAccessBlock access and all four bucket-level S3 Block Public Access settings.";
    const block = read(
      "s3api",
      "get-public-access-block",
      ...target,
    ).PublicAccessBlockConfiguration;
    if (
      ![
        "BlockPublicAcls",
        "IgnorePublicAcls",
        "BlockPublicPolicy",
        "RestrictPublicBuckets",
      ].every((key) => block[key] === true)
    )
      throw new Error();

    message =
      "Check DescribeTable access and the active DynamoDB table, account, region and string pk/sk keys.";
    if (
      !matchesTable(
        read("dynamodb", "describe-table", "--table-name", table).Table,
        config,
      )
    )
      throw new Error();
  } catch {
    throw new Error(message);
  }
}

function run(args) {
  const path =
    process.env.PLATE_STORAGE_CONFIG ??
    join(homedir(), ".config", "source-of-truth-systems", "plate-storage.json");
  if (args.length === 1 && args[0] === "configure") {
    createPlateStorageConfig(path);
    return "Created plate storage settings. Fill in profile, accountId, bucket and table, then run npm run aws:check -- --offline.";
  }
  if (
    args[0] !== "check" ||
    args.length > 2 ||
    (args.length === 2 && args[1] !== "--offline")
  )
    throw new Error(
      "Use npm run aws:configure, npm run aws:check -- --offline or npm run aws:check.",
    );
  const config = readPlateStorageConfig(path);
  if (args[1] === "--offline")
    return "Plate storage settings passed local validation. AWS was not contacted.";
  checkPlateStorage(config);
  return "Checked the caller account, S3 location and public access blocks, and active DynamoDB table keys.";
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    console.log(run(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
