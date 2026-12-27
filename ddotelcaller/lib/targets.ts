export type Target = { name: string; url: string };

const DEFAULT_TARGETS = "local=http://localhost:8080";

// Server only. Read on every call, so the value comes from the running
// environment, not from the build.
// Format: API_TARGETS="name=baseUrl,name=baseUrl"
export function getTargets(): Target[] {
  return (process.env.API_TARGETS || DEFAULT_TARGETS)
    .split(",")
    .flatMap((entry) => {
      const [name, ...rest] = entry.split("=");
      const url = rest.join("=").trim().replace(/\/+$/, "");
      return name.trim() && url ? [{ name: name.trim(), url }] : [];
    });
}
