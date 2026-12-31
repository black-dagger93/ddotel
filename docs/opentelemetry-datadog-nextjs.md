# OpenTelemetry with Datadog: Next.js

Before you start, the platform team must have set up the Datadog Agent, and you need to know how apps reach it. Both are in the [prerequisites](0-prereq-opentelemetry-datadog.md), along with how to use `geo` as a primary tag.

## What has been verified

| Part | Status |
|---|---|
| Next.js 16.4: traces, metrics, logs over OTLP/gRPC | Verified |
| Next.js over gRPC with a real Datadog Agent on Kubernetes, including `geo` | Verified |
| [Browser RUM](#browser-optional) | Not tested |

## Overview

Tested with Next.js 16.4 (Turbopack), `@opentelemetry/sdk-node` 0.301.2 and the OTLP/gRPC exporters 0.301.2. Reference app: `ddotelcaller`.

If the app already uses `dd-trace`, remove it first. Don't run two tracers.

Most of this guide is Next.js plumbing, not OpenTelemetry. The SDK setup in `instrumentation.node.ts` is ordinary OTel. The rest exists because Next.js bundles server code, and the gRPC exporter and the instrumentation hooks don't survive bundling.

## Install

```bash
npm install @opentelemetry/api @opentelemetry/sdk-node \
  @opentelemetry/sdk-metrics @opentelemetry/sdk-logs \
  @opentelemetry/exporter-trace-otlp-grpc \
  @opentelemetry/exporter-metrics-otlp-grpc \
  @opentelemetry/exporter-logs-otlp-grpc \
  @opentelemetry/instrumentation-undici \
  @opentelemetry/instrumentation-runtime-node
```

Keep `sdk-node` and the three OTLP exporters on the same version. The `instrumentation-*` packages have their own version numbers, so don't try to match those.

## `next.config.ts`

Keep the whole OTel/gRPC chain out of the bundle. Standalone tracing then copies each package into `.next/standalone/node_modules` whole.

```ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Bundling breaks the gRPC exporter: it loads @grpc/grpc-js via createRequire(<own file path>),
  // and the bundler bakes the build path into the chunk ("Cannot find module '@grpc/grpc-js'").
  serverExternalPackages: [
    "@opentelemetry/api",
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-metrics",
    "@opentelemetry/sdk-logs",
    "@opentelemetry/exporter-trace-otlp-grpc",
    "@opentelemetry/exporter-metrics-otlp-grpc",
    "@opentelemetry/exporter-logs-otlp-grpc",
    "@opentelemetry/otlp-grpc-exporter-base",
    "@opentelemetry/otlp-exporter-base",
    "@opentelemetry/instrumentation",
    "@opentelemetry/instrumentation-runtime-node",
    "@opentelemetry/instrumentation-undici",
    "@grpc/grpc-js",
    "@grpc/proto-loader",
    "require-in-the-middle",
    "import-in-the-middle",
  ],
};

export default nextConfig;
```

- **List the whole chain, not only the exporters.** If only some packages are external, the rest is bundled, and the external ones can't find it at runtime. For example, `@grpc/grpc-js` was copied without its code, or `@opentelemetry/core` without `dist/index.cjs`. Export then fails with **no error in the logs**.
- When you add an `@opentelemetry/*` package, add it here too.
- Set `outputFileTracingRoot` only in a monorepo, pointing at the folder with the shared `node_modules`. In a single-app repo it moves `server.js` deeper into `.next/standalone`, and the Dockerfile's `node server.js` no longer finds it.
- Keep only one config file. If both `next.config.js` and `next.config.ts` exist, Next.js uses the `.js` one.

## `instrumentation.ts`

In the project root, or in `src/` if the app uses `src/`.

```ts
export async function register() {
  // Without an OTLP endpoint, as in a normal local run, nothing is sent.
  // The OpenTelemetry Node SDK doesn't run on the edge runtime.
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    try {
      await import("./instrumentation.node");
    } catch (err) {
      // Without this, a broken build (e.g. an exporter missing from the image) drops all
      // telemetry with nothing in the pod logs
      console.error("[otel] failed to start, no telemetry will be sent", err);
    }
  }
}
```

## `instrumentation.node.ts`

```ts
import { Attributes, Context, DiagConsoleLogger, DiagLogLevel, SpanKind, diag, trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-grpc";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-grpc";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-grpc";
import { AggregationTemporality, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";

// Print export failures (e.g. Agent unreachable) to the pod logs. Without a logger the SDK
// drops them silently. OTEL_LOG_LEVEL=debug gives more detail.
diag.setLogger(new DiagConsoleLogger(), {
  logLevel: DiagLogLevel[(process.env.OTEL_LOG_LEVEL ?? "warn").toUpperCase() as keyof typeof DiagLogLevel] ?? DiagLogLevel.WARN,
});

// SamplingDecision values from @opentelemetry/sdk-trace (not a direct dependency)
const NOT_RECORD = 0;
const RECORD_AND_SAMPLED = 2;

// Static assets (JS/CSS chunks, images, fonts) would otherwise produce one trace per file
const IGNORED_PATH_PREFIXES = ["/_next/", "/favicon"];

// Parent-based: child spans follow their root; root spans are dropped for static asset paths.
// Next.js sets "http.target" on its root span at start, so the path is known when sampling.
const staticAssetSampler = {
  shouldSample(context: Context, _traceId: string, spanName: string, _kind: SpanKind, attributes: Attributes) {
    const parent = trace.getSpanContext(context);
    let sampled: boolean;
    if (parent) {
      sampled = (parent.traceFlags & 1) === 1;
    } else {
      const target = String(attributes["http.target"] ?? spanName.split(" ")[1] ?? "");
      sampled = !IGNORED_PATH_PREFIXES.some((p) => target.startsWith(p));
    }
    return sampled ? { decision: RECORD_AND_SAMPLED } : { decision: NOT_RECORD };
  },
  toString: () => "StaticAssetSampler",
};

// Endpoint, protocol, service name and resource attributes come from OTEL_* env vars
const sdk = new NodeSDK({
  sampler: staticAssetSampler,
  traceExporter: new OTLPTraceExporter(),
  metricReaders: [
    new PeriodicExportingMetricReader({
      // Datadog expects delta temporality for counters/histograms
      exporter: new OTLPMetricExporter({ temporalityPreference: AggregationTemporality.DELTA }),
      exportIntervalMillis: Number(process.env.OTEL_METRIC_EXPORT_INTERVAL ?? 15000),
      // Don't let a slow or stuck Agent hold an export for the 30s default
      exportTimeoutMillis: 3000,
    }),
  ],
  logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
  instrumentations: [new RuntimeNodeInstrumentation(), new UndiciInstrumentation()],
});

sdk.start();

// Best effort only: Next.js's own SIGTERM handler calls process.exit() right away, so the last
// few seconds of spans/metrics/logs may be dropped on pod shutdown.
const shutdown = () => {
  sdk.shutdown().catch((err) => console.error("[otel] shutdown failed", err));
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
```

Why these choices:

- **Incoming requests:** Next.js traces them itself and names each trace after its route, e.g. `GET /api/hello`. Don't add `@opentelemetry/instrumentation-http` or `auto-instrumentations-node`: they wrap every request in an extra root span named only `GET`, which hides the route in Datadog.
- **Outgoing `fetch()`:** `UndiciInstrumentation` creates the client spans and sends `traceparent`, so downstream services join the same trace. Set `NEXT_OTEL_FETCH_DISABLED=1` (see below) to avoid a second span from Next.js's own fetch tracing.
- **Sampler:** without it, every JS/CSS chunk and image request becomes its own trace.

## Logging

Only records emitted through the OTel Logs API are exported. `console.log` goes to stdout only. A small wrapper writes both, and the SDK attaches the current trace and span IDs:

```ts
import { logs, SeverityNumber } from "@opentelemetry/api";

function write(level: "INFO" | "ERROR", message: string) {
  console.log(JSON.stringify({ level, message }));
  logs.getLogger("<service>").emit({ severityNumber: SeverityNumber[level], severityText: level, body: message });
}
```

Since the records go over OTLP, don't also collect the container's stdout, or logs are duplicated.

## Dockerfile (runtime stage)

For an app at the repository root. Monorepos have a different standalone path.

```dockerfile
FROM node:<version>-alpine
WORKDIR /app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
USER 1000
CMD ["node", "server.js"]
```

To check an image, run `node -e 'require("@grpc/grpc-js")'` inside it. `Cannot find module` means the OTel/gRPC packages weren't copied whole.

## Deployment environment

Order matters: a variable must be defined before another references it with `$(...)`.

```yaml
env:
  - name: POD_UID
    valueFrom:
      fieldRef:
        fieldPath: metadata.uid
  - name: OTEL_SERVICE_NAME
    value: <service>
  - name: OTEL_EXPORTER_OTLP_ENDPOINT
    # <namespace> is where the Datadog Agent runs
    value: http://datadog-agent.<namespace>.svc.cluster.local:4317
  - name: OTEL_EXPORTER_OTLP_PROTOCOL
    value: grpc
  - name: OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE
    value: delta
  # Required for host tags such as geo: leave out the host detector so host.name isn't sent
  - name: OTEL_NODE_RESOURCE_DETECTORS
    value: env,process
  # Do not add k8s.node.name: it overrides the Agent's hostname
  - name: OTEL_RESOURCE_ATTRIBUTES
    value: deployment.environment.name=<env>,service.version=<image-tag>,k8s.pod.uid=$(POD_UID)
  # fetch() is traced by the undici instrumentation; avoid a duplicate span
  - name: NEXT_OTEL_FETCH_DISABLED
    value: "1"
  # Optional: SDK diagnostics in the pod logs (default warn)
  - name: OTEL_LOG_LEVEL
    value: warn
```

Don't set `OTEL_LOGS_EXPORTER`: the exporters are set in code.

Also set these pod labels, matching the values above:

```yaml
tags.datadoghq.com/env: <env>
tags.datadoghq.com/service: <service>
tags.datadoghq.com/version: "<image-tag>"
```

## Browser (optional)

Browser monitoring uses Datadog RUM, which is not OpenTelemetry. To connect browser requests to backend traces, configure `@datadog/browser-rum` to send W3C headers (option names are for recent major versions; check the docs for yours):

```ts
datadogRum.init({
  applicationId: "<id>",
  clientToken: "<client-token>",
  site: "datadoghq.eu",
  service: "<service>",
  env: "<env>",
  version: "<version>",
  allowedTracingUrls: [
    { match: "https://<your-api-host>", propagatorTypes: ["tracecontext"] },
  ],
});
```

Cross-origin APIs must allow the `traceparent` and `tracestate` headers in CORS.

## Verify

1. Deploy with a unique image tag and send requests.
2. In Trace Explorer, check a new trace: service, `env`, `version`, and a host that is the **node's** Agent hostname.
3. Search without `@`: `env:<env> service:<service> geo:<geo>`.
4. Open a log from the trace to confirm correlation.
5. Check the metrics and the `geo` selector in APM.

## Troubleshooting

| Symptom | Check |
|---|---|
| Nothing arrives | Endpoint, port and protocol match; network policy; OTLP enabled on the Agent |
| Traces but no logs | `DD_OTLP_CONFIG_LOGS_ENABLED`, `logCollection.enabled` |
| `@geo:x` works but `geo:x` doesn't | Compare the trace's host with the host in **Infrastructure** that has the tag |
| Geo filtering stopped after a change | `OTEL_NODE_RESOURCE_DETECTORS` still set; no `k8s.node.name`; new OTel version |
| Next.js sends nothing, no errors in the pod logs | `[otel] failed to start` in the logs; `node -e 'require("@grpc/grpc-js")'` inside the pod (`Cannot find module` means the package was bundled or partly copied: check `serverExternalPackages`); a stray `next.config.js` next to `next.config.ts` |
| Next.js logs `14 UNAVAILABLE` | Endpoint uses port 4317 and `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`; the Agent's gRPC receiver is enabled; network policy |
| Next.js: more detail needed | Set `OTEL_LOG_LEVEL=debug` on the pod |
