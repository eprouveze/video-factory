import { isAbsolute, relative, resolve } from "node:path";

// Project-relative path of an image an adapter just wrote. An adapter may correct the
// extension to match the real bytes (.png requested, JPEG returned), so the path it reports
// is the truth; `requested` is kept only when it reports nothing usable inside the project.
export function producedAsset(projDir, reported, requested) {
  if (!reported) return requested;
  const rel = relative(projDir, resolve(reported));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return requested;
  return rel.split("\\").join("/");
}
