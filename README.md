# DemoShop

DemoShop is a local ecommerce application for testing PROHORI.AI. It uses Express, Node’s built-in SQLite, a vanilla browser UI, and the OpenTelemetry JavaScript SDK.

## Start

Use Node.js 24 in the DemoShop workspace.

~~~powershell
npm install
npm start
~~~

- Shop, cart, and orders at [http://127.0.0.1:3001](http://127.0.0.1:3001)
- Developer Lab at [http://127.0.0.1:3001/developer](http://127.0.0.1:3001/developer)
- Integration Settings at [http://127.0.0.1:3001/settings](http://127.0.0.1:3001/settings)
- Health at [http://127.0.0.1:3001/health](http://127.0.0.1:3001/health)

If port 3001 is busy, use the loopback URL printed at startup. Set PORT in .env to choose a port. An unconfigured instance serves the store with export disabled. The cart is saved in the browser, and checked-out orders and inventory are persisted in data/demoshop.db. Prices and stock are validated on the server, with inventory and orders written in one transaction.

A local browser session authorizes development controls. Run with NODE_ENV=production to disable both administrative pages and APIs, or set DEMO_FAULTS_ENABLED=false to disable the fault lab while retaining development integration settings. DemoShop binds to 127.0.0.1. Keep the fault lab on the local machine.

## Deploy on Vercel

Import [the GitHub repository](https://github.com/jubayer032003/Test-website) into Vercel. Use the repository root and the Express preset with Node.js 24. Set **Production Branch** to **codex/demoshop**. After the connection is established, Vercel builds and deploys new pushes to that branch automatically.

The first deployment can serve the catalog and cart without a hosted database. To enable persistent checkout and inventory, create a Turso libSQL database and set **TURSO_DATABASE_URL** and **TURSO_AUTH_TOKEN** in the Vercel project environment, then redeploy. The app creates and seeds the schema on first use and limits order history to the browser that placed the order. Use separate databases if preview and production should have independent inventory.

The Developer Lab and Integration Settings use the loopback development server. Configure optional hosted OTLP export through the Vercel environment variables in .env.example. Add credentials in the project environment, then redeploy to apply them.

## Connect to PROHORI.AI

1. Create a PROHORI.AI project and generate its ingestion API key. Copy the operator-provided OTLP HTTP endpoint.
2. Open Integration Settings and enter the endpoint under **Telemetry endpoint** and the key under **API key**. Set **Application service name** and **Environment** as desired, then check **Enable integration**.
3. Click **Save Configuration**. When the page shows **Restart required**, press Ctrl+C in the DemoShop terminal and run **npm start** again. The saved settings are loaded when the OpenTelemetry SDK initializes.
4. Click **Test Connection** to make real OTLP/HTTP protobuf exports for metrics, traces, and logs. Each signal displays its exporter result. In PROHORI.AI, verify the signals are retrievable for the DemoShop service.
5. Start healthy traffic, then enable one fault and exercise the affected operation. In PROHORI.AI, observe and investigate the incident using the request metrics and correlated logs and traces.
6. Click **Restore Healthy Operation** and allow any in-flight traffic to finish. Click **Generate Recovery Traffic** and verify the recovery in PROHORI.AI.

Environment-based setup is also supported. Copy .env.example to .env, set PROHORI_ENABLED=true, and fill PROHORI_OTLP_ENDPOINT and PROHORI_API_KEY. PROHORI_OTLP_ENDPOINT takes precedence over OTEL_EXPORTER_OTLP_ENDPOINT. The base endpoint gets one /v1/traces, /v1/metrics or /v1/logs suffix per signal, even if the supplied URL already has a signal suffix. OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, OTEL_EXPORTER_OTLP_METRICS_ENDPOINT and OTEL_EXPORTER_OTLP_LOGS_ENDPOINT override individual URLs exactly. Standard OTEL_EXPORTER_OTLP_HEADERS is a comma-separated list of URL-encoded key=value entries. A PROHORI API key sets the Authorization bearer header.

The settings page writes ignored server-side data/integration.json, which takes precedence over the .env settings for the fields in the form. Blank endpoint and key fields preserve previously saved values. **Disconnect** clears the saved API key and disables export on the next restart. Remote OTLP endpoints require HTTPS. Loopback HTTP is supported for a local collector. Export acceptance reports the SDK result. Verify ingestion and retention in the PROHORI dashboard. No PROHORI credentials are included.

## Faults and telemetry

| Lab control | What to exercise | Expected evidence |
| --- | --- | --- |
| Checkout application exception | Submit a valid cart | HTTP 500, TypeError with checkout frames, checkout failure log and correlated span |
| Injected database-path latency | Load products | HTTP 200 with about 1.8 seconds added to the SQLite-path span and request histogram |
| SQLite query failure | Load products | HTTP 500, SQLite error and failed SELECT span |
| Simulated payment timeout | Submit a valid cart | HTTP 504, downstream client timeout, payment span and log |
| Intermittent HTTP 500 | Submit three valid carts | Two successful checkouts followed by one failure |
| Retry amplification | Enable payment timeout and retries, then submit a valid cart | Three attempts, one final HTTP 504, correlated attempt spans and checkout log |
| Browser exception | Use the lab’s browser exception button | A real TypeError reported via same-origin API as browser-originated telemetry |
| Bounded spike | Choose a traffic mode, rate, and duration | Actual local HTTP responses, traffic counters and request durations |

Restore clears fault switches and stops new generator requests. Recovery traffic uses normal application paths and includes one simulated checkout. Generator traffic is capped at 20 requests per second, eight in flight and 30 seconds. Failure, mixed, and latency generator profiles apply to their own HTTP requests. Active faults and traffic reset when the process restarts. Stock and existing orders persist.

Use **demoshop.http.server.requests** and **demoshop.http.server.duration** for customer SLOs. They cover GET /api/products, GET /api/products/:id, POST /api/checkout, GET /api/orders, and GET /api/orders/:id. The dimensions use the normalized route, HTTP method, response status when available, and outcome. The duration is measured in seconds. Automatic HTTP metrics can include other operations and should be queried separately. The **demoshop.payment.attempts** counter measures downstream calls separately from checkout outcomes.

OpenTelemetry initializes before Express. HTTP propagation connects checkout to the loopback payment simulator, and manual spans cover database and checkout operations. Structured OTLP logs carry active trace and span IDs. The server sends browser reports using a bounded type allowlist. A future browser integration can extend the error handlers in public/developer.js with a browser-authorized SDK or public ingestion token supplied by PROHORI.

## Verify locally

~~~powershell
npm test
~~~

The smoke suite uses separate temporary SQLite files and port assignments. It exercises real successful and faulty HTTP requests and starts an isolated local receiver to verify authenticated protobuf for all three signals, trace/log correlation, and exporter failure handling.
