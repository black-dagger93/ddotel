# OpenTelemetry with Datadog: Java and Next.js on Kubernetes

Applications are instrumented with OpenTelemetry and send traces, metrics and logs over OTLP to the Datadog Agent on their own node.

```
app (OTel SDK/agent) --OTLP--> Datadog Agent (same node) --> Datadog
```

## What has been verified

| Part | Status |
|---|---|
| Java: traces, metrics, logs through Agent OTLP on a test cluster (Spring Boot 4.2, Java 25) | Verified |
| `geo` host tag and primary tag filtering with the Java setup | Verified |
| Next.js 16.4: traces, metrics, logs over OTLP/gRPC | Verified locally only: the standalone build loads the exporters and sends to a closed port, and the export errors appear in the logs |
| Next.js over gRPC with a real Datadog Agent, including `geo` | Not tested |
| Browser RUM section | Not tested |

## 1. Datadog Agent (platform team)

Using the Datadog Operator:

```yaml
apiVersion: datadoghq.com/v2alpha1
kind: DatadogAgent
metadata:
  name: datadog
spec:
  global:
    clusterName: <cluster-name>
    site: datadoghq.eu
    tags:
      - geo:<geo>              # host tag, used as an APM primary tag
    credentials:
      apiSecret:
        secretName: datadog-secret
        keyName: api-key
  override:
    nodeAgent:
      env:
        - name: DD_OTLP_CONFIG_LOGS_ENABLED   # accept OTLP logs
          value: "true"
  features:
    logCollection:
      enabled: true
      containerCollectAll: false
    otlp:
      receiver:
        protocols:
          grpc:
            enabled: true      # 4317
          http:
            enabled: true      # 4318
```

### How apps reach the Agent

Data **must go to the Agent on the same node**, or it can be assigned to the wrong host. Use one of:

| Method | App endpoint | Requirement |
|---|---|---|
| Node IP | `http://$(NODE_IP):4317` | The OTLP port is exposed as a host port (`hostPortConfig` under each protocol) |
| Agent Service | `http://datadog-agent.<namespace>.svc.cluster.local:4317` | The Service has `internalTrafficPolicy: Local` |

Port 4317 is gRPC and 4318 is HTTP. **Production clusters only allow gRPC to the Agent**, so apps use 4317 with `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`. A mismatched port and protocol fails at connection time. Check that network policies allow the traffic.

Keep the `http://` scheme in the endpoint: with gRPC it means plaintext (no TLS), which is what the node-local Agent expects.

## 2. Java

No code changes are needed for traces, metrics or logs from supported libraries (Spring MVC, `RestClient`, Logback and others).

### Dockerfile

```dockerfile
# Build natively; the jar runs on any architecture
FROM --platform=$BUILDPLATFORM eclipse-temurin:25-jdk AS build
WORKDIR /app
COPY .mvn .mvn
COPY mvnw pom.xml ./
COPY src src
RUN ./mvnw -B -q package -DskipTests

FROM eclipse-temurin:25-jre
WORKDIR /app
ARG OTEL_AGENT_VERSION=2.34.0
ADD --chmod=644 https://github.com/open-telemetry/opentelemetry-java-instrumentation/releases/download/v${OTEL_AGENT_VERSION}/opentelemetry-javaagent.jar opentelemetry-javaagent.jar
COPY --from=build /app/target/*.jar app.jar
USER 1000
ENTRYPOINT ["java", "-javaagent:/app/opentelemetry-javaagent.jar", "-jar", "app.jar"]
```

Pin the agent version, and verify its checksum for production builds.

### Deployment environment

Order matters: a variable must be defined before another references it with `$(...)`.

```yaml
env:
  - name: NODE_IP
    valueFrom:
      fieldRef:
        fieldPath: status.hostIP
  - name: POD_UID
    valueFrom:
      fieldRef:
        fieldPath: metadata.uid
  - name: OTEL_SERVICE_NAME
    value: <service>
  - name: OTEL_EXPORTER_OTLP_ENDPOINT
    value: http://$(NODE_IP):4317
  - name: OTEL_EXPORTER_OTLP_PROTOCOL
    value: grpc
  - name: OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE
    value: delta
  # Traces and metrics default to "otlp"; logs set explicitly for clarity
  - name: OTEL_LOGS_EXPORTER
    value: otlp
  # Required for host tags such as geo: don't report the pod name as host.name
  - name: OTEL_JAVA_DISABLED_RESOURCE_PROVIDERS
    value: io.opentelemetry.instrumentation.resources.HostResourceProvider
  # Do not add k8s.node.name: it overrides the Agent's hostname
  - name: OTEL_RESOURCE_ATTRIBUTES
    value: deployment.environment.name=<env>,service.version=<image-tag>,k8s.pod.uid=$(POD_UID)
```

Also set these pod labels, matching the values above:

```yaml
tags.datadoghq.com/env: <env>
tags.datadoghq.com/service: <service>
tags.datadoghq.com/version: "<image-tag>"
```

### Health probes (Spring Boot)

Add `spring-boot-starter-actuator` and probe `/actuator/health/liveness` and `/actuator/health/readiness`. To hide probe traces in searches: `!resource_name:"GET /actuator/health/**"`.

### Logs

The Java agent exports Logback and Log4j logs over OTLP with trace context, so logs link to traces. For readable JSON in `kubectl logs` (optional):

```properties
logging.structured.format.console=logstash
```

