// OpenTelemetry bootstrap: traces + metrics + logs over OTLP/gRPC to the node-local Datadog Agent.
// Endpoint, service name and resource attributes come from OTEL_* env vars set by the Helm chart.
//
// Request spans come from Next.js's built-in tracing (BaseServer.handleRequest, route handlers,
// rendering), which names each trace after its route, e.g. "GET /api/hello".
// @opentelemetry/instrumentation-http is deliberately NOT used: it wraps every request in an extra
// root span named only "GET" (no route), which hides the route in Datadog. Outgoing fetch() calls
// to the receivers are traced by @opentelemetry/instrumentation-undici instead.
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

// SamplingDecision values from @opentelemetry/sdk-trace (not a direct dependency).
const NOT_RECORD = 0;
const RECORD_AND_SAMPLED = 2;

// Static assets (JS/CSS chunks, images, fonts) would otherwise produce one trace per file.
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

const sdk = new NodeSDK({
	sampler: staticAssetSampler,
	traceExporter: new OTLPTraceExporter(),
	metricReaders: [
		new PeriodicExportingMetricReader({
			// Datadog expects delta temporality for counters/histograms.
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
