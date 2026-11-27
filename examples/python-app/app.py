import json, os, traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from flagsmith import Flagsmith
from flagsmith.analytics import EventProcessorConfig

api = os.environ.get("FLAGSMITH_API_URL", "http://flagsmith:8000/api/v1/")
fs = Flagsmith(
    environment_key=os.environ["FLAGSMITH_SERVER_SIDE_KEY"], api_url=api, enable_local_evaluation=True,
    environment_refresh_interval_seconds=2, enable_events=True,
    event_processor_config=EventProcessorConfig(events_api_url=f"{api.split('/api/')[0]}/api", flush_interval_seconds=1.0),
)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def _uid(self, body=b""):
        for c in self.headers.get("Cookie", "").split(";"):
            if "nightwatch_user_id=" in c: return c.split("nightwatch_user_id=", 1)[1].strip()
        return (json.loads(body).get("userId") if body else None) or "guest-1"
    def do_GET(self):
        uid = self._uid()
        variant = (fs.get_experiment_flag(os.environ.get("FLAG_NAME", "new_checkout"), uid).value or "control") if self.path.startswith("/checkout") else "control"
        if self.path.startswith("/checkout"): fs.track_event("checkout_view", identifier=uid)
        self.send_response(200); self.end_headers()
        self.wfile.write(("Treatment: New Checkout Flow" if variant == "treatment" else "Control").encode())
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        uid, variant = self._uid(body), (json.loads(body).get("variant") if body else "control")
        cohort = "guest" if uid.startswith("guest-") else "authenticated"
        try:
            if variant == "treatment" and "-bug-" in uid: _ = (None).discount_code  # planted discount bug
            fs.track_event("checkout", identifier=uid, value=99.0)
            self.send_response(200); self.end_headers(); self.wfile.write(b'{"ok":true}')
        except Exception as e:
            fs.track_event("error", identifier=uid, traits={"cohort": cohort, "user_type": cohort}, metadata={"message": str(e), "stack": traceback.format_exc()})
            self.send_response(500); self.end_headers(); self.wfile.write(json.dumps({"error": str(e)}).encode())

ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "5001"))), Handler).serve_forever()
