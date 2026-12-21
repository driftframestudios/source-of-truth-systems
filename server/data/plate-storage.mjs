import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

const checkout = realpathSync(resolve(import.meta.dirname, "../.."));
const starter = {
  provider: "aws",
  profile: "",
  region: "us-east-2",
  accountId: "",
  bucket: "",
  table: "",
};

function outsideCheckout(path) {
  const part = relative(checkout, path);
  return part === ".." || part.startsWith(".." + sep) || isAbsolute(part);
}

// Check both the requested path and its real parent before creating anything.
// A symlinked config directory must not place private names in the checkout.
function settingsPath(path, create) {
  if (typeof path !== "string" || !isAbsolute(path) || !outsideCheckout(path))
    throw new Error(
      "Use an absolute PLATE_STORAGE_CONFIG path outside the checkout.",
    );
  const directory = dirname(resolve(path));
  try {
    if (create) {
      let ancestor = directory;
      while (!existsSync(ancestor)) {
        if (dirname(ancestor) === ancestor) throw new Error();
        ancestor = dirname(ancestor);
      }
      if (!outsideCheckout(realpathSync(ancestor))) throw new Error();
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    const parent = realpathSync(directory);
    if (outsideCheckout(parent)) return join(parent, basename(path));
  } catch {
    // Filesystem errors may contain private paths.
  }
  throw new Error(
    "Check the settings directory outside the checkout. Run npm run aws:configure for a new file.",
  );
}

export function createPlateStorageConfig(path) {
  const file = settingsPath(path, true);
  try {
    writeFileSync(file, JSON.stringify(starter, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  } catch {
    throw new Error(
      "Could not create plate storage settings. Edit the existing file or check directory permissions.",
    );
  }
}

function readSettings(file) {
  let fd;
  try {
    if (!lstatSync(file).isFile()) throw new Error();
    fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size > 4096 ||
      (process.getuid &&
        (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    )
      throw new Error();
    return readFileSync(fd, "utf8");
  } catch {
    throw new Error(
      "Use a single owner-only settings file up to 4 KiB. Run npm run aws:configure to create one.",
    );
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function validBucket(name) {
  return (
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(name) &&
    !name.includes("..") &&
    !/^\d+\.\d+\.\d+\.\d+$/.test(name) &&
    !/^(xn--|sthree-|amzn-s3-demo-)/.test(name) &&
    !/(-s3alias|--ol-s3|\.mrap|--x-s3|--table-s3)$/.test(name)
  );
}

/** Callers must explicitly select a file. Catalog selection stays independent. */
export function readPlateStorageConfig(path) {
  if (path === undefined) return { provider: "disabled" };
  const text = readSettings(settingsPath(path, false));
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Check plate storage settings for valid JSON.");
  }
  const fields = Object.keys(starter);
  if (
    value &&
    typeof value === "object" &&
    Object.keys(value).length === fields.length &&
    fields.every(
      (key) => Object.hasOwn(value, key) && typeof value[key] === "string",
    ) &&
    // Every field is a scalar without colons. Reject duplicate names that
    // JSON.parse would otherwise silently replace with the last value.
    text.split(":").length === fields.length + 1 &&
    value.provider === "aws" &&
    /^[A-Za-z0-9_][A-Za-z0-9_.+@-]{0,127}$/.test(value.profile) &&
    /^[a-z]{2}(?:-[a-z]+){1,3}-\d{1,2}$/.test(value.region) &&
    /^\d{12}$/.test(value.accountId) &&
    validBucket(value.bucket) &&
    /^[A-Za-z0-9_.][A-Za-z0-9_.-]{2,254}$/.test(value.table)
  )
    return value;
  throw new Error(
    "Check provider, profile, region, accountId, bucket and table. Supply only these six strings and keep credentials in the AWS CLI.",
  );
}
