// CookPal frontend entry point. For now it only checks that the API is up;
// the real screens arrive in later steps.

const status = document.getElementById("status");

try {
  const res = await fetch("/api/health");
  const health = await res.json();
  if (!res.ok || !health.ok) throw new Error(`HTTP ${res.status}`);
  status.textContent = "Server is up.";
  status.className = "status ok";
} catch (err) {
  status.textContent = `Server not reachable (${err.message}).`;
  status.className = "status error";
}
