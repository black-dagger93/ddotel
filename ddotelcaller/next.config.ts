import type { NextConfig } from "next";

const nextConfig: NextConfig = {
	// Self-contained server build, used by the Dockerfile
	output: "standalone",
	// Keep OTel/gRPC out of the bundle; standalone tracing copies them into node_modules.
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
	experimental: {
		agentFeedback: true,
	},
	cacheComponents: true,
	partialPrefetching: true,
	turbopack: {
		rules: {
			"*.css": {
				loaders: ["@tailwindcss/turbopack"],
				as: "*.css",
			},
		},
	},
};

export default nextConfig;
