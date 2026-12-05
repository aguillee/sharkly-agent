export class ApiError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(path, body, method = body === undefined ? 'GET' : 'POST') {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'No connection with Sharkly. Check your internet and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Something failed. Try again.', data.code ?? null);
  return data;
}

export const get = (path) => request(path);
export const post = (path, body = {}) => request(path, body);
export const put = (path, body = {}) => request(path, body, 'PUT');
export const del = (path) => request(path, undefined, 'DELETE');
export const patch = (path, body = {}) => request(path, body, 'PATCH');
