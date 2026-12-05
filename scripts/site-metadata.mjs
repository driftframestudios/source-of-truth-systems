import { origin } from "./documentation/manifest.mjs";

export function applicationOrigin(value) {
  if (value === undefined || value === "") return "";
  const canonical = origin(value);
  if (!canonical.startsWith("https://"))
    throw new Error("Set site.json.url to the published HTTPS application origin.");
  return canonical;
}

export function shareImage(value, canonical) {
  if (!value || !canonical) return "";
  const rootPath = value.startsWith("/") && !value.startsWith("//");
  if ((!rootPath && !value.startsWith("https://")) || value.includes("\\"))
    throw new Error("Set openGraph.image to a site-root path or an absolute HTTPS URL.");
  const image = new URL(value, canonical);
  if (image.protocol !== "https:" || image.username || image.password || image.hash)
    throw new Error("The share image needs a public HTTPS URL without credentials or a fragment.");
  return image.href;
}
