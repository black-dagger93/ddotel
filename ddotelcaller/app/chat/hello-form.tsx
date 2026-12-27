"use client";

import { useState } from "react";
import type { Target } from "@/lib/targets";

export default function HelloForm({ targets }: { targets: Target[] }) {
  const [selected, setSelected] = useState(targets[0]?.name ?? "");
  const [result, setResult] = useState("");
  const [loading, setLoading] = useState(false);

  async function callHello() {
    setLoading(true);
    setResult("");
    try {
      const res = await fetch("/api/hello", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: selected }),
      });
      const data = await res.json();
      setResult(
        data.error
          ? `Error: ${data.error} ${data.url ?? ""}`
          : `${data.status} from ${data.url}\n${data.body}`,
      );
    } catch {
      setResult("Error: could not reach the Next.js server");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-4 flex flex-col items-start gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-medium">Target</legend>
        {targets.map((t) => (
          <label key={t.name} className="flex items-center gap-2">
            <input
              type="radio"
              name="target"
              value={t.name}
              checked={selected === t.name}
              onChange={() => setSelected(t.name)}
            />
            <span>{t.name}</span>
            <span className="text-sm text-zinc-500">{t.url}</span>
          </label>
        ))}
      </fieldset>

      <button
        type="button"
        onClick={callHello}
        disabled={loading || !selected}
        className="rounded border px-4 py-2 disabled:opacity-50"
      >
        {loading ? "Calling..." : "Call /hello"}
      </button>

      {result && <pre className="whitespace-pre-wrap">{result}</pre>}
    </div>
  );
}
