// A controllable XMLHttpRequest for a file going up, including byte events.
export class FakeUploadRequest extends EventTarget {
  static sent = [];

  constructor() {
    super();
    this.upload = new EventTarget();
    this.headers = {};
    FakeUploadRequest.sent.push(this);
  }

  open(method, url) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name, value) {
    this.headers[name] = value;
  }

  send(body) {
    this.body = body;
  }

  abort() {
    this.dispatchEvent(new Event("abort"));
  }

  progress(loaded) {
    this.upload.dispatchEvent(Object.assign(new Event("progress"), { loaded }));
  }

  respond(status, payload) {
    this.status = status;
    this.responseText = JSON.stringify(payload);
    this.dispatchEvent(new Event("load"));
  }
}

export function captureUploadRequests(t) {
  const original = globalThis.XMLHttpRequest;
  FakeUploadRequest.sent = [];
  globalThis.XMLHttpRequest = FakeUploadRequest;
  t.after(() => {
    if (original === undefined) delete globalThis.XMLHttpRequest;
    else globalThis.XMLHttpRequest = original;
  });
  return FakeUploadRequest.sent;
}
