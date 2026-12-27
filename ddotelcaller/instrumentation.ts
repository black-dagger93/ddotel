export async function register() {
  // Without an OTLP endpoint, as in a normal local run, nothing is sent.
  // The OpenTelemetry Node SDK doesn't run on the edge runtime.
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT
  ) {
    try {
      await import("./instrumentation.node");
    } catch (err) {
      // Without this, a broken build (e.g. an exporter missing from the image) drops all
      // telemetry with nothing in the pod logs
      console.error("[otel] failed to start, no telemetry will be sent", err);
    }
  }
}