If you collect stdout instead, set `OTEL_LOGS_EXPORTER=none` and add the pod annotation `ad.datadoghq.com/<container>.logs: '[{"source":"java","service":"<service>"}]'`. Don't do both, or logs are duplicated.

## 3. Next.js (server side)

Tested with Next.js 16.4 (Turbopack), `@opentelemetry/sdk-node` 0.301.2 and the OTLP/gRPC exporters 0.301.2. Reference app: `ddotelcaller`.

If the app already uses `dd-trace`, remove it first. Don't run two tracers.

Most of this section is Next.js plumbing, not OpenTelemetry. The SDK setup in `instrumentation.node.ts` is ordinary OTel. The rest exists because Next.js bundles server code, and the gRPC exporter and the instrumentation hooks don't survive bundling.

### Install

```bash
npm install @opentelemetry/api @opentelemetry/sdk-node \
  @opentelemetry/sdk-metrics @opentelemetry/sdk-logs \
  @opentelemetry/exporter-trace-otlp-grpc \
  @opentelemetry/exporter-metrics-otlp-grpc \
  @opentelemetry/exporter-logs-otlp-grpc \
  @opentelemetry/instrumentation-undici \
  @opentelemetry/instrumentation-runtime-node
```

Use the same version for all `0.x` OTel packages.

### `next.config.ts`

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

### `instrumentation.ts`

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

### `instrumentation.node.ts`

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

### Logging

Only records emitted through the OTel Logs API are exported. `console.log` goes to stdout only. A small wrapper writes both, and the SDK attaches the current trace and span IDs:

```ts
import { logs, SeverityNumber } from "@opentelemetry/api";

function write(level: "INFO" | "ERROR", message: string) {
  console.log(JSON.stringify({ level, message }));
  logs.getLogger("<service>").emit({ severityNumber: SeverityNumber[level], severityText: level, body: message });
}
```

Since the records go over OTLP, don't also collect the container's stdout, or logs are duplicated.

### Dockerfile (runtime stage)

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

### Deployment environment

Use the Java block above, with these differences:

- Replace `OTEL_JAVA_DISABLED_RESOURCE_PROVIDERS` with:
  ```yaml
  # Same purpose: leave out the host detector so host.name isn't sent
  - name: OTEL_NODE_RESOURCE_DETECTORS
    value: env,process
  ```
- Leave out `OTEL_LOGS_EXPORTER`: the exporters are set in code.
- Add:
  ```yaml
  # fetch() is traced by the undici instrumentation; avoid a duplicate span
  - name: NEXT_OTEL_FETCH_DISABLED
    value: "1"
  # Optional: SDK diagnostics in the pod logs (default warn)
  - name: OTEL_LOG_LEVEL
    value: warn
  ```

Locally, limiting the detectors removed `host.name` while traces, metrics and logs were still sent. Verify the resulting host and `geo` tag in Datadog.

## 4. Next.js browser (optional)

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

## 5. Geo as a primary tag

1. A primary tag must be a **host or container tag**. Setting `geo` in the app's resource attributes or `DD_TAGS` is not enough: in testing it was only searchable as `@geo`.
2. The platform team sets `geo:<geo>` as a host tag on the Agent (section 1).
3. The app's data must resolve to the Agent's hostname, often `<node>-<cluster>`:

| App sends | Datadog host | `geo` applies |
|---|---|---|
| `host.name` = pod name | the pod | No |
| `k8s.node.name`, no cluster name | `<node>` | No, if the Agent's host is `<node>-<cluster>` |
| Neither | the Agent's hostname | Yes |

4. An organization admin adds `geo` as an additional primary tag in **APM Settings**. Allow up to two hours.

## 6. Verify

1. Deploy with a unique image tag and send requests.
2. In Trace Explorer, check a new trace: service, `env`, `version`, and a host that is the **node's** Agent hostname.
3. Search without `@`: `env:<env> service:<service> geo:<geo>`.
4. Open a log from the trace to confirm correlation.
5. Check the metrics and the `geo` selector in APM.

## 7. Troubleshooting

| Symptom | Check |
|---|---|
| Nothing arrives | Endpoint, port and protocol match; network policy; OTLP enabled on the Agent |
| Traces but no logs | `DD_OTLP_CONFIG_LOGS_ENABLED`, `logCollection.enabled`, `OTEL_LOGS_EXPORTER=otlp` |
| `@geo:x` works but `geo:x` doesn't | Compare the trace's host with the host in **Infrastructure** that has the tag |
| Geo filtering stopped after a change | Host detector setting still present; no `k8s.node.name`; new OTel version |
| Next.js sends nothing, no errors in the pod logs | `[otel] failed to start` in the logs; `node -e 'require("@grpc/grpc-js")'` inside the pod (`Cannot find module` means the package was bundled or partly copied: check `serverExternalPackages`); a stray `next.config.js` next to `next.config.ts` |
| Next.js logs `14 UNAVAILABLE` | Endpoint uses port 4317 and `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`; the Agent's gRPC receiver is enabled; network policy |
| Next.js: more detail needed | Set `OTEL_LOG_LEVEL=debug` on the pod |

## References

- [Hostname and tagging](https://docs.datadoghq.com/opentelemetry/config/hostname_tagging/)
- [OTel hostname mapping](https://docs.datadoghq.com/opentelemetry/mapping/hostname/)
- [Primary tags](https://docs.datadoghq.com/tracing/guide/setting_primary_tags_to_scope/)
