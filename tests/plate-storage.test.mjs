import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { readPlateStorageConfig } from "../server/data/plate-storage.mjs";
import { checkPlateStorage } from "../scripts/plate-storage.mjs";

const example = {
  provider: "aws",
  profile: "example-profile",
  region: "us-east-2",
  accountId: "123456789012",
  bucket: "example-plate-files",
  table: "ExampleReceipts",
};

function temporaryHome(t) {
  const home = mkdtempSync(join(tmpdir(), "plate-settings-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function cli(home, args, path) {
  const result = spawnSync(
    process.execPath,
    [resolve("scripts/plate-storage.mjs"), ...args],
    {
      encoding: "utf8",
      timeout: 5000,
      env: {
        HOME: home,
        USERPROFILE: home,
        PATH: home,
        DATABASE_PROVIDER: "postgres",
        ...(path === undefined ? {} : { PLATE_STORAGE_CONFIG: path }),
      },
    },
  );
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  for (const name of [
    home,
    example.profile,
    example.accountId,
    example.bucket,
    example.table,
    "private-marker",
  ])
    assert.ok(!output.includes(name));
  return { status: result.status, output };
}

test("opt-in setup creates a private, incomplete starter once and validates offline with an empty PATH", (t) => {
  const home = temporaryHome(t);
  const path = join(
    home,
    ".config",
    "source-of-truth-systems",
    "plate-storage.json",
  );
  assert.deepEqual(readPlateStorageConfig(), { provider: "disabled" });
  assert.equal(cli(home, ["configure"]).status, 0);
  if (process.getuid) assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    provider: "aws",
    profile: "",
    region: "us-east-2",
    accountId: "",
    bucket: "",
    table: "",
  });
  assert.equal(cli(home, ["check", "--offline"]).status, 1);
  writeFileSync(path, JSON.stringify(example));
  assert.equal(cli(home, ["configure"]).status, 1);
  assert.deepEqual(readPlateStorageConfig(path), example);
  const result = cli(home, ["check", "--offline"]);
  assert.equal(result.status, 0);
  assert.match(result.output, /local validation/);
  assert.equal(cli(home, ["check", "--unexpected"]).status, 1);
});

test("absolute overrides stay outside the checkout and reject links or shared files", (t) => {
  const home = temporaryHome(t);
  const path = join(home, "private-marker.json");
  assert.equal(cli(home, ["configure"], path).status, 0);
  writeFileSync(path, JSON.stringify(example));
  assert.equal(cli(home, ["check", "--offline"], path).status, 0);
  assert.throws(() => readPlateStorageConfig("relative.json"), /absolute/);
  assert.throws(
    () => readPlateStorageConfig(resolve("package.json")),
    /outside/,
  );
  if (process.getuid) {
    const alias = join(home, "checkout");
    symlinkSync(process.cwd(), alias);
    assert.throws(
      () => readPlateStorageConfig(join(alias, "package.json")),
      /outside/,
    );
    const link = join(home, "alias.json");
    symlinkSync(path, link);
    assert.throws(() => readPlateStorageConfig(link), /owner-only/);
    chmodSync(path, 0o640);
    assert.throws(() => readPlateStorageConfig(path), /owner-only/);
    chmodSync(path, 0o600);
    linkSync(path, join(home, "second.json"));
    assert.throws(() => readPlateStorageConfig(path), /owner-only/);
  }
});

test("settings accept only the six strings, reject secrets and keep errors free of supplied values", (t) => {
  const home = temporaryHome(t);
  const path = join(home, "private-marker.json");
  for (const patch of [
    { provider: "postgres" },
    { profile: "--debug" },
    { region: "region" },
    { accountId: 123456789012 },
    { accountId: "1234" },
    { bucket: "bad..name" },
    { bucket: "test--x-s3" },
    { bucket: "192.0.2.1" },
    { table: undefined },
    { table: "--no-sign-request" },
    { profile: ["other"] },
    { accessKey: "private-marker" },
    { secretAccessKey: "private-marker" },
    { endpoint: "private-marker" },
  ]) {
    writeFileSync(path, JSON.stringify({ ...example, ...patch }), {
      mode: 0o600,
    });
    assert.throws(() => readPlateStorageConfig(path), /only these six strings/);
  }
  assert.equal(cli(home, ["check", "--offline"], path).status, 1);
  for (const text of [
    "null",
    "[]",
    "{private-marker",
    " ".repeat(4097),
    '{"profile":"duplicate",' + JSON.stringify(example).slice(1),
  ]) {
    writeFileSync(path, text);
    assert.throws(
      () => readPlateStorageConfig(path),
      (error) => !error.message.includes("private-marker"),
    );
  }
});

function responses(region = "us-east-2", location = region) {
  return {
    "get-caller-identity": { Account: "123456789012" },
    "get-bucket-location": { LocationConstraint: location },
    "get-public-access-block": {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        IgnorePublicAcls: true,
        BlockPublicPolicy: true,
        RestrictPublicBuckets: true,
      },
    },
    "describe-table": {
      Table: {
        TableName: "ExampleReceipts",
        TableStatus: "ACTIVE",
        TableArn: `arn:aws:dynamodb:${region}:123456789012:table/ExampleReceipts`,
        KeySchema: [
          { AttributeName: "pk", KeyType: "HASH" },
          { AttributeName: "sk", KeyType: "RANGE" },
        ],
        AttributeDefinitions: [
          { AttributeName: "sk", AttributeType: "S" },
          { AttributeName: "pk", AttributeType: "S" },
        ],
      },
    },
  };
}

