# OpenTelemetry with Datadog on Kubernetes: prerequisites

Applications are instrumented with OpenTelemetry and send traces, metrics and logs over OTLP to the Datadog Agent on their own node.

```
app (OTel SDK/agent) --OTLP--> Datadog Agent (same node) --> Datadog
```

This page covers what must be in place before you instrument an app: the Datadog Agent and the `geo` primary tag. Then follow the guide for your stack:

- [Java](opentelemetry-datadog-java.md)
- [Next.js](opentelemetry-datadog-nextjs.md) (server side, and optional browser RUM)

Each guide also covers what has been verified, how to check the data in Datadog, and troubleshooting.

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

Data **must go to the Agent on the same node**, or it can be assigned to the wrong host. The guides use the Agent Service:

| Method | App endpoint | Requirement |
|---|---|---|
| Agent Service (recommended) | `http://datadog-agent.<namespace>.svc.cluster.local:4317` | The Service has `internalTrafficPolicy: Local` |
| Node IP (alternative) | `http://$(NODE_IP):4317`, with `NODE_IP` set from `status.hostIP` | The OTLP port is exposed as a host port (`hostPortConfig` under `grpc`), and the cluster allows host ports |

Port 4317 is gRPC and 4318 is HTTP. **Production clusters only allow gRPC to the Agent**, so apps use 4317 with `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`. A mismatched port and protocol fails at connection time. Check that network policies allow the traffic.

Keep the `http://` scheme in the endpoint: with gRPC it means plaintext (no TLS), which is what the node-local Agent expects.

## 2. Geo as a primary tag

1. A primary tag must be a **host or container tag**. Setting `geo` in the app's resource attributes or `DD_TAGS` is not enough: in testing it was only searchable as `@geo`.
2. The platform team sets `geo:<geo>` as a host tag on the Agent (section 1).
3. The app's data must resolve to the Agent's hostname, often `<node>-<cluster>`:

| App sends | Datadog host | `geo` applies |
|---|---|---|
| `host.name` = pod name | the pod | No |
| `k8s.node.name`, no cluster name | `<node>` | No, if the Agent's host is `<node>-<cluster>` |
| Neither | the Agent's hostname | Yes |

4. An organization admin adds `geo` as an additional primary tag in **APM Settings**. Allow up to two hours.

## References

- [Hostname and tagging](https://docs.datadoghq.com/opentelemetry/config/hostname_tagging/)
- [OTel hostname mapping](https://docs.datadoghq.com/opentelemetry/mapping/hostname/)
- [Primary tags](https://docs.datadoghq.com/tracing/guide/setting_primary_tags_to_scope/)
