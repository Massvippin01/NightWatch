# Nightwatch Python Example

Minimal Python app using the official `flagsmith` Python SDK (`get_experiment_flag` + `track_event`) guarded by Nightwatch identically to the Node demo shop.

## Run with Docker Compose

```bash
docker compose --profile python up -d --build
```

The service listens on `http://localhost:5001`, evaluates the configured Flagsmith experiment flag on `/checkout`, emits `checkout_view`, `checkout`, and `error` events with traits/stack traces to self-hosted Flagsmith (`/api`), and is guarded automatically by `nightwatch-core`.
