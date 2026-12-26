// No offline copies of approvals, credentials or the shell. The browser must
// reach the pinned private listener even after installing to the home screen.
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
