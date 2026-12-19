if (location.origin === "http://127.0.0.1:41873") {
  const send = (data) => chrome.runtime.sendMessage(data).catch(() => {});
  const publish = (body) => window.postMessage({ from: "dvn-plugin", body }, location.origin);
  window.addEventListener("message", (event) => {
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      event.data?.from !== "dvn-app"
    )
      return;
    const body = event.data.body;
    if (body.type === "hello")
      send(body).then(
        (val) => val && publish({ type: "ready", roomControls: val.roomControls === true }),
      );
    if (["view", "open", "close"].includes(body.type)) send(body);
  });
  chrome.runtime.onMessage.addListener((message) => {
    publish(message);
  });
}
