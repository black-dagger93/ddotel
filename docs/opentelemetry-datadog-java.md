# OpenTelemetry with Datadog: Java

Before you start, the platform team must have set up the Datadog Agent, and you need to know how apps reach it. Both are in the [prerequisites](0-prereq-opentelemetry-datadog.md), along with how to use `geo` as a primary tag.

## What has been verified

| Part | Status |
|---|---|
| Java: traces, metrics, logs through Agent OTLP on a test cluster (Spring Boot 4.2, Java 25) | Verified over HTTP. The sample apps use HTTP on 4318; use gRPC on 4317 where only gRPC is allowed, such as production |
| `geo` host tag and primary tag filtering with the Java setup | Verified |

## Setup

No code changes are needed for traces, metrics or logs from supported libraries (Spring MVC, `RestClient`, Logback and others).

## Dockerfile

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

## Health probes (Spring Boot)

Add `spring-boot-starter-actuator` and probe `/actuator/health/liveness` and `/actuator/health/readiness`. To hide probe traces in searches: `!resource_name:"GET /actuator/health/**"`.

## Logs

The Java agent exports Logback and Log4j logs over OTLP with trace context, so logs link to traces. For readable JSON in `kubectl logs` (optional):

```properties
logging.structured.format.console=logstash
```

If you collect stdout instead, set `OTEL_LOGS_EXPORTER=none` and add the pod annotation `ad.datadoghq.com/<container>.logs: '[{"source":"java","service":"<service>"}]'`. Don't do both, or logs are duplicated.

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
| Traces but no logs | `DD_OTLP_CONFIG_LOGS_ENABLED`, `logCollection.enabled`, `OTEL_LOGS_EXPORTER=otlp` |
| `@geo:x` works but `geo:x` doesn't | Compare the trace's host with the host in **Infrastructure** that has the tag |
| Geo filtering stopped after a change | `OTEL_JAVA_DISABLED_RESOURCE_PROVIDERS` still set; no `k8s.node.name`; new OTel version |