function fake(replies, calls = []) {
  return (file, args, options) => {
    calls.push({ file, args, options });
    if (args[0] === "--version") return "aws-cli/2.0.0";
    const reply = replies[args[1]];
    if (reply instanceof Error) throw reply;
    return JSON.stringify(reply);
  };
}

test("the optional stack supplies the checked storage contract and retains both resources", () => {
  const { Resources, Outputs } = JSON.parse(
    readFileSync("cloud/plate-storage/storage.json", "utf8"),
  );
  assert.deepEqual(Object.keys(Resources).sort(), ["Ledger", "Objects"]);
  const { Objects, Ledger } = Resources;
  assert.equal(Objects.Type, "AWS::S3::Bucket");
  assert.equal(Ledger.Type, "AWS::DynamoDB::Table");
  for (const resource of [Objects, Ledger]) {
    assert.equal(resource.DeletionPolicy, "Retain");
    assert.equal(resource.UpdateReplacePolicy, "Retain");
  }
  assert.deepEqual(Outputs.BucketName.Value, { Ref: "Objects" });
  assert.deepEqual(Outputs.TableName.Value, { Ref: "Ledger" });
  const replies = responses();
  replies["get-public-access-block"].PublicAccessBlockConfiguration =
    Objects.Properties.PublicAccessBlockConfiguration;
  const { AttributeDefinitions, KeySchema } = Ledger.Properties;
  Object.assign(replies["describe-table"].Table, {
    AttributeDefinitions,
    KeySchema,
  });
  checkPlateStorage(example, fake(replies));
});

test("the CLI reads metadata only, scoped to a named profile, region and expected owner", (t) => {
  const keys = [
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_PROFILE",
    "AWS_ENDPOINT_URL",
    "AWS_ENDPOINT_URL_S3",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
  ];
  for (const key of keys) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = "private-marker";
  }
  const calls = [];
  checkPlateStorage(example, fake(responses(), calls));
  const common = [
    "--profile",
    "example-profile",
    "--region",
    "us-east-2",
    "--output",
    "json",
    "--no-cli-pager",
    "--no-cli-auto-prompt",
  ];
  const bucket = [
    "--bucket",
    "example-plate-files",
    "--expected-bucket-owner",
    "123456789012",
  ];
  assert.deepEqual(
    calls.map((c) => c.args),
    [
      ["--version"],
      ["sts", "get-caller-identity", ...common],
      ["s3api", "get-bucket-location", ...bucket, ...common],
      ["s3api", "get-public-access-block", ...bucket, ...common],
      [
        "dynamodb",
        "describe-table",
        "--table-name",
        "ExampleReceipts",
        ...common,
      ],
    ],
  );
  for (const { file, options } of calls) {
    assert.equal(file, "aws");
    assert.ok(
      options.timeout > 0 &&
        options.timeout <= 15000 &&
        options.maxBuffer <= 131072,
    );
    assert.equal(options.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS, "true");
    for (const key of keys) assert.ok(!(key in options.env));
    assert.deepEqual(options.stdio, ["ignore", "pipe", "pipe"]);
  }
  for (const [region, location] of [
    ["us-east-1", null],
    ["eu-west-1", "EU"],
  ])
    checkPlateStorage(
      { ...example, region },
      fake(responses(region, location)),
    );
});

test("a mismatched caller stops before storage and provider diagnostics stay private", () => {
  assert.throws(
    () => checkPlateStorage(example, () => "aws-cli/1.0.0"),
    /CLI v2/,
  );
  for (const failure of [
    { Account: "999999999999" },
    new Error("private-marker"),
    undefined,
  ]) {
    const calls = [];
    assert.throws(
      () =>
        checkPlateStorage(
          example,
          fake({ "get-caller-identity": failure }, calls),
        ),
      {
        message: "Check the AWS profile, sign-in and expected caller account.",
      },
    );
    assert.deepEqual(
      calls.map((c) => c.args[0]),
      ["--version", "sts"],
    );
  }
});

test("an incorrect region or missing bucket protection stops before the table check", () => {
  const replies = responses();
  const block =
    replies["get-public-access-block"].PublicAccessBlockConfiguration;
  for (const flag of Object.keys(block)) {
    const calls = [];
    const altered = responses();
    altered["get-public-access-block"].PublicAccessBlockConfiguration[flag] =
      false;
    assert.throws(
      () => checkPlateStorage(example, fake(altered, calls)),
      /Block Public Access/,
    );
    assert.equal(calls.at(-1).args[1], "get-public-access-block");
  }
  assert.throws(
    () => checkPlateStorage(example, fake(responses("us-east-2", "us-west-2"))),
    /GetBucketLocation/,
  );
});

test("a table must be active in the selected account and region with string pk and sk", () => {
  for (const mutate of [
    (t) => (t.TableArn = t.TableArn.replace("123456789012", "999999999999")),
    (t) => (t.TableArn = t.TableArn.replace("us-east-2", "us-east-1")),
    (t) => (t.TableArn += "-other"),
    (t) => (t.TableName = "other"),
    (t) => (t.TableStatus = "CREATING"),
    (t) => t.KeySchema.pop(),
    (t) => (t.KeySchema[0].KeyType = "RANGE"),
    (t) => (t.AttributeDefinitions[1].AttributeType = "N"),
    (t) => (t.AttributeDefinitions[0].AttributeType = "B"),
  ]) {
    const replies = responses();
    mutate(replies["describe-table"].Table);
    assert.throws(
      () => checkPlateStorage(example, fake(replies)),
      /DescribeTable/,
    );
  }
});
